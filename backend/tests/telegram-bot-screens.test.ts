jest.mock('../src/db/pool', () => ({ queryRows: jest.fn(), execute: jest.fn(), db: { getConnection: jest.fn() } }));
jest.mock('../src/config/env', () => {
  const actual = jest.requireActual('../src/config/env');
  return { ...actual, env: { ...actual.env, BOT_API_SECRET: 's3cret' } };
});
jest.mock('../src/services/steamService', () => ({
  ...jest.requireActual('../src/services/steamService'),
  respondToConfirmation: jest.fn()
}));
jest.mock('../src/services/steamSessionManager', () => ({
  ...jest.requireActual('../src/services/steamSessionManager'),
  withAccountSession: jest.fn(async (_ref: unknown, fn: (ctx: unknown) => unknown) => fn({ ma: {}, session: null })),
  getSessionHealth: jest.fn()
}));
jest.mock('../src/services/wsHub', () => ({ wsHub: { sendToUser: jest.fn() } }));

import type { InjectOptions } from 'fastify';
import { buildApp } from '../src/app';
import { execute, queryRows } from '../src/db/pool';
import { respondToConfirmation } from '../src/services/steamService';
import { getSessionHealth } from '../src/services/steamSessionManager';
import { encryptForUser } from '../src/utils/crypto';

const HASH = '$2a$10$123456789012345678901u4u56DxsYjQbTkM1Y5AcQq5VULh1l9Km';
const secret = Buffer.from('x'.repeat(20)).toString('base64');
const ma = encryptForUser(JSON.stringify({ account_name: 'm', shared_secret: secret, identity_secret: secret }), HASH, 7);
const row = (id: number, over = {}) => ({
  id, account_id: 11, alias: 'main', confirmation_id: `c${id}`, nonce: `n${id}`, kind: 'trade', status: 'pending',
  headline: 'Dimon', summary: 'AK-47', details_json: null, ...over
});

let user: unknown[];
let accounts: unknown[];
let requests: ReturnType<typeof row>[];
const steam = respondToConfirmation as jest.Mock;
const run = execute as jest.Mock;

async function call(options: InjectOptions) {
  const app = await buildApp();
  const response = await app.inject({ ...options, headers: { 'x-bot-api-secret': 's3cret' } });
  await app.close();
  return response;
}

beforeEach(() => {
  jest.clearAllMocks();
  user = [{ id: 7, password_hash: HASH, language: 'ru' }];
  accounts = [];
  requests = [];
  steam.mockResolvedValue(true);
  run.mockResolvedValue({ affectedRows: 1 });
  (queryRows as jest.Mock).mockImplementation(async (sql: string, params: unknown[]) => {
    if (/FROM telegram_messages|telegram_notification_settings|telegram_account_mutes/.test(sql)) return [];
    if (/FROM users WHERE telegram_user_id/.test(sql)) return user;
    if (/FROM confirmations_cache c/.test(sql) && !/COUNT/.test(sql)) {
      return /c\.id = \?/.test(sql) ? requests.filter((item) => item.id === params[0]) : requests;
    }
    if (/FROM user_accounts/.test(sql)) return accounts;
    return [];
  });
});

describe('bot screens API', () => {
  it('overview keeps going when one account cannot be read', async () => {
    const base = { auto_confirm_trades: 1, auto_confirm_trade_mode: 'incoming_only', auto_confirm_logins: 0, pending: 2 };
    accounts = [{ id: 11, alias: 'main', encrypted_ma: ma, ...base }, { id: 12, alias: 'bad', encrypted_ma: 'zzz', ...base }];
    (getSessionHealth as jest.Mock).mockResolvedValue({ status: 'ok', canApproveQr: true });
    const body = (await call({ method: 'GET', url: '/api/telegram/bot/overview/1' })).json();
    expect(body).toMatchObject({ language: 'ru', pendingTotal: 4 });
    expect(body.accounts[0]).toMatchObject({ id: 11, code: expect.stringMatching(/^\w{5}$/), autoTrades: 'incoming_only', health: { status: 'ok' } });
    expect(body.accounts[1]).toMatchObject({ id: 12, code: null, health: { status: 'broken' } });
    expect(JSON.stringify(body)).not.toContain(secret);
  });

  it('answers 404 for an unlinked Telegram user', async () => {
    user = [];
    for (const path of ['overview', 'inbox', 'settings']) {
      expect((await call({ method: 'GET', url: `/api/telegram/bot/${path}/1` })).statusCode).toBe(404);
    }
  });

  it('inbox returns ready texts and marks what may be approved in bulk', async () => {
    requests = [row(1), row(2, { kind: 'login', headline: 'Steam sign-in request from PC' }), row(3, { summary: 'You will receive nothing' })];
    const { items } = (await call({ method: 'GET', url: '/api/telegram/bot/inbox/1' })).json();
    expect(items.map((item: { bulk: boolean }) => item.bulk)).toEqual([true, false, false]);
    expect(items[0].text).toContain('💱 Обмен · main');
  });

  it('approve all skips sign-ins and one-sided trades', async () => {
    requests = [row(1), row(2, { kind: 'login' }), row(3, { summary: 'You will receive nothing' }), row(4)];
    const response = await call({ method: 'POST', url: '/api/telegram/bot/confirm-all', payload: { telegramUserId: '1', accountId: 11 } });
    expect(response.json()).toEqual({ confirmed: 2, failed: 0 });
    expect(steam.mock.calls.map(([params]) => params.confirmationId)).toEqual(['c1', 'c4']);
  });

  it('a one-sided trade needs a second tap; rejecting it does not', async () => {
    requests = [row(3, { summary: 'You will receive nothing' })];
    const send = (extra: object) =>
      call({ method: 'POST', url: '/api/telegram/bot/respond', payload: { telegramUserId: '1', cacheId: 3, ...extra } });
    const first = await send({ accept: true });
    expect(first.statusCode).toBe(409);
    expect(first.json().code).toBe('NEEDS_SECOND_TAP');
    expect(steam).not.toHaveBeenCalled();
    expect((await send({ accept: true, sure: true })).statusCode).toBe(200);
    expect((await send({ accept: false })).statusCode).toBe(200);
  });

  it('ignores unknown settings and values', async () => {
    const patch = (payload: object) => call({ method: 'PATCH', url: '/api/telegram/bot/settings/1', payload });
    await patch({ role: 'admin', quietPreset: '00-24', trades: 'yes' });
    expect(run).not.toHaveBeenCalled();
    expect((await patch({ quietPreset: '23-08', language: 'en' })).json()).toMatchObject({ language: 'en' });
    expect(run).toHaveBeenCalledWith(expect.stringContaining('telegram_notification_settings'), [7, true, true, true, true, '23-08']);
  });

  it('changes only accounts of the linked user', async () => {
    const response = await call({ method: 'PATCH', url: '/api/telegram/bot/accounts/99', payload: { telegramUserId: '1', autoLogins: true } });
    expect(response.statusCode).toBe(404);
    expect(run).not.toHaveBeenCalled();
  });
});
