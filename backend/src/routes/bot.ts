import { timingSafeEqual } from 'node:crypto';
import type { FastifyBaseLogger, FastifyPluginAsync, FastifyReply } from 'fastify';
import { env } from '../config/env';
import { execute, queryRows } from '../db/pool';
import { decryptForUser, encryptForUser } from '../utils/crypto';
import { parseMaFile } from '../utils/mafile';
import { ApiError, sanitizeErrorForLog, sendApiError } from '../utils/apiErrors';
import {
  approveSteamQrLogin,
  generateSteamCode,
  normalizeSteamQrChallengeUrl,
  respondToConfirmation
} from '../services/steamService';
import { cardKind, finishResolvedCards, renderConfirmationCard, type CardItem } from '../services/confirmationCards';
import type { SessionHealth } from '../services/sessionHealth';
import { getSessionHealth, withAccountSession } from '../services/steamSessionManager';
import {
  getTelegramSettings,
  QUIET_PRESETS,
  setAccountMuted,
  updateTelegramSettings,
  type QuietPreset
} from '../services/telegramSettingsService';
import { isOneSided, readDetails } from '../services/tradeDetailsService';
import { wsHub } from '../services/wsHub';

function secretsEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function botAuth(request: any, reply: any): Promise<void> {
  // Internal-only API: the bot reaches the backend directly, never via the proxy.
  // Read the raw header (not request.ip, which trustProxy derives from it).
  if (request.headers['x-forwarded-for'] !== undefined) {
    return reply.code(404).send({ message: 'Not found' });
  }

  if (env.BOT_API_SECRET) {
    const provided = request.headers['x-bot-api-secret'];
    if (typeof provided !== 'string' || !secretsEqual(provided, env.BOT_API_SECRET)) {
      return reply.code(401).send({ message: 'Invalid bot token' });
    }
    return;
  }

  // Legacy mode (warned once at startup): the bot authenticates with the Telegram bot token.
  const token = request.headers['x-telegram-bot-token'];
  if (!env.TELEGRAM_BOT_TOKEN || typeof token !== 'string' || !secretsEqual(token, env.TELEGRAM_BOT_TOKEN)) {
    return reply.code(401).send({ message: 'Invalid bot token' });
  }
}

type BotUser = { id: number; password_hash: string; language: string };

type OverviewRow = {
  id: number;
  alias: string;
  encrypted_ma: string;
  auto_confirm_trades: number;
  auto_confirm_trade_mode: string;
  auto_confirm_logins: number;
  pending: number;
};

type CachedRequest = {
  account_id: number;
  confirmation_id: string;
  nonce: string | null;
  kind: string;
  status: string;
  headline: string;
  summary: string | null;
  details_json: unknown;
};

type Outcome = { ok: true; item: CachedRequest } | { ok: false; status: number; body: { code?: string; message: string } };

type PendingItem = CardItem & { accountId: number };

async function linkedUser(telegramUserId: string): Promise<BotUser | null> {
  const users = await queryRows<BotUser[]>(
    'SELECT id, password_hash, language FROM users WHERE telegram_user_id = ? LIMIT 1',
    [telegramUserId]
  );
  return users[0] ?? null;
}

const notLinked = (reply: FastifyReply) => reply.code(404).send({ message: 'No linked user for telegram id' });

const allowsBulk = (item: CardItem): boolean => item.kind === 'trade' && !isOneSided(item);

async function settingsView(user: BotUser) {
  return { ...(await getTelegramSettings(user.id)), language: user.language ?? 'en', timeZone: env.APP_TIMEZONE };
}

async function pendingItems(userId: number, accountId: number | null): Promise<PendingItem[]> {
  const rows = await queryRows<Array<{ id: number; alias: string } & CachedRequest>>(
    `SELECT c.id, c.account_id, a.alias, c.kind, c.headline, c.summary, c.details_json
     FROM confirmations_cache c
     JOIN user_accounts a ON a.id = c.account_id
     WHERE a.user_id = ? AND c.status = 'pending' ${accountId === null ? '' : 'AND a.id = ?'}
     ORDER BY c.created_at, c.id
     LIMIT 100`,
    accountId === null ? [userId] : [userId, accountId]
  );
  return rows.map((row) => ({
    cacheId: Number(row.id),
    accountId: Number(row.account_id),
    alias: row.alias,
    kind: row.kind,
    headline: row.headline,
    summary: row.summary,
    details: readDetails(row.details_json)
  }));
}

