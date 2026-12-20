import type { FastifyInstance } from 'fastify';
import { env } from '../config/env';
import { execute, queryRows } from '../db/pool';
import type { MaFile } from '../utils/mafile';
import { sanitizeErrorForLog } from '../utils/apiErrors';
import { SessionBusyError } from '../utils/accountLock';
import {
  generateSteamCode,
  isIncomingOnlyTradeOffer,
  listConfirmations,
  respondToConfirmation,
  type SteamConfirmation
} from '../services/steamService';
import {
  telegramConfirmationInlineKeyboard,
  telegramLoginCodeAlert,
  telegramNewConfirmationText,
  telegramNextCodeIn,
  telegramNextSteamCode
} from '../services/telegramCopy';
import { wsHub } from '../services/wsHub';
import { escapeHtml } from '../utils/html';
import { sendTelegramMessage } from '../services/telegramService';
import { createUserNotification } from '../services/webhookService';
import { expireStalePendingByKind } from '../services/confirmationCache';
import type { AccountRef } from '../services/sessionStore';
import {
  reconnectWithoutPassword,
  sessionEvents,
  withAccountSession,
  type SessionTransition
} from '../services/steamSessionManager';

let timer: NodeJS.Timeout | null = null;
let running = false;

/** Auto-confirm attempts per `${accountId}:${confirmationId}`; gives up after MAX_AUTO_CONFIRM_ATTEMPTS failures. */
const MAX_AUTO_CONFIRM_ATTEMPTS = 5;
const autoConfirmFailures = new Map<string, number>();
/** Accounts that already had their one automatic client-token → MobileApp upgrade attempt this process. */
const upgradeAttempted = new Set<number>();
/** Last warned polling error per account, so a repeating failure is logged once. */
const lastWarnedError = new Map<number, string>();

type Kind = 'trade' | 'login' | 'other';

type PollAccountRow = {
  id: number;
  user_id: number;
  alias: string;
  auto_confirm_trades: number | boolean;
  auto_confirm_trade_mode: string | null;
  auto_confirm_logins: number | boolean;
  auto_confirm_delay_sec: number | null;
  password_hash: string;
  telegram_user_id: string | null;
  telegram_notify_login_codes: number | boolean;
  language: string | null;
  health_status: string | null;
  health_reason: string | null;
  health_fail_count: number | null;
  next_poll_at: Date | string | null;
};

/** Test hook: clears the in-memory per-process state. */
export function resetPollerState(): void {
  autoConfirmFailures.clear();
  upgradeAttempted.clear();
  lastWarnedError.clear();
}

function resolveCodeTtlSec(nowSec: number): number {
  return 30 - (nowSec % 30) || 30;
}

async function sendLoginCodeAlert(params: {
  telegramUserId: string | number;
  language: string | null | undefined;
  cacheId: number;
  alias: string;
  steamid: string;
  confirmationId: string;
  headline: string;
  summary: string;
  sharedSecret: string;
}): Promise<void> {
  const nowSec = Math.floor(Date.now() / 1000);
  const ttlSec = resolveCodeTtlSec(nowSec);
  const currentCode = generateSteamCode(params.sharedSecret);

  if (ttlSec < 15) {
    await sendTelegramMessage(
      params.telegramUserId,
      `${telegramLoginCodeAlert(params.language, {
        alias: params.alias,
        steamid: params.steamid,
        confirmationId: params.confirmationId,
        headline: params.headline,
        summary: params.summary,
        code: currentCode,
        validForSec: ttlSec
      })}\n${telegramNextCodeIn(params.language, ttlSec)}`,
      {
        inlineKeyboard: telegramConfirmationInlineKeyboard(params.language, 'login', params.cacheId)
      }
    );

    void sendTelegramMessage(
      params.telegramUserId,
      () => telegramNextSteamCode(params.language, params.alias, generateSteamCode(params.sharedSecret)),
      { delayMs: (ttlSec + 1) * 1000 }
    );
    return;
  }

  await sendTelegramMessage(
    params.telegramUserId,
    telegramLoginCodeAlert(params.language, {
      alias: params.alias,
      steamid: params.steamid,
      confirmationId: params.confirmationId,
      headline: params.headline,
      summary: params.summary,
      code: currentCode,
      validForSec: ttlSec
    }),
    {
      inlineKeyboard: telegramConfirmationInlineKeyboard(params.language, 'login', params.cacheId)
    }
  );
}

