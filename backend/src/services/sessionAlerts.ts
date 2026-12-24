import type { FastifyInstance } from 'fastify';
import { env } from '../config/env';
import { execute, queryRows } from '../db/pool';
import { withAccountLock } from '../utils/accountLock';
import { loadHealth, saveHealth, type HealthStatus } from './sessionHealth';
import {
  buildSessionExpiredMessage,
  clearSessionExpiredNotifications,
  replaceSessionExpiredNotification
} from './sessionNotificationService';
import { sessionEvents, type SessionTransition } from './steamSessionManager';
import { telegramSessionBroken, telegramSessionRecovered } from './telegramCopy';
import { sendTelegramMessage } from './telegramService';
import { getTelegramSettingsSafe, shouldNotify } from './telegramSettingsService';

/** The emitter may still hold the account lock (a reconnect can take ~60 s); wait it out. */
const ALERT_LOCK_OPTS = { waitMs: 120_000 };

type OwnerRow = { alias: string; telegram_user_id: string | null; language: string | null };

const inFlight = new Set<Promise<void>>();

async function loadOwner(t: SessionTransition): Promise<OwnerRow | null> {
  const rows = await queryRows<OwnerRow[]>(
    `SELECT a.alias, u.telegram_user_id, u.language
     FROM user_accounts a
     JOIN users u ON u.id = a.user_id
     WHERE a.id = ? AND a.user_id = ?
     LIMIT 1`,
    [t.accountId, t.userId]
  );
  return rows[0] ?? null;
}

async function markNotified(accountId: number, notifiedStatus: HealthStatus): Promise<void> {
  const row = await loadHealth(accountId);
  if (row) {
    await saveHealth(accountId, { ...row, notifiedStatus });
  }
}

async function wantsSessionAlerts(t: SessionTransition): Promise<boolean> {
  return shouldNotify(await getTelegramSettingsSafe(t.userId), 'session', t.accountId);
}

async function notifyBroken(t: SessionTransition, owner: OwnerRow): Promise<void> {
  if (owner.telegram_user_id && (await wantsSessionAlerts(t))) {
    sendTelegramMessage(
      owner.telegram_user_id,
      telegramSessionBroken(owner.language, owner.alias, `${env.APP_URL}/accounts/${t.accountId}`)
    );
  }
  await replaceSessionExpiredNotification(t.userId, {
    accountId: t.accountId,
    accountAlias: owner.alias,
    message: buildSessionExpiredMessage(t.reason !== 'no_refresh_token', owner.language)
  });
  await execute(
    "INSERT INTO logs (user_id, account_id, type, details) VALUES (?, ?, 'system', JSON_OBJECT('event', 'session_expired'))",
    [t.userId, t.accountId]
  );
}

async function notifyRecovered(t: SessionTransition, owner: OwnerRow): Promise<void> {
  if (owner.telegram_user_id && (await wantsSessionAlerts(t))) {
    sendTelegramMessage(owner.telegram_user_id, telegramSessionRecovered(owner.language, owner.alias));
  }
  await clearSessionExpiredNotifications(t.userId, t.accountId);
}

/**
 * One alert per broken transition, a recovery message for broken -> ok. Runs under the account lock so the
 * notified_status check-and-set cannot interleave with health writes or a duplicate event;
 * the current row (not the event) decides, so stale or repeated events are dropped.
 */
async function handleTransition(t: SessionTransition): Promise<void> {
  const goingBroken = t.to === 'broken';
  const leavingBroken = t.from === 'broken' && t.to !== 'broken';
  if (!goingBroken && !leavingBroken) {
    return;
  }

  await withAccountLock(
    t.accountId,
    async () => {
      const row = await loadHealth(t.accountId);
      if (!row || row.status !== t.to) {
        return;
      }
      if (goingBroken && row.notifiedStatus === 'broken') {
        return;
      }
      // Only act on leaving a broken state the owner was told about (pairs with a broken alert).
      if (leavingBroken && row.notifiedStatus !== 'broken') {
        return;
      }

      if (goingBroken) {
        const owner = await loadOwner(t);
        if (!owner) {
          return;
        }
        await notifyBroken(t, owner);
        await markNotified(t.accountId, 'broken');
        return;
      }

      // Any exit from broken re-arms the broken alert; only broken -> ok gets the recovery message.
      if (t.to === 'ok') {
        const owner = await loadOwner(t);
        if (owner) {
          await notifyRecovered(t, owner);
        }
      } else {
        await clearSessionExpiredNotifications(t.userId, t.accountId);
      }
      await markNotified(t.accountId, t.to);
    },
    ALERT_LOCK_OPTS
  );
}

function onTransition(t: SessionTransition): void {
  const task = handleTransition(t)
    .catch((error) => {
      console.error(
        `Session alert failed for account ${t.accountId} (${String(t.from)} -> ${t.to}):`,
        error instanceof Error ? error.message : String(error)
      );
    })
    .finally(() => {
      inFlight.delete(task);
    });
  inFlight.add(task);
}

export function registerHealthAlerts(app: FastifyInstance): void {
  sessionEvents.on('transition', onTransition);
  app.addHook('onClose', async () => {
    sessionEvents.off('transition', onTransition);
    await drainHealthAlerts();
  });
}

/** Resolves once every alert started so far has finished (tests, graceful shutdown). */
export async function drainHealthAlerts(): Promise<void> {
  while (inFlight.size > 0) {
    await Promise.allSettled([...inFlight]);
  }
}
