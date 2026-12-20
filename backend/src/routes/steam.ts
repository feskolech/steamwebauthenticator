import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { execute, queryRows } from '../db/pool';
import { sendApiError } from '../utils/apiErrors';
import { requireSensitiveAuth } from '../utils/sensitiveAuth';
import {
  approveSteamQrLogin,
  generateSteamCode,
  listConfirmations,
  respondToConfirmation
} from '../services/steamService';
import type { AccountRef } from '../services/sessionStore';
import { withAccountSession } from '../services/steamSessionManager';
import {
  telegramConfirmationInlineKeyboard,
  telegramLoginCodeAlert,
  telegramNewConfirmationText,
  telegramNextCodeIn,
  telegramNextSteamCode
} from '../services/telegramCopy';
import { wsHub } from '../services/wsHub';
import { sendTelegramMessage } from '../services/telegramService';
import { createUserNotification } from '../services/webhookService';

type AccountBundle = {
  id: number;
  user_id: number;
  alias: string;
  password_hash: string;
  telegram_user_id: string | null;
  telegram_notify_login_codes: number;
  language: string;
};

const STALE_PENDING_RECONCILE_MINUTES = 2;
const STALE_PENDING_TTL_MINUTES = 30;
/** A bot claim ('processing') older than this belongs to a callback that died before releasing it. */
const STALE_PROCESSING_MINUTES = 2;

async function findAccountBundle(userId: number, accountId: number): Promise<AccountBundle | null> {
  const rows = await queryRows<AccountBundle[]>(
    `SELECT a.id, a.user_id, a.alias, u.password_hash, u.telegram_user_id, u.telegram_notify_login_codes, u.language
     FROM user_accounts a
     JOIN users u ON u.id = a.user_id
     WHERE a.id = ? AND a.user_id = ?
     LIMIT 1`,
    [accountId, userId]
  );

  return rows[0] ?? null;
}

function accountRef(account: AccountBundle): AccountRef {
  return { accountId: account.id, userId: account.user_id, passwordHash: account.password_hash };
}

