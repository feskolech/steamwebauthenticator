import type { FastifyPluginAsync } from 'fastify';
import { execute, queryRows } from '../db/pool';
import { decryptForUser } from '../utils/crypto';
import { parseMaFile } from '../utils/mafile';
import { sendApiError } from '../utils/apiErrors';
import { generateSteamCode, respondToConfirmation } from '../services/steamService';
import { listAccountTagsByAccountIds } from '../services/accountOrganizationService';
import { finishResolvedCards } from '../services/confirmationCards';
import { withAccountSession } from '../services/steamSessionManager';

async function getAccountForUser(userId: number, accountId: number): Promise<any> {
  const rows = await queryRows<any[]>(
    `SELECT a.*, u.password_hash
     FROM user_accounts a
     JOIN users u ON u.id = a.user_id
     WHERE a.id = ? AND a.user_id = ?
     LIMIT 1`,
    [accountId, userId]
  );

  if (!rows[0]) {
    throw new Error('Account not found');
  }

  return rows[0];
}

const userApiRoutes: FastifyPluginAsync = async (app) => {
  app.get('/api/user/accounts', { preHandler: app.authenticate }, async (request) => {
    const accounts = await queryRows<any[]>(
      `SELECT a.id, a.alias, a.account_name, a.steamid, a.auto_confirm, a.auto_confirm_trades,
              a.auto_confirm_trade_mode, a.auto_confirm_logins, a.auto_confirm_delay_sec, a.last_code, a.last_active,
              a.folder_id, f.name AS folder_name
       FROM user_accounts a
       LEFT JOIN account_folders f ON f.id = a.folder_id AND f.user_id = a.user_id
       WHERE a.user_id = ?
       ORDER BY a.created_at DESC`,
      [request.user.id]
    );

    const tagMap = await listAccountTagsByAccountIds(
      request.user.id,
      accounts.map((item) => Number(item.id))
    );

    return {
      items: accounts.map((item) => ({
        id: item.id,
        alias: item.alias,
        accountName: item.account_name,
        steamid: item.steamid,
        autoConfirm: Boolean(item.auto_confirm ?? item.auto_confirm_trades),
        autoConfirmTrades: Boolean(item.auto_confirm_trades ?? item.auto_confirm),
        autoConfirmTradeMode: item.auto_confirm_trade_mode === 'incoming_only' ? 'incoming_only' : 'all',
        autoConfirmLogins: Boolean(item.auto_confirm_logins),
        autoConfirmDelaySec: item.auto_confirm_delay_sec,
        folderId: item.folder_id,
        folderName: item.folder_name,
        tags: tagMap.get(Number(item.id)) ?? [],
        lastCode: item.last_code,
        lastActive: item.last_active
      }))
    };
  });

  app.get<{ Params: { id: string } }>('/api/account/:id/code', { preHandler: app.authenticate }, async (request, reply) => {
    const accountId = Number(request.params.id);

    try {
      const account = await getAccountForUser(request.user.id, accountId);
      const ma = parseMaFile(decryptForUser(account.encrypted_ma, account.password_hash, request.user.id));
      const code = generateSteamCode(ma.shared_secret);

      await execute('UPDATE user_accounts SET last_code = ?, last_active = UTC_TIMESTAMP() WHERE id = ?', [
        code,
        accountId
      ]);

      return { code, generatedAt: new Date().toISOString() };
    } catch (error: any) {
      return reply.code(404).send({ message: error.message });
    }
  });

  app.post<{ Params: { id: string; offerid: string }; Body: { nonce?: string } }>(
    '/api/account/:id/confirm/trade/:offerid',
    { preHandler: app.authenticate },
    async (request, reply) => {
      const accountId = Number(request.params.id);
      const confirmationId = request.params.offerid;

      let account: any;
      try {
        account = await getAccountForUser(request.user.id, accountId);
      } catch (error: any) {
        return reply.code(404).send({ message: error.message });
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
          return reply.code(400).send({ message: 'Missing nonce. Fetch trade queue first.' });
        }

        const confirmationNonce = nonce;
        const success = await withAccountSession(
          { accountId, userId: request.user.id, passwordHash: account.password_hash },
          ({ ma, session }) =>
            respondToConfirmation({ ma, session, confirmationId, nonce: confirmationNonce, accept: true }),
          { source: 'api' }
        );

        if (!success) {
          return reply.code(400).send({ message: 'Confirmation failed' });
        }

        await execute(
          "UPDATE confirmations_cache SET status = 'confirmed', resolved_by = 'api', updated_at = UTC_TIMESTAMP() WHERE account_id = ? AND confirmation_id = ?",
          [accountId, confirmationId]
        );
        void finishResolvedCards();

        return { success: true };
      } catch (error) {
        return sendApiError(request, reply, error);
      }
    }
  );
};

export default userApiRoutes;