function toKind(confirmation: SteamConfirmation): Kind {
  return confirmation.type === 'trade' ? 'trade' : confirmation.type === 'login' ? 'login' : 'other';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function notifyNewConfirmation(
  account: PollAccountRow,
  ma: MaFile,
  confirmation: SteamConfirmation,
  kind: Kind,
  cacheId: number
): Promise<void> {
  const payload = {
    accountId: account.id,
    accountAlias: account.alias,
    confirmationId: confirmation.id,
    kind,
    headline: confirmation.headline,
    summary: confirmation.summary
  };

  wsHub.sendToUser(Number(account.user_id), 'confirmation:new', payload);
  await createUserNotification(Number(account.user_id), kind === 'trade' ? 'trade' : 'login', payload);

  // sendTelegramMessage only enqueues; a slow or hanging Telegram API never blocks the cycle.
  if (account.telegram_user_id) {
    if (kind === 'login' && account.telegram_notify_login_codes) {
      await sendLoginCodeAlert({
        telegramUserId: account.telegram_user_id,
        language: account.language,
        cacheId,
        alias: account.alias,
        steamid: ma.steamid ?? ma.Session?.SteamID ?? 'unknown',
        confirmationId: confirmation.id,
        headline: confirmation.headline,
        summary: confirmation.summary,
        sharedSecret: ma.shared_secret
      });
    } else {
      const telegramKind = kind === 'trade' || kind === 'login' ? kind : null;
      await sendTelegramMessage(
        account.telegram_user_id,
        telegramKind
          ? telegramNewConfirmationText(account.language, telegramKind, account.alias, confirmation.headline)
          : `New ${escapeHtml(kind)} confirmation for <b>${escapeHtml(account.alias)}</b>: ${escapeHtml(confirmation.headline)}`,
        telegramKind
          ? { inlineKeyboard: telegramConfirmationInlineKeyboard(account.language, telegramKind, cacheId) }
          : undefined
      );
    }
  }

  if (kind === 'trade' || kind === 'login') {
    await execute(
      `INSERT INTO logs (user_id, account_id, type, details)
       VALUES (?, ?, ?, JSON_OBJECT('action', 'incoming', 'confirmationId', ?, 'headline', ?, 'summary', ?))`,
      [account.user_id, account.id, kind, confirmation.id, confirmation.headline, confirmation.summary]
    );
  }
}

async function autoConfirm(
  app: FastifyInstance,
  account: PollAccountRow,
  ref: AccountRef,
  confirmation: SteamConfirmation,
  kind: 'trade' | 'login'
): Promise<void> {
  const counterKey = `${account.id}:${confirmation.id}`;
  if ((autoConfirmFailures.get(counterKey) ?? 0) >= MAX_AUTO_CONFIRM_ATTEMPTS) {
    return;
  }

  const cacheRows = await queryRows<{ id: number; created_at: Date; status: string; nonce: string }[]>(
    `SELECT id, created_at, status, nonce
     FROM confirmations_cache
     WHERE account_id = ? AND confirmation_id = ?
     LIMIT 1`,
    [account.id, confirmation.id]
  );
  const cache = cacheRows[0];
  // 'processing' rows are claimed by a bot/web action; anything else is already settled.
  if (!cache || cache.status !== 'pending') {
    return;
  }

  const ageSec = (Date.now() - new Date(cache.created_at).getTime()) / 1000;
  if (ageSec < Number(account.auto_confirm_delay_sec ?? 0)) {
    return;
  }

  let outcome: 'confirmed' | 'rejected' | 'skipped';
  try {
    outcome = await withAccountSession(
      ref,
      async ({ ma, session }) => {
        if (kind === 'trade' && account.auto_confirm_trade_mode === 'incoming_only') {
          const incomingOnly = await isIncomingOnlyTradeOffer({ ma, session, tradeOfferId: confirmation.creatorId });
          if (!incomingOnly) {
            return 'skipped' as const;
          }
        }
        const success = await respondToConfirmation({
          ma,
          session,
          confirmationId: confirmation.id,
          nonce: cache.nonce || confirmation.nonce,
          accept: true
        });
        return success ? ('confirmed' as const) : ('rejected' as const);
      },
      { source: 'poller' }
    );
  } catch (error) {
    if (error instanceof SessionBusyError) {
      return; // another action holds the account; not a failed attempt
    }
    app.log.debug(
      { accountId: account.id, confirmationId: confirmation.id, err: sanitizeErrorForLog(error) },
      'Auto-confirm attempt failed'
    );
    outcome = 'rejected';
  }

  if (outcome === 'skipped') {
    return;
  }

  if (outcome === 'rejected') {
    const failures = (autoConfirmFailures.get(counterKey) ?? 0) + 1;
    autoConfirmFailures.set(counterKey, failures);
    if (failures === MAX_AUTO_CONFIRM_ATTEMPTS) {
      app.log.warn(
        { accountId: account.id, confirmationId: confirmation.id, attempts: failures },
        'Auto-confirm giving up for confirmation'
      );
    }
    return;
  }

  autoConfirmFailures.delete(counterKey);

  await execute(
    `UPDATE confirmations_cache
     SET status = 'confirmed', updated_at = UTC_TIMESTAMP()
     WHERE id = ?`,
    [cache.id]
  );
  await execute(
    "INSERT INTO logs (user_id, account_id, type, details) VALUES (?, ?, ?, JSON_OBJECT('confirmationId', ?, 'action', 'auto_confirm', 'mode', ?))",
    [account.user_id, account.id, kind, confirmation.id, kind === 'trade' ? account.auto_confirm_trade_mode ?? 'all' : 'all']
  );
  wsHub.sendToUser(Number(account.user_id), `${kind}:auto_confirmed`, {
    accountId: account.id,
    confirmationId: confirmation.id
  });
}

/** Forgets give-up counters for confirmations Steam no longer lists. */
function pruneAutoConfirmFailures(accountId: number, activeIds: Set<string>): void {
  const prefix = `${accountId}:`;
  for (const key of autoConfirmFailures.keys()) {
    if (key.startsWith(prefix) && !activeIds.has(key.slice(prefix.length))) {
      autoConfirmFailures.delete(key);
    }
  }
}

async function pollAccount(app: FastifyInstance, account: PollAccountRow, ref: AccountRef): Promise<void> {
  const { ma, confirmations } = await withAccountSession(
    ref,
    async ({ ma: currentMa, session }) => ({ ma: currentMa, confirmations: await listConfirmations(currentMa, session) }),
    { source: 'poller' }
  );

  const byKind: Record<Kind, Set<string>> = { trade: new Set(), login: new Set(), other: new Set() };

  for (const confirmation of confirmations) {
    const kind = toKind(confirmation);
    byKind[kind].add(confirmation.id);

    try {
      const inserted = await execute(
        `INSERT IGNORE INTO confirmations_cache (account_id, confirmation_id, nonce, kind, headline, summary, status)
         VALUES (?, ?, ?, ?, ?, ?, 'pending')`,
        [account.id, confirmation.id, confirmation.nonce, kind, confirmation.headline, confirmation.summary]
      );

      if (inserted.affectedRows > 0) {
        await notifyNewConfirmation(account, ma, confirmation, kind, Number(inserted.insertId));
      }

      const autoKind =
        kind === 'trade' && account.auto_confirm_trades
          ? 'trade'
          : kind === 'login' && account.auto_confirm_logins
            ? 'login'
            : null;
      if (autoKind) {
        await autoConfirm(app, account, ref, confirmation, autoKind);
      }
    } catch (error) {
      app.log.warn(
        { accountId: account.id, confirmationId: confirmation.id, err: sanitizeErrorForLog(error) },
        'Failed to process confirmation'
      );
    }
  }

  pruneAutoConfirmFailures(account.id, new Set(confirmations.map((c) => c.id)));

  await expireStalePendingByKind(account.id, 'trade', [...byKind.trade]);
  await expireStalePendingByKind(account.id, 'login', [...byKind.login]);
  await expireStalePendingByKind(account.id, 'other', [...byKind.other]);
}

/**
 * One-time upgrade of a live client-token session to a MobileApp session (no password needed).
 * Runs outside withAccountSession: reconnectWithoutPassword takes the account lock itself.
 */
async function maybeUpgradeClientToken(app: FastifyInstance, account: PollAccountRow, ref: AccountRef): Promise<void> {
  const live = account.health_status === 'attention' && account.health_reason === 'client_token';
  if (!live || Number(account.health_fail_count ?? 0) > 0 || upgradeAttempted.has(account.id)) {
    return;
  }
  upgradeAttempted.add(account.id);
  try {
    await reconnectWithoutPassword(ref, { source: 'poller' });
    app.log.info({ accountId: account.id }, 'Upgraded client-token session to MobileApp session');
  } catch (error) {
    app.log.warn(
      { accountId: account.id, err: sanitizeErrorForLog(error) },
      'Automatic MobileApp session upgrade failed'
    );
  }
}

function isDue(account: PollAccountRow, now: Date): boolean {
  if (!account.next_poll_at) {
    return true;
  }
  const at = new Date(account.next_poll_at).getTime();
  return !Number.isFinite(at) || at <= now.getTime();
}

export async function runCycle(app: FastifyInstance, now: Date = new Date()): Promise<void> {
  if (running) {
    return;
  }
  running = true;

  const transitioned = new Set<number>();
  const onTransition = (t: SessionTransition) => {
    transitioned.add(Number(t.accountId));
  };
  sessionEvents.on('transition', onTransition);

  try {
    // Every account is polled (web-only users included). Back-off comes from account_session_health,
    // read here without any lock.
    const accounts = await queryRows<PollAccountRow[]>(
      `SELECT a.id, a.user_id, a.alias, a.auto_confirm_trades, a.auto_confirm_trade_mode, a.auto_confirm_logins,
              a.auto_confirm_delay_sec, u.password_hash, u.telegram_user_id, u.telegram_notify_login_codes, u.language,
              h.status AS health_status, h.reason AS health_reason, h.fail_count AS health_fail_count, h.next_poll_at
       FROM user_accounts a
       JOIN users u ON u.id = a.user_id
       LEFT JOIN account_session_health h ON h.account_id = a.id`
    );

    for (const account of accounts) {
      if (!isDue(account, now)) {
        continue;
      }

      const accountId = Number(account.id);
      const ref: AccountRef = { accountId, userId: Number(account.user_id), passwordHash: account.password_hash };

      await maybeUpgradeClientToken(app, account, ref);

      try {
        await pollAccount(app, account, ref);
        lastWarnedError.delete(accountId);
      } catch (error) {
        // Session alerts (Telegram/web/log row) belong to sessionAlerts; here we only log, and only when the
        // health status changed this cycle or the failure is new for this account.
        const message = errorMessage(error);
        if (transitioned.has(accountId) || lastWarnedError.get(accountId) !== message) {
          lastWarnedError.set(accountId, message);
          app.log.warn(
            { accountId, accountAlias: account.alias, err: sanitizeErrorForLog(error) },
            'Steam polling failed for account'
          );
        }
      }
    }
  } finally {
    sessionEvents.off('transition', onTransition);
    running = false;
  }
}

export function startConfirmationPoller(app: FastifyInstance): void {
  if (timer) {
    return;
  }

  const intervalMs = Math.max(5, env.STEAM_POLL_INTERVAL_SEC) * 1000;
  timer = setInterval(() => {
    void runCycle(app);
  }, intervalMs);

  void runCycle(app);
  app.log.info(`Steam confirmation poller started (${intervalMs}ms interval)`);
}

export function stopConfirmationPoller(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
