jest.mock('../src/db/pool', () => ({ queryRows: jest.fn(), execute: jest.fn() }));
jest.mock('../src/utils/redis', () => ({ getRedis: jest.fn(() => null) }));
jest.mock('axios');
jest.mock('../src/services/webhookService', () => ({ createUserNotification: jest.fn() }));
jest.mock('../src/services/wsHub', () => ({ wsHub: { sendToUser: jest.fn() } }));
jest.mock('../src/services/steamSessionManager', () => {
  const { EventEmitter } = jest.requireActual('events');
  return {
    sessionEvents: new EventEmitter(),
    withAccountSession: jest.fn(),
    reconnectWithoutPassword: jest.fn()
  };
});
jest.mock('../src/services/steamService', () => ({
  ...jest.requireActual('../src/services/steamService'),
  listConfirmations: jest.fn(),
  respondToConfirmation: jest.fn(),
  isIncomingOnlyTradeOffer: jest.fn(),
  generateSteamCode: jest.fn(() => 'ABCDE')
}));

import type { FastifyInstance } from 'fastify';
import { execute, queryRows } from '../src/db/pool';
import { env } from '../src/config/env';
import {
  reconnectWithoutPassword,
  sessionEvents,
  withAccountSession
} from '../src/services/steamSessionManager';
import { listConfirmations, respondToConfirmation } from '../src/services/steamService';
import { resetPollerState, runCycle } from '../src/jobs/confirmationPoller';

const NOW = new Date('2026-12-20T12:00:00Z');
const ma = { account_name: 'acc', shared_secret: 'c2VjcmV0', steamid: '7656' };

type AccountRow = Record<string, unknown>;

function account(overrides: AccountRow = {}): AccountRow {
  return {
    id: 7,
    user_id: 3,
    alias: 'main',
    auto_confirm_trades: 0,
    auto_confirm_trade_mode: 'all',
    auto_confirm_logins: 0,
    auto_confirm_delay_sec: 0,
    password_hash: 'hash',
    telegram_user_id: null,
    telegram_notify_login_codes: 0,
    language: 'en',
    health_status: null,
    health_reason: null,
    health_fail_count: null,
    next_poll_at: null,
    ...overrides
  };
}

function trade(id: string) {
  return { id, nonce: `n${id}`, type: 'trade', creatorId: `offer${id}`, headline: 'Trade', summary: 's' };
}

let accounts: AccountRow[] = [];
let cacheStatus = 'pending';

type FakeApp = { log: { warn: jest.Mock; info: jest.Mock; error: jest.Mock; debug: jest.Mock } };

function fakeApp(): FakeApp {
  return { log: { warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() } };
}

const cycle = (app: FakeApp) => runCycle(app as unknown as FastifyInstance, NOW);

beforeEach(() => {
  jest.clearAllMocks();
  resetPollerState();
  sessionEvents.removeAllListeners();
  accounts = [account()];
  cacheStatus = 'pending';
  (queryRows as jest.Mock).mockImplementation(async (sql: string) => {
    if (/FROM user_accounts a/.test(sql)) return accounts;
    if (/FROM confirmations_cache/.test(sql)) {
      return [{ id: 99, created_at: new Date(Date.now() - 60_000), status: cacheStatus, nonce: '' }];
    }
    return [];
  });
  (execute as jest.Mock).mockImplementation(async () => ({ affectedRows: 0, insertId: 0 }));
  (withAccountSession as jest.Mock).mockImplementation(async (_ref, fn) => fn({ ma, session: null }));
  (listConfirmations as jest.Mock).mockResolvedValue([]);
  (respondToConfirmation as jest.Mock).mockResolvedValue(true);
});

function staleExpiryCalls(): unknown[] {
  return (execute as jest.Mock).mock.calls.filter(
    ([sql]) => /UPDATE confirmations_cache/.test(sql) && /status = 'expired'/.test(sql)
  );
}

