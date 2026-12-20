import { timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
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
import { withAccountSession } from '../services/steamSessionManager';
import { wsHub } from '../services/wsHub';

let legacyAuthWarned = false;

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

  if (!legacyAuthWarned) {
    legacyAuthWarned = true;
    request.log.warn('BOT_API_SECRET is not set; falling back to legacy x-telegram-bot-token auth');
  }

  const rawToken = request.headers['x-telegram-bot-token'];
  if (Array.isArray(rawToken)) {
    return reply.code(401).send({ message: 'Invalid bot token' });
  }

  const token = rawToken;
  if (!env.TELEGRAM_BOT_TOKEN || token !== env.TELEGRAM_BOT_TOKEN) {
    return reply.code(401).send({ message: 'Invalid bot token' });
  }
}

const botRoutes: FastifyPluginAsync = async (app) => {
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
    const accounts = await queryRows<{ id: number; alias: string }[]>(
      'SELECT id, alias FROM user_accounts WHERE user_id = ? ORDER BY alias LIMIT 50',
      [user.id]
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
        "UPDATE confirmations_cache SET status = 'confirmed', updated_at = UTC_TIMESTAMP() WHERE account_id = ? AND confirmation_id = ?",
        [account.id, request.body.confirmationId]
      );
    } catch (error) {
      return sendApiError(request, reply, error);
    }

    return { success: true, language: user.language ?? 'en' };
  });

  app.post<{
    Body: {
      telegramUserId: string;
      cacheId: number;
      accept: boolean;
    };
  }>('/api/telegram/bot/respond', { preHandler: botAuth }, async (request, reply) => {
    const users = await queryRows<{ id: number; password_hash: string; language: string }[]>(
      'SELECT id, password_hash, language FROM users WHERE telegram_user_id = ? LIMIT 1',
      [request.body.telegramUserId]
    );

    const user = users[0];
    if (!user) {
      return reply.code(404).send({ message: 'No linked user for telegram id' });
    }

    const rows = await queryRows<
      {
        account_id: number;
        confirmation_id: string;
        nonce: string | null;
        kind: string;
        status: string;
      }[]
    >(
      `SELECT c.account_id, c.confirmation_id, c.nonce, c.kind, c.status
       FROM confirmations_cache c
       JOIN user_accounts a ON a.id = c.account_id
       WHERE c.id = ?
         AND a.user_id = ?
       LIMIT 1`,
      [request.body.cacheId, user.id]
    );

    const item = rows[0];
    if (!item) {
      return reply.code(404).send({ message: 'Confirmation not found' });
    }

    if (item.status !== 'pending') {
      return reply.code(409).send({ code: 'CONFIRMATION_GONE', message: `Confirmation already ${item.status}` });
    }

    const nonce = item.nonce;
    if (!nonce) {
      return reply.code(400).send({ message: 'Nonce missing' });
    }

    // Claim the row before contacting Steam so two callbacks can never act on it twice.
    const claimed = await execute(
      "UPDATE confirmations_cache SET status = 'processing', updated_at = UTC_TIMESTAMP() WHERE id = ? AND status = 'pending'",
      [request.body.cacheId]
    );
    if (claimed.affectedRows === 0) {
      return sendApiError(request, reply, new ApiError('CONFIRMATION_GONE'));
    }

    // Best effort: a failed release must not mask the original outcome (the stale sweep recovers the row).
    const releaseClaim = async () => {
      try {
        await execute(
          "UPDATE confirmations_cache SET status = 'pending', updated_at = UTC_TIMESTAMP() WHERE id = ? AND status = 'processing'",
          [request.body.cacheId]
        );
      } catch (releaseError) {
        request.log.error(
          { err: sanitizeErrorForLog(releaseError), cacheId: request.body.cacheId },
          'Failed to release confirmation claim'
        );
      }
    };

    let success: boolean;
    try {
      success = await withAccountSession(
        { accountId: item.account_id, userId: user.id, passwordHash: user.password_hash },
        ({ ma, session }) =>
          respondToConfirmation({
            ma,
            session,
            confirmationId: item.confirmation_id,
            nonce,
            accept: request.body.accept
          }),
        { source: 'bot' }
      );
    } catch (error) {
      await releaseClaim();
      return sendApiError(request, reply, error);
    }

    if (!success) {
      await releaseClaim();
      return reply.code(400).send({ message: 'Steam confirmation failed' });
    }

    const nextStatus = request.body.accept ? 'confirmed' : 'rejected';
    await execute(
      'UPDATE confirmations_cache SET status = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?',
      [nextStatus, request.body.cacheId]
    );

    if (item.kind === 'trade' || item.kind === 'login') {
      await execute(
        `INSERT INTO logs (user_id, account_id, type, details)
         VALUES (?, ?, ?, JSON_OBJECT('confirmationId', ?, 'action', ?, 'source', 'telegram_inline'))`,
        [user.id, item.account_id, item.kind, item.confirmation_id, request.body.accept ? 'confirm' : 'reject']
      );

      wsHub.sendToUser(user.id, `${item.kind}:${request.body.accept ? 'confirmed' : 'rejected'}`, {
        accountId: item.account_id,
        confirmationId: item.confirmation_id
      });
    }

    return {
      success: true,
      kind: item.kind,
      accountId: item.account_id,
      confirmationId: item.confirmation_id,
      status: nextStatus,
      language: user.language ?? 'en'
    };
  });
};

export default botRoutes;