function accountNotFound(reply: FastifyReply) {
  return reply.code(404).send({ message: 'Account not found' });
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

/** Stale 'processing' claims go back to 'pending' if Steam still lists them, otherwise to 'expired'. */
async function sweepStaleProcessing(
  accountId: number,
  kind: 'trade' | 'login' | 'other',
  activeConfirmationIds: string[]
): Promise<void> {
  const stale = `account_id = ?
       AND kind = ?
       AND status = 'processing'
       AND updated_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? MINUTE)`;
  if (activeConfirmationIds.length === 0) {
    await execute(`UPDATE confirmations_cache SET status = 'expired', updated_at = UTC_TIMESTAMP() WHERE ${stale}`, [
      accountId,
      kind,
      STALE_PROCESSING_MINUTES
    ]);
    return;
  }

  const placeholders = activeConfirmationIds.map(() => '?').join(', ');
  const params = [accountId, kind, STALE_PROCESSING_MINUTES, ...activeConfirmationIds];
  await execute(
    `UPDATE confirmations_cache SET status = 'pending', updated_at = UTC_TIMESTAMP()
     WHERE ${stale} AND confirmation_id IN (${placeholders})`,
    params
  );
  await execute(
    `UPDATE confirmations_cache SET status = 'expired', updated_at = UTC_TIMESTAMP()
     WHERE ${stale} AND confirmation_id NOT IN (${placeholders})`,
    params
  );
}

async function expireStalePendingByKind(
  accountId: number,
  kind: 'trade' | 'login' | 'other',
  activeConfirmationIds: string[]
): Promise<void> {
  await sweepStaleProcessing(accountId, kind, activeConfirmationIds);

  if (activeConfirmationIds.length === 0) {
    await execute(
      `UPDATE confirmations_cache
       SET status = 'expired', updated_at = UTC_TIMESTAMP()
       WHERE account_id = ?
         AND kind = ?
         AND status = 'pending'
         AND updated_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? MINUTE)`,
      [accountId, kind, STALE_PENDING_TTL_MINUTES]
    );
    return;
  }

  const placeholders = activeConfirmationIds.map(() => '?').join(', ');
  await execute(
    `UPDATE confirmations_cache
     SET status = 'expired', updated_at = UTC_TIMESTAMP()
     WHERE account_id = ?
       AND kind = ?
       AND status = 'pending'
       AND updated_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? MINUTE)
       AND confirmation_id NOT IN (${placeholders})`,
    [accountId, kind, STALE_PENDING_RECONCILE_MINUTES, ...activeConfirmationIds]
  );
}

/** Also sweeps rows stuck in 'processing' (a bot callback that died mid-claim). */
async function expireOldPending(accountId: number): Promise<void> {
  await execute(
    `UPDATE confirmations_cache
     SET status = 'expired', updated_at = UTC_TIMESTAMP()
     WHERE account_id = ?
       AND status IN ('pending', 'processing')
       AND updated_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? MINUTE)`,
    [accountId, STALE_PENDING_TTL_MINUTES]
  );
}

type RespondRequest = FastifyRequest<{
  Params: { accountId: string; confirmationId: string };
  Body: { nonce?: string };
}>;

/** Shared body of the trade/login confirm/reject routes. */
async function respondToSteamConfirmation(
  request: RespondRequest,
  reply: FastifyReply,
  kind: 'trade' | 'login',
  accept: boolean
) {
  const accountId = Number(request.params.accountId);
  const confirmationId = request.params.confirmationId;

  const account = await findAccountBundle(request.user.id, accountId);
  if (!account) {
    return accountNotFound(reply);
  }

  try {
    let nonce = request.body?.nonce;
    if (!nonce) {
      const rows = await queryRows<{ nonce: string }[]>(
        'SELECT nonce FROM confirmations_cache WHERE account_id = ? AND confirmation_id = ? LIMIT 1',
        [accountId, confirmationId]
      );
      nonce = rows[0]?.nonce;
    }

    if (!nonce) {
      return reply
        .code(400)
        .send({ message: accept ? 'Nonce is required for confirmation' : 'Nonce is required for rejection' });
    }

    const confirmationNonce = nonce;
    const success = await withAccountSession(
      accountRef(account),
      ({ ma, session }) => respondToConfirmation({ ma, session, confirmationId, nonce: confirmationNonce, accept }),
      { source: 'web' }
    );

    if (!success) {
      return reply.code(400).send({ message: accept ? 'Steam rejected confirmation' : 'Steam rejected operation' });
    }

    const status = accept ? 'confirmed' : 'rejected';
    await execute(
      `UPDATE confirmations_cache
       SET status = ?, updated_at = UTC_TIMESTAMP()
       WHERE account_id = ? AND confirmation_id = ?`,
      [status, accountId, confirmationId]
    );

    await execute(
      "INSERT INTO logs (user_id, account_id, type, details) VALUES (?, ?, ?, JSON_OBJECT('confirmationId', ?, 'action', ?))",
      [request.user.id, accountId, kind, confirmationId, accept ? 'confirm' : 'reject']
    );

    wsHub.sendToUser(request.user.id, `${kind}:${status}`, { accountId, confirmationId });
    return { success: true };
  } catch (error) {
    return sendApiError(request, reply, error);
  }
}

const steamRoutes: FastifyPluginAsync = async (app) => {
  app.post<{
    Params: { accountId: string };
    Body: { qrUrl?: string };
  }>('/api/steamauth/:accountId/qr-login/approve', { preHandler: app.authenticate }, async (request, reply) => {
    if (!requireSensitiveAuth(request, reply)) {
      return;
    }

    const accountId = Number(request.params.accountId);
    const qrUrl = request.body.qrUrl?.trim();
    if (!Number.isSafeInteger(accountId) || accountId <= 0 || !qrUrl || qrUrl.length > 512) {
      return reply.code(400).send({ message: 'A valid Steam login QR is required' });
    }

    const account = await findAccountBundle(request.user.id, accountId);
    if (!account) {
      return accountNotFound(reply);
    }

    try {
      const result = await withAccountSession(
        accountRef(account),
        ({ ma, session }) => approveSteamQrLogin({ ma, session, qrChallengeUrl: qrUrl }),
        { source: 'web' }
      );

      const location = [result.info.location?.city, result.info.location?.state, result.info.location?.geoloc]
        .filter((value): value is string => Boolean(value))
        .join(', ');

      await execute(
        `INSERT INTO logs (user_id, account_id, type, details)
         VALUES (?, ?, 'login', JSON_OBJECT('action', 'qr_login_approved', 'device', ?, 'ip', ?, 'location', ?))`,
        [request.user.id, accountId, result.info.deviceFriendlyName ?? null, result.info.ip ?? null, location || null]
      );

      return {
        success: true,
        device: result.info.deviceFriendlyName ?? null,
        ip: result.info.ip ?? null,
        location: location || null
      };
    } catch (error) {
      return sendApiError(request, reply, error);
    }
  });

  app.get<{ Params: { accountId: string } }>(
    '/api/steamauth/:accountId/trades',
    { preHandler: app.authenticate },
    async (request, reply) => {
      const accountId = Number(request.params.accountId);

      const account = await findAccountBundle(request.user.id, accountId);
      if (!account) {
        return accountNotFound(reply);
      }

      try {
        const { confirmations } = await withAccountSession(
          accountRef(account),
          async ({ ma, session }) => ({ ma, confirmations: await listConfirmations(ma, session) }),
          { source: 'web' }
        );

        const trades = confirmations.filter((c) => c.type === 'trade');
        const tradeIds = trades.map((item) => item.id);

        for (const conf of trades) {
          const inserted = await execute(
            `INSERT IGNORE INTO confirmations_cache (account_id, confirmation_id, nonce, kind, headline, summary, status)
             VALUES (?, ?, ?, 'trade', ?, ?, 'pending')`,
            [accountId, conf.id, conf.nonce, conf.headline, conf.summary]
          );

          if (inserted.affectedRows === 0) {
            await execute(
              `UPDATE confirmations_cache
               SET nonce = ?, headline = ?, summary = ?, updated_at = UTC_TIMESTAMP()
               WHERE account_id = ? AND confirmation_id = ? AND status <> 'processing'`,
              [conf.nonce, conf.headline, conf.summary, accountId, conf.id]
            );
          } else {
            await createUserNotification(request.user.id, 'trade', {
              accountId,
              accountAlias: account.alias,
              confirmationId: conf.id,
              kind: 'trade',
              headline: conf.headline,
              summary: conf.summary
            });

            await execute(
              `INSERT INTO logs (user_id, account_id, type, details)
               VALUES (?, ?, 'trade', JSON_OBJECT('action', 'incoming', 'confirmationId', ?, 'headline', ?, 'summary', ?))`,
              [request.user.id, accountId, conf.id, conf.headline, conf.summary]
            );
            wsHub.sendToUser(request.user.id, 'trade:new', {
              accountId,
              confirmationId: conf.id,
              headline: conf.headline,
              summary: conf.summary
            });
          }
        }

        await expireStalePendingByKind(accountId, 'trade', tradeIds);

        return { items: trades };
      } catch (error) {
        return sendApiError(request, reply, error);
      }
    }
  );

  app.get<{ Params: { accountId: string } }>(
    '/api/steamauth/:accountId/logins',
    { preHandler: app.authenticate },
    async (request, reply) => {
      const accountId = Number(request.params.accountId);

      const account = await findAccountBundle(request.user.id, accountId);
      if (!account) {
        return accountNotFound(reply);
      }

      try {
        const { ma, confirmations } = await withAccountSession(
          accountRef(account),
          async ({ ma, session }) => ({ ma, confirmations: await listConfirmations(ma, session) }),
          { source: 'web' }
        );

        const loginConfirms = confirmations.filter((c) => c.type === 'login');
        const loginIds = loginConfirms.map((item) => item.id);

        for (const conf of loginConfirms) {
          const inserted = await execute(
            `INSERT IGNORE INTO confirmations_cache (account_id, confirmation_id, nonce, kind, headline, summary, status)
             VALUES (?, ?, ?, 'login', ?, ?, 'pending')`,
            [accountId, conf.id, conf.nonce, conf.headline, conf.summary]
          );

          if (inserted.affectedRows === 0) {
            await execute(
              `UPDATE confirmations_cache
               SET nonce = ?, headline = ?, summary = ?, updated_at = UTC_TIMESTAMP()
               WHERE account_id = ? AND confirmation_id = ? AND status <> 'processing'`,
              [conf.nonce, conf.headline, conf.summary, accountId, conf.id]
            );
          } else {
            await createUserNotification(request.user.id, 'login', {
              accountId,
              accountAlias: account.alias,
              confirmationId: conf.id,
              kind: 'login',
              headline: conf.headline,
              summary: conf.summary
            });

            await execute(
              `INSERT INTO logs (user_id, account_id, type, details)
               VALUES (?, ?, 'login', JSON_OBJECT('action', 'incoming', 'confirmationId', ?, 'headline', ?, 'summary', ?))`,
              [request.user.id, accountId, conf.id, conf.headline, conf.summary]
            );
            wsHub.sendToUser(request.user.id, 'login:new', {
              accountId,
              confirmationId: conf.id,
              headline: conf.headline,
              summary: conf.summary
            });

            if (account.telegram_user_id) {
              if (account.telegram_notify_login_codes) {
                await sendLoginCodeAlert({
                  telegramUserId: account.telegram_user_id,
                  language: account.language,
                  cacheId: Number(inserted.insertId),
                  alias: account.alias,
                  steamid: ma.Session?.SteamID ?? ma.steamid ?? 'unknown',
                  confirmationId: conf.id,
                  headline: conf.headline,
                  summary: conf.summary,
                  sharedSecret: ma.shared_secret
                });
              } else {
                await sendTelegramMessage(
                  account.telegram_user_id,
                  telegramNewConfirmationText(account.language, 'login', account.alias, conf.headline),
                  {
                    inlineKeyboard: telegramConfirmationInlineKeyboard(
                      account.language,
                      'login',
                      Number(inserted.insertId)
                    )
                  }
                );
              }
            }
          }
        }

        await expireStalePendingByKind(accountId, 'login', loginIds);

        return { items: loginConfirms };
      } catch (error) {
        return sendApiError(request, reply, error);
      }
    }
  );

  app.post<{
    Params: { accountId: string; confirmationId: string };
    Body: { nonce?: string };
  }>('/api/steamauth/:accountId/trades/:confirmationId/confirm', { preHandler: app.authenticate }, (request, reply) =>
    respondToSteamConfirmation(request, reply, 'trade', true)
  );

  app.post<{
    Params: { accountId: string; confirmationId: string };
    Body: { nonce?: string };
  }>('/api/steamauth/:accountId/trades/:confirmationId/reject', { preHandler: app.authenticate }, (request, reply) =>
    respondToSteamConfirmation(request, reply, 'trade', false)
  );

  app.post<{
    Params: { accountId: string; confirmationId: string };
    Body: { nonce?: string };
  }>('/api/steamauth/:accountId/logins/:confirmationId/confirm', { preHandler: app.authenticate }, (request, reply) =>
    respondToSteamConfirmation(request, reply, 'login', true)
  );

  app.post<{
    Params: { accountId: string; confirmationId: string };
    Body: { nonce?: string };
  }>('/api/steamauth/:accountId/logins/:confirmationId/reject', { preHandler: app.authenticate }, (request, reply) =>
    respondToSteamConfirmation(request, reply, 'login', false)
  );

  app.get<{ Params: { accountId: string } }>(
    '/api/steamauth/:accountId/queue',
    { preHandler: app.authenticate },
    async (request, reply) => {
      const accountId = Number(request.params.accountId);

      const ownership = await queryRows<{ id: number }[]>(
        'SELECT id FROM user_accounts WHERE id = ? AND user_id = ? LIMIT 1',
        [accountId, request.user.id]
      );

      if (!ownership[0]) {
        return reply.code(404).send({ message: 'Account not found' });
      }

      await expireOldPending(accountId);

      const items = await queryRows<any[]>(
        `SELECT confirmation_id, nonce, kind, headline, summary, status, created_at, updated_at
         FROM confirmations_cache
         WHERE account_id = ?
           AND status = 'pending'
         ORDER BY updated_at DESC
         LIMIT 200`,
        [accountId]
      );

      return { items };
    }
  );
};

export default steamRoutes;