describe('confirmation poller runCycle', () => {
  it('skips account until next_poll_at', async () => {
    accounts = [account({ next_poll_at: new Date(NOW.getTime() + 60_000) })];
    await cycle(fakeApp());
    expect(withAccountSession).not.toHaveBeenCalled();
    expect(listConfirmations).not.toHaveBeenCalled();
  });

  it('polls an account whose next_poll_at has passed', async () => {
    accounts = [account({ next_poll_at: new Date(NOW.getTime() - 1000) })];
    await cycle(fakeApp());
    expect(listConfirmations).toHaveBeenCalledTimes(1);
    expect(withAccountSession).toHaveBeenCalledWith(
      { accountId: 7, userId: 3, passwordHash: 'hash' },
      expect.any(Function),
      { source: 'poller' }
    );
  });

  it('polls web-only users too', async () => {
    await cycle(fakeApp());
    const selectSql = (queryRows as jest.Mock).mock.calls
      .map(([sql]) => sql as string)
      .find((sql) => /FROM user_accounts a/.test(sql)) as string;
    expect(selectSql).toBeDefined();
    expect(selectSql).not.toMatch(/telegram_user_id IS NOT NULL/);
    expect(selectSql).not.toMatch(/WHERE/);
    expect(selectSql).toMatch(/LEFT JOIN account_session_health/);
    expect(listConfirmations).toHaveBeenCalledTimes(1);
  });

  it('one failing auto-confirm does not stop the rest', async () => {
    accounts = [account({ auto_confirm_trades: 1 })];
    (listConfirmations as jest.Mock).mockResolvedValue([trade('1'), trade('2')]);
    (respondToConfirmation as jest.Mock)
      .mockRejectedValueOnce(new Error('Steam confirmations request failed.'))
      .mockResolvedValueOnce(true);

    await cycle(fakeApp());

    expect(respondToConfirmation).toHaveBeenCalledTimes(2);
    expect((respondToConfirmation as jest.Mock).mock.calls[1][0]).toMatchObject({
      confirmationId: '2',
      accept: true
    });
    expect(execute).toHaveBeenCalledWith(expect.stringMatching(/SET status = 'confirmed'/), [99]);
    expect(staleExpiryCalls().length).toBeGreaterThan(0);
  });

  it('a busy account lock does not count as an auto-confirm attempt', async () => {
    const { SessionBusyError } = jest.requireActual('../src/utils/accountLock');
    accounts = [account({ auto_confirm_trades: 1 })];
    (listConfirmations as jest.Mock).mockResolvedValue([trade('1')]);
    let calls = 0;
    (withAccountSession as jest.Mock).mockImplementation(async (_ref, fn) => {
      calls += 1;
      // even calls are auto-confirm attempts: the first 6 hit a busy lock
      if (calls % 2 === 0 && calls <= 12) throw new SessionBusyError(7);
      return fn({ ma, session: null });
    });
    for (let i = 0; i < 7; i += 1) {
      await cycle(fakeApp());
    }
    expect(respondToConfirmation).toHaveBeenCalledTimes(1);
  });

  it('does not auto-confirm rows claimed as processing', async () => {
    accounts = [account({ auto_confirm_trades: 1 })];
    cacheStatus = 'processing';
    (listConfirmations as jest.Mock).mockResolvedValue([trade('1')]);
    await cycle(fakeApp());
    expect(respondToConfirmation).not.toHaveBeenCalled();
  });

  it('auto-confirm gives up after 5 attempts', async () => {
    const app = fakeApp();
    accounts = [account({ auto_confirm_trades: 1 })];
    (listConfirmations as jest.Mock).mockResolvedValue([trade('1')]);
    (respondToConfirmation as jest.Mock).mockRejectedValue(new Error('Steam confirmations request failed.'));

    for (let i = 0; i < 8; i += 1) {
      await cycle(app);
    }

    expect(respondToConfirmation).toHaveBeenCalledTimes(5);
    const giveUps = app.log.warn.mock.calls.filter(([, msg]: unknown[]) => /giving up/i.test(String(msg)));
    expect(giveUps).toHaveLength(1);
    expect(giveUps[0][0]).toMatchObject({ accountId: 7, confirmationId: '1' });
  });

  it('cycle completes when telegram hangs', async () => {
    const original = env.TELEGRAM_BOT_TOKEN;
    (env as { TELEGRAM_BOT_TOKEN: string }).TELEGRAM_BOT_TOKEN = 'test-bot-token';
    try {
      accounts = [account({ telegram_user_id: '555' })];
      (listConfirmations as jest.Mock).mockResolvedValue([trade('1')]);
      (execute as jest.Mock).mockImplementation(async (sql: string) =>
        /INSERT IGNORE INTO confirmations_cache/.test(sql)
          ? { affectedRows: 1, insertId: 42 }
          : { affectedRows: 0, insertId: 0 }
      );
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const post = require('axios').post as jest.Mock;
      post.mockImplementation(() => new Promise(() => undefined));

      await expect(cycle(fakeApp())).resolves.toBeUndefined();
      expect(staleExpiryCalls().length).toBeGreaterThan(0);
      // The message really went to the (hanging) Telegram API.
      await new Promise((resolve) => setImmediate(resolve));
      expect(post).toHaveBeenCalledWith(
        expect.stringContaining('/sendMessage'),
        expect.objectContaining({ chat_id: '555' }),
        expect.anything()
      );
    } finally {
      (env as { TELEGRAM_BOT_TOKEN: string }).TELEGRAM_BOT_TOKEN = original;
    }
  });

  it('logs warning once per transition, not every cycle', async () => {
    const app = fakeApp();
    let first = true;
    (withAccountSession as jest.Mock).mockImplementation(async () => {
      if (first) {
        first = false;
        sessionEvents.emit('transition', { accountId: 7, userId: 3, from: 'ok', to: 'broken', reason: 'revoked' });
      }
      throw new Error('AccessDenied');
    });

    for (let i = 0; i < 3; i += 1) {
      await cycle(app);
    }

    expect(app.log.warn).toHaveBeenCalledTimes(1);
    expect(app.log.warn.mock.calls[0][0]).toMatchObject({ accountId: 7 });
  });

  it('upgrades a live client-token account once per process', async () => {
    accounts = [
      account({ id: 7, health_status: 'attention', health_reason: 'client_token', health_fail_count: 0 }),
      account({ id: 8, health_status: 'ok', health_fail_count: 0 }),
      account({ id: 9, health_status: 'broken', health_reason: 'revoked', health_fail_count: 2 })
    ];
    (reconnectWithoutPassword as jest.Mock).mockResolvedValue({ status: 'ok', canApproveQr: true });
    const app = fakeApp();

    await cycle(app);
    await cycle(app);

    expect(reconnectWithoutPassword).toHaveBeenCalledTimes(1);
    expect(reconnectWithoutPassword).toHaveBeenCalledWith(
      { accountId: 7, userId: 3, passwordHash: 'hash' },
      { source: 'poller' }
    );
    expect(app.log.info).toHaveBeenCalledWith({ accountId: 7 }, expect.stringMatching(/upgraded/i));
  });

  it('logs a failed client-token upgrade once and keeps polling', async () => {
    accounts = [account({ health_status: 'attention', health_reason: 'client_token', health_fail_count: 0 })];
    (reconnectWithoutPassword as jest.Mock).mockRejectedValue(new Error('QR approval failed'));
    const app = fakeApp();

    await cycle(app);
    await cycle(app);

    expect(reconnectWithoutPassword).toHaveBeenCalledTimes(1);
    const upgradeWarns = app.log.warn.mock.calls.filter(([, msg]: unknown[]) => /upgrade/i.test(String(msg)));
    expect(upgradeWarns).toHaveLength(1);
    expect(listConfirmations).toHaveBeenCalledTimes(2);
  });

  it('does not send session notifications itself', async () => {
    (withAccountSession as jest.Mock).mockRejectedValue(new Error('AccessDenied'));
    await cycle(fakeApp());
    const sqls = (execute as jest.Mock).mock.calls.map(([sql]) => String(sql));
    expect(sqls.some((sql) => /session_expired/.test(sql))).toBe(false);
    expect(sqls.some((sql) => /INSERT INTO notifications/i.test(sql))).toBe(false);
  });
});