/** Answers one stored request in Steam. Throws Steam and session errors; everything else is an Outcome. */
async function respondToCached(
  user: BotUser,
  cacheId: number,
  accept: boolean,
  log: FastifyBaseLogger,
  sure = false
): Promise<Outcome> {
  const rows = await queryRows<CachedRequest[]>(
    `SELECT c.account_id, c.confirmation_id, c.nonce, c.kind, c.status, c.headline, c.summary, c.details_json
     FROM confirmations_cache c
     JOIN user_accounts a ON a.id = c.account_id
     WHERE c.id = ?
       AND a.user_id = ?
     LIMIT 1`,
    [cacheId, user.id]
  );
  const item = rows[0];
  if (!item) {
    return { ok: false, status: 404, body: { message: 'Confirmation not found' } };
  }
  if (item.status !== 'pending') {
    return { ok: false, status: 409, body: { code: 'CONFIRMATION_GONE', message: `Confirmation already ${item.status}` } };
  }
  const nonce = item.nonce;
  if (!nonce) {
    return { ok: false, status: 400, body: { message: 'Nonce missing' } };
  }
  if (accept && !sure && isOneSided({ ...item, headline: item.headline ?? '', details: readDetails(item.details_json) })) {
    return { ok: false, status: 409, body: { code: 'NEEDS_SECOND_TAP', message: 'You would get nothing in return' } };
  }

  // Claim the row before contacting Steam so two callbacks can never act on it twice.
  const claimed = await execute(
    "UPDATE confirmations_cache SET status = 'processing', updated_at = UTC_TIMESTAMP() WHERE id = ? AND status = 'pending'",
    [cacheId]
  );
  if (claimed.affectedRows === 0) {
    throw new ApiError('CONFIRMATION_GONE');
  }

  // Best effort: a failed release must not mask the original outcome (the stale sweep recovers the row).
  const releaseClaim = async () => {
    try {
      await execute(
        "UPDATE confirmations_cache SET status = 'pending', updated_at = UTC_TIMESTAMP() WHERE id = ? AND status = 'processing'",
        [cacheId]
      );
    } catch (releaseError) {
      log.error({ err: sanitizeErrorForLog(releaseError), cacheId }, 'Failed to release confirmation claim');
    }
  };

  let success: boolean;
  try {
    success = await withAccountSession(
      { accountId: item.account_id, userId: user.id, passwordHash: user.password_hash },
      ({ ma, session }) => respondToConfirmation({ ma, session, confirmationId: item.confirmation_id, nonce, accept }),
      { source: 'bot' }
    );
  } catch (error) {
    await releaseClaim();
    throw error;
  }
  if (!success) {
    await releaseClaim();
    return { ok: false, status: 400, body: { message: 'Steam confirmation failed' } };
  }

  await execute(
    "UPDATE confirmations_cache SET status = ?, resolved_by = 'telegram', updated_at = UTC_TIMESTAMP() WHERE id = ?",
    [accept ? 'confirmed' : 'rejected', cacheId]
  );

  if (item.kind === 'trade' || item.kind === 'login') {
    await execute(
      `INSERT INTO logs (user_id, account_id, type, details)
       VALUES (?, ?, ?, JSON_OBJECT('confirmationId', ?, 'action', ?, 'source', 'telegram_inline'))`,
      [user.id, item.account_id, item.kind, item.confirmation_id, accept ? 'confirm' : 'reject']
    );
    wsHub.sendToUser(user.id, `${item.kind}:${accept ? 'confirmed' : 'rejected'}`, {
      accountId: item.account_id,
      confirmationId: item.confirmation_id
    });
  }
  return { ok: true, item };
}

const botRoutes: FastifyPluginAsync = async (app) => {
  if (!env.BOT_API_SECRET) {
    app.log.warn('BOT_API_SECRET is not set; falling back to legacy x-telegram-bot-token auth for the bot API');
  }

  app.post<{
    Body: { telegramUserId: string; qrUrl: string };
  }>('/api/telegram/bot/qr-login/start', { preHandler: botAuth }, async (request, reply) => {
    const users = await queryRows<{ id: number; password_hash: string; language: string }[]>(
      'SELECT id, password_hash, language FROM users WHERE telegram_user_id = ? LIMIT 1',
      [request.body.telegramUserId]
    );
    const user = users[0];
    if (!user) {
      return reply.code(404).send({ message: 'No linked user for telegram id' });
    }

    let qrUrl: string;
    try {
      qrUrl = normalizeSteamQrChallengeUrl(request.body.qrUrl);
    } catch (error) {
      return sendApiError(request, reply, error);
    }

    await execute(
      `UPDATE telegram_qr_login_requests
       SET used_at = UTC_TIMESTAMP()
       WHERE user_id = ? AND used_at IS NULL AND expires_at <= UTC_TIMESTAMP()`,
      [user.id]
    );
    const inserted = await execute(
      `INSERT INTO telegram_qr_login_requests (user_id, encrypted_qr_url, expires_at)
       VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 2 MINUTE))`,
      [user.id, encryptForUser(qrUrl, user.password_hash, user.id)]
    );
    const rows = await queryRows<{ id: number; alias: string }[]>(
      'SELECT id, alias FROM user_accounts WHERE user_id = ? ORDER BY alias LIMIT 50',
      [user.id]
    );
    const accounts = await Promise.all(
      rows.map(async (row) => {
        const health = await getSessionHealth({
          accountId: Number(row.id),
          userId: user.id,
          passwordHash: user.password_hash
        }).catch(() => null);
        return { ...row, canApproveQr: Boolean(health?.canApproveQr) && health?.status !== 'broken' };
      })
    );

    return { requestId: Number(inserted.insertId), accounts, language: user.language ?? 'en', expiresInSec: 120 };
  });

  app.post<{
    Body: { telegramUserId: string; requestId: number; accountId: number };
  }>('/api/telegram/bot/qr-login/approve', { preHandler: botAuth }, async (request, reply) => {
    const users = await queryRows<{ id: number; password_hash: string; language: string }[]>(
      'SELECT id, password_hash, language FROM users WHERE telegram_user_id = ? LIMIT 1',
      [request.body.telegramUserId]
    );
    const user = users[0];
    if (!user) {
      return reply.code(404).send({ message: 'No linked user for telegram id' });
    }

    const requests = await queryRows<{ id: number; encrypted_qr_url: string }[]>(
      `SELECT id, encrypted_qr_url
       FROM telegram_qr_login_requests
       WHERE id = ? AND user_id = ? AND used_at IS NULL AND expires_at > UTC_TIMESTAMP()
       LIMIT 1`,
      [request.body.requestId, user.id]
    );
    const pending = requests[0];
    if (!pending) {
      return reply.code(404).send({ message: 'QR request is invalid or expired' });
    }

    // Claim before contacting Steam so a callback can never approve the same QR twice.
    const claimed = await execute(
      `UPDATE telegram_qr_login_requests
       SET used_at = UTC_TIMESTAMP()
       WHERE id = ? AND user_id = ? AND used_at IS NULL AND expires_at > UTC_TIMESTAMP()`,
      [pending.id, user.id]
    );
    if (claimed.affectedRows === 0) {
      return reply.code(409).send({ message: 'QR request was already used or expired' });
    }

    const accounts = await queryRows<{ id: number; alias: string }[]>(
      'SELECT id, alias FROM user_accounts WHERE id = ? AND user_id = ? LIMIT 1',
      [request.body.accountId, user.id]
    );
    const account = accounts[0];
    if (!account) {
      return reply.code(404).send({ message: 'Account not found' });
    }

    try {
      const qrChallengeUrl = decryptForUser(pending.encrypted_qr_url, user.password_hash, user.id);
      const result = await withAccountSession(
        { accountId: account.id, userId: user.id, passwordHash: user.password_hash },
        ({ ma, session }) => approveSteamQrLogin({ ma, session, qrChallengeUrl }),
        { source: 'bot' }
      );

      const location = [result.info.location?.city, result.info.location?.state, result.info.location?.geoloc]
        .filter((value): value is string => Boolean(value))
        .join(', ');
      await execute(
        `INSERT INTO logs (user_id, account_id, type, details)
         VALUES (?, ?, 'login', JSON_OBJECT('action', 'qr_login_approved', 'source', 'telegram', 'device', ?, 'ip', ?, 'location', ?))`,
        [user.id, account.id, result.info.deviceFriendlyName ?? null, result.info.ip ?? null, location || null]
      );

      return {
        success: true,
        accountAlias: account.alias,
        device: result.info.deviceFriendlyName ?? null,
        ip: result.info.ip ?? null,
        location: location || null,
        language: user.language ?? 'en'
      };
    } catch (error) {
      return sendApiError(request, reply, error);
    }
  });

  app.post<{
    Body: { code: string; telegramUserId: string; username?: string };
  }>('/api/telegram/bot/link', { preHandler: botAuth }, async (request, reply) => {
    const { code, telegramUserId, username } = request.body;

    const links = await queryRows<{ id: number; user_id: number }[]>(
      `SELECT id, user_id
       FROM telegram_link_codes
       WHERE code = ?
         AND purpose = 'link'
         AND used_at IS NULL
         AND expires_at > UTC_TIMESTAMP()
       LIMIT 1`,
      [code]
    );

    const link = links[0];
    if (!link) {
      return reply.code(404).send({ message: 'Code is invalid or expired' });
    }

    await execute(
      'UPDATE users SET telegram_user_id = ?, telegram_username = ? WHERE id = ?',
      [telegramUserId, username ?? null, link.user_id]
    );

    await execute('UPDATE telegram_link_codes SET used_at = UTC_TIMESTAMP() WHERE id = ?', [link.id]);

    const users = await queryRows<{ language: string }[]>('SELECT language FROM users WHERE id = ? LIMIT 1', [link.user_id]);

    return { success: true, userId: link.user_id, language: users[0]?.language ?? 'en' };
  });

  app.post<{
    Body: { code: string; telegramUserId: string; username?: string };
  }>('/api/telegram/bot/oauth', { preHandler: botAuth }, async (request, reply) => {
    const { code, telegramUserId, username } = request.body;

    const result = await execute(
      `UPDATE telegram_oauth_codes
       SET approved = TRUE,
           telegram_user_id = ?,
           telegram_username = ?
       WHERE code = ?
         AND expires_at > UTC_TIMESTAMP()
         AND consumed_at IS NULL`,
      [telegramUserId, username ?? null, code]
    );

    if (result.affectedRows === 0) {
      return reply.code(404).send({ message: 'Code not found or expired' });
    }

    const users = await queryRows<{ language: string }[]>(
      'SELECT language FROM users WHERE telegram_user_id = ? LIMIT 1',
      [telegramUserId]
    );

    return { success: true, language: users[0]?.language ?? 'en' };
  });

  app.get<{ Params: { telegramUserId: string } }>(
    '/api/telegram/bot/profile/:telegramUserId',
    { preHandler: botAuth },
    async (request) => {
      const users = await queryRows<{ id: number; language: string }[]>(
        'SELECT id, language FROM users WHERE telegram_user_id = ? LIMIT 1',
        [request.params.telegramUserId]
      );

      return {
        linked: Boolean(users[0]),
        language: users[0]?.language ?? 'en'
      };
    }
  );

  app.get<{ Params: { telegramUserId: string } }>(
    '/api/telegram/bot/accounts/:telegramUserId',
    { preHandler: botAuth },
    async (request, reply) => {
      const users = await queryRows<{ id: number }[]>(
        'SELECT id FROM users WHERE telegram_user_id = ? LIMIT 1',
        [request.params.telegramUserId]
      );

      const user = users[0];
      if (!user) {
        return reply.code(404).send({ message: 'No linked user for telegram id' });
      }

      const accounts = await queryRows<any[]>(
        'SELECT id, alias, account_name, steamid, last_code FROM user_accounts WHERE user_id = ? ORDER BY alias',
        [user.id]
      );

      return { items: accounts };
    }
  );

  app.get<{ Params: { telegramUserId: string } }>(
    '/api/telegram/bot/codes/:telegramUserId',
    { preHandler: botAuth },
    async (request, reply) => {
      const users = await queryRows<{ id: number; password_hash: string }[]>(
        'SELECT id, password_hash FROM users WHERE telegram_user_id = ? LIMIT 1',
        [request.params.telegramUserId]
      );

      const user = users[0];
      if (!user) {
        return reply.code(404).send({ message: 'No linked user for telegram id' });
      }

      const accounts = await queryRows<any[]>(
        'SELECT id, alias, encrypted_ma FROM user_accounts WHERE user_id = ?',
        [user.id]
      );

      const items: Array<{ accountId: number; alias: string; code: string }> = [];
      for (const account of accounts) {
        try {
          const ma = parseMaFile(decryptForUser(account.encrypted_ma, user.password_hash, user.id));
          items.push({ accountId: account.id, alias: account.alias, code: generateSteamCode(ma.shared_secret) });
        } catch (error) {
          // One unreadable account must not hide the others' codes.
          request.log.warn(
            { accountId: account.id, err: sanitizeErrorForLog(error) },
            'Skipping account in bot code list'
          );
        }
      }

      return { items };
    }
  );

  app.get<{ Params: { telegramUserId: string } }>(
    '/api/telegram/bot/confirms/:telegramUserId',
    { preHandler: botAuth },
    async (request, reply) => {
      const users = await queryRows<{ id: number }[]>(
        'SELECT id FROM users WHERE telegram_user_id = ? LIMIT 1',
        [request.params.telegramUserId]
      );

      const user = users[0];
      if (!user) {
        return reply.code(404).send({ message: 'No linked user for telegram id' });
      }

      const items = await queryRows<any[]>(
        `SELECT c.account_id, a.alias, c.confirmation_id, c.nonce, c.kind, c.headline, c.summary, c.status
         FROM confirmations_cache c
         JOIN user_accounts a ON a.id = c.account_id
         WHERE a.user_id = ? AND c.status = 'pending'
         ORDER BY c.updated_at DESC
         LIMIT 100`,
        [user.id]
      );

      return { items };
    }
  );

  app.post<{
    Body: {
      telegramUserId: string;
      accountId: number;
      confirmationId: string;
      nonce?: string;
    };
  }>('/api/telegram/bot/confirm', { preHandler: botAuth }, async (request, reply) => {
    const users = await queryRows<{ id: number; password_hash: string; language: string }[]>(
      'SELECT id, password_hash, language FROM users WHERE telegram_user_id = ? LIMIT 1',
      [request.body.telegramUserId]
    );

    const user = users[0];
    if (!user) {
      return reply.code(404).send({ message: 'No linked user for telegram id' });
    }

    const accounts = await queryRows<{ id: number }[]>(
      'SELECT id FROM user_accounts WHERE id = ? AND user_id = ? LIMIT 1',
      [request.body.accountId, user.id]
    );

    const account = accounts[0];
    if (!account) {
      return reply.code(404).send({ message: 'Account not found' });
    }

    try {
      let nonce = request.body.nonce;
      if (!nonce) {
        const cacheRows = await queryRows<{ nonce: string }[]>(
          'SELECT nonce FROM confirmations_cache WHERE account_id = ? AND confirmation_id = ? LIMIT 1',
          [account.id, request.body.confirmationId]
        );
        nonce = cacheRows[0]?.nonce;
      }

      if (!nonce) {
        return reply.code(400).send({ message: 'Nonce missing' });
      }

      const confirmationNonce = nonce;
      const success = await withAccountSession(
        { accountId: account.id, userId: user.id, passwordHash: user.password_hash },
        ({ ma, session }) =>
          respondToConfirmation({
            ma,
            session,
            confirmationId: request.body.confirmationId,
            nonce: confirmationNonce,
            accept: true
          }),
        { source: 'bot' }
      );

      if (!success) {
        return reply.code(400).send({ message: 'Steam confirmation failed' });
      }

      await execute(
        "UPDATE confirmations_cache SET status = 'confirmed', resolved_by = 'telegram', updated_at = UTC_TIMESTAMP() WHERE account_id = ? AND confirmation_id = ?",
        [account.id, request.body.confirmationId]
      );
      void finishResolvedCards();
    } catch (error) {
      return sendApiError(request, reply, error);
    }

    return { success: true, language: user.language ?? 'en' };
  });

  app.post<{
    Body: { telegramUserId: string; cacheId: number; accept: boolean; sure?: boolean };
  }>('/api/telegram/bot/respond', { preHandler: botAuth }, async (request, reply) => {
    const user = await linkedUser(request.body.telegramUserId);
    if (!user) {
      return notLinked(reply);
    }

    const { cacheId, accept } = request.body;
    try {
      const outcome = await respondToCached(user, cacheId, accept, request.log, request.body.sure === true);
      if (!outcome.ok) {
        return reply.code(outcome.status).send(outcome.body);
      }
      return {
        success: true,
        kind: outcome.item.kind,
        accountId: outcome.item.account_id,
        confirmationId: outcome.item.confirmation_id,
        status: accept ? 'confirmed' : 'rejected',
        language: user.language ?? 'en'
      };
    } catch (error) {
      return sendApiError(request, reply, error);
    } finally {
      void finishResolvedCards();
    }
  });

  /** Everything the menu, codes and accounts screens show. */
  app.get<{ Params: { telegramUserId: string } }>(
    '/api/telegram/bot/overview/:telegramUserId',
    { preHandler: botAuth },
    async (request, reply) => {
      const user = await linkedUser(request.params.telegramUserId);
      if (!user) {
        return notLinked(reply);
      }
      const rows = await queryRows<OverviewRow[]>(
        `SELECT a.id, a.alias, a.encrypted_ma, a.auto_confirm_trades, a.auto_confirm_trade_mode, a.auto_confirm_logins,
                (SELECT COUNT(*) FROM confirmations_cache c WHERE c.account_id = a.id AND c.status = 'pending') AS pending
         FROM user_accounts a WHERE a.user_id = ? ORDER BY a.alias`,
        [user.id]
      );
      const { mutedAccountIds } = await getTelegramSettings(user.id);
      const accounts = await Promise.all(
        rows.map(async (row) => {
          const id = Number(row.id);
          // One unreadable account must not hide the others.
          let code: string | null = null;
          let health: SessionHealth = { status: 'broken', canApproveQr: false };
          try {
            code = generateSteamCode(parseMaFile(decryptForUser(row.encrypted_ma, user.password_hash, user.id)).shared_secret);
            health = await getSessionHealth({ accountId: id, userId: user.id, passwordHash: user.password_hash });
          } catch (error) {
            request.log.warn({ accountId: id, err: sanitizeErrorForLog(error) }, 'Incomplete account in bot overview');
          }
          return {
            id,
            alias: row.alias,
            code,
            health,
            pending: Number(row.pending),
            muted: mutedAccountIds.includes(id),
            autoTrades: row.auto_confirm_trades ? (row.auto_confirm_trade_mode === 'incoming_only' ? 'incoming_only' : 'all') : 'off',
            autoLogins: Boolean(row.auto_confirm_logins)
          };
        })
      );
      return {
        language: user.language ?? 'en',
        appUrl: env.APP_URL,
        secondsLeft: 30 - (Math.floor(Date.now() / 1000) % 30),
        accounts,
        pendingTotal: accounts.reduce((sum, account) => sum + account.pending, 0)
      };
    }
  );

  app.get<{ Params: { telegramUserId: string }; Querystring: { accountId?: string } }>(
    '/api/telegram/bot/inbox/:telegramUserId',
    { preHandler: botAuth },
    async (request, reply) => {
      const user = await linkedUser(request.params.telegramUserId);
      if (!user) {
        return notLinked(reply);
      }
      const items = await pendingItems(user.id, Number(request.query.accountId) || null);
      return {
        language: user.language ?? 'en',
        items: items.map((item) => ({
          cacheId: item.cacheId,
          accountId: item.accountId,
          alias: item.alias,
          kind: cardKind(item),
          text: renderConfirmationCard(user.language, item),
          bulk: allowsBulk(item)
        }))
      };
    }
  );

  /** Sign-ins and one-sided trades are never part of "approve all": each needs its own look. */
  app.post<{ Body: { telegramUserId: string; accountId: number } }>(
    '/api/telegram/bot/confirm-all',
    { preHandler: botAuth },
    async (request, reply) => {
      const user = await linkedUser(request.body.telegramUserId);
      if (!user) {
        return notLinked(reply);
      }
      const items = (await pendingItems(user.id, Number(request.body.accountId))).filter(allowsBulk);
      let confirmed = 0;
      let failed = 0;
      for (const item of items) {
        try {
          const outcome = await respondToCached(user, item.cacheId, true, request.log);
          confirmed += outcome.ok ? 1 : 0;
          failed += outcome.ok ? 0 : 1;
        } catch (error) {
          request.log.warn({ cacheId: item.cacheId, err: sanitizeErrorForLog(error) }, 'Bot approve-all stopped');
          failed = items.length - confirmed;
          break;
        }
      }
      void finishResolvedCards();
      return { confirmed, failed };
    }
  );

  app.get<{ Params: { telegramUserId: string } }>(
    '/api/telegram/bot/settings/:telegramUserId',
    { preHandler: botAuth },
    async (request, reply) => {
      const user = await linkedUser(request.params.telegramUserId);
      return user ? settingsView(user) : notLinked(reply);
    }
  );

  app.patch<{ Params: { telegramUserId: string }; Body: Record<string, unknown> }>(
    '/api/telegram/bot/settings/:telegramUserId',
    { preHandler: botAuth },
    async (request, reply) => {
      const user = await linkedUser(request.params.telegramUserId);
      if (!user) {
        return notLinked(reply);
      }
      const body = request.body ?? {};
      const patch: Record<string, unknown> = {};
      for (const key of ['trades', 'logins', 'market', 'sessionAlerts'] as const) {
        if (typeof body[key] === 'boolean') {
          patch[key] = body[key];
        }
      }
      if (QUIET_PRESETS.includes(body.quietPreset as QuietPreset)) {
        patch.quietPreset = body.quietPreset;
      }
      if (Object.keys(patch).length > 0) {
        await updateTelegramSettings(user.id, patch);
      }
      if (body.language === 'ru' || body.language === 'en') {
        await execute('UPDATE users SET language = ? WHERE id = ?', [body.language, user.id]);
        user.language = body.language;
      }
      return settingsView(user);
    }
  );

  app.patch<{
    Params: { accountId: string };
    Body: { telegramUserId: string; muted?: boolean; autoTrades?: string; autoLogins?: boolean };
  }>('/api/telegram/bot/accounts/:accountId', { preHandler: botAuth }, async (request, reply) => {
    const user = await linkedUser(request.body.telegramUserId);
    if (!user) {
      return notLinked(reply);
    }
    const accountId = Number(request.params.accountId);
    const owned = await queryRows<{ id: number }[]>('SELECT id FROM user_accounts WHERE id = ? AND user_id = ? LIMIT 1', [
      accountId,
      user.id
    ]);
    if (!owned[0]) {
      return reply.code(404).send({ message: 'Account not found' });
    }
    const { muted, autoTrades, autoLogins } = request.body;
    if (typeof muted === 'boolean') {
      await setAccountMuted(user.id, accountId, muted);
    }
    if (autoTrades === 'off') {
      await execute('UPDATE user_accounts SET auto_confirm_trades = FALSE WHERE id = ?', [accountId]);
    } else if (autoTrades === 'incoming_only' || autoTrades === 'all') {
      await execute('UPDATE user_accounts SET auto_confirm_trades = TRUE, auto_confirm_trade_mode = ? WHERE id = ?', [
        autoTrades,
        accountId
      ]);
    }
    if (typeof autoLogins === 'boolean') {
      await execute('UPDATE user_accounts SET auto_confirm_logins = ? WHERE id = ?', [autoLogins, accountId]);
    }
    return { success: true };
  });
};

export default botRoutes;
