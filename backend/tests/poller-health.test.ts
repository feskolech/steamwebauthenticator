/**
 * Poller + real steamSessionManager: Steam failures inside the session callback must reach session health
 * (back-off, sustained-outage attention) without ever alerting the owner.
 */
jest.mock('../src/db/pool', () => ({ queryRows: jest.fn(), execute: jest.fn() }));
jest.mock('../src/utils/redis', () => ({ getRedis: jest.fn(() => null) }));
jest.mock('../src/utils/crypto', () => ({ decryptForUser: jest.fn(() => '{}'), encryptForUser: jest.fn() }));
jest.mock('../src/utils/mafile', () => ({
  parseMaFile: jest.fn(() => ({ account_name: 'acc', shared_secret: 'c2VjcmV0' }))
}));
jest.mock('../src/services/webhookService', () => ({ createUserNotification: jest.fn() }));
jest.mock('../src/services/wsHub', () => ({ wsHub: { sendToUser: jest.fn() } }));
jest.mock('../src/services/telegramService', () => ({ sendTelegramMessage: jest.fn() }));
jest.mock('../src/services/sessionNotificationService', () => ({
  buildSessionExpiredMessage: jest.fn(() => 'expired'),
  clearSessionExpiredNotifications: jest.fn(),
  replaceSessionExpiredNotification: jest.fn()
}));
jest.mock('../src/services/sessionStore', () => ({
  loadSession: jest.fn(async () => ({ session: { token: 'live' }, version: 1 })),
  saveSessionIfVersion: jest.fn(),
  forceSaveSession: jest.fn()
}));
jest.mock('../src/services/steamService', () => ({
  ...jest.requireActual('../src/services/steamService'),
  listConfirmations: jest.fn(),
  refreshSteamSession: jest.fn(),
  sessionNeedsRefresh: jest.fn(() => false),
  canApproveQr: jest.fn(() => true),
  tokenExp: jest.fn(() => null)
}));
jest.mock('../src/services/sessionHealth', () => ({
  ...jest.requireActual('../src/services/sessionHealth'),
  loadHealth: jest.fn(),
  saveHealth: jest.fn()
}));

import type { FastifyInstance } from 'fastify';
import { queryRows } from '../src/db/pool';
import { listConfirmations } from '../src/services/steamService';
import { loadHealth, saveHealth, type HealthRow } from '../src/services/sessionHealth';
import { sendTelegramMessage } from '../src/services/telegramService';
import { drainHealthAlerts, registerHealthAlerts } from '../src/services/sessionAlerts';
import { sessionEvents } from '../src/services/steamSessionManager';
import { resetPollerState, runCycle } from '../src/jobs/confirmationPoller';

const T0 = new Date('2026-12-20T12:00:00Z').getTime();

let health: HealthRow | null = null;

function steam503(): Error {
  return Object.assign(new Error('Request failed with status code 503'), {
    isAxiosError: true,
    response: { status: 503 }
  });
}

function fakeApp() {
  return {
    log: { warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
    addHook: jest.fn()
  };
}

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  resetPollerState();
  sessionEvents.removeAllListeners();
  health = null;
  (loadHealth as jest.Mock).mockImplementation(async () => health);
  (saveHealth as jest.Mock).mockImplementation(async (_id: number, row: HealthRow) => {
    health = row;
  });
  (queryRows as jest.Mock).mockImplementation(async (sql: string) => {
    if (/FROM user_accounts a/.test(sql) && /LEFT JOIN account_session_health/.test(sql)) {
      return [
        {
          id: 7,
          user_id: 3,
          alias: 'main',
          auto_confirm_trades: 0,
          auto_confirm_trade_mode: 'all',
          auto_confirm_logins: 0,
          auto_confirm_delay_sec: 0,
          password_hash: 'hash',
          telegram_user_id: '555',
          telegram_notify_login_codes: 0,
          language: 'en',
          health_status: health?.status ?? null,
          health_reason: health?.reason ?? null,
          health_fail_count: health?.failCount ?? null,
          next_poll_at: health?.nextPollAt ?? null
        }
      ];
    }
    if (/SELECT encrypted_ma FROM user_accounts/.test(sql)) return [{ encrypted_ma: 'enc' }];
    if (/FROM user_accounts a/.test(sql)) return [{ alias: 'main', telegram_user_id: '555', language: 'en' }];
    return [];
  });
  (listConfirmations as jest.Mock).mockRejectedValue(steam503());
});

afterEach(() => {
  jest.useRealTimers();
});

async function cycleAt(ms: number): Promise<void> {
  jest.setSystemTime(new Date(ms));
  await runCycle(fakeApp() as unknown as FastifyInstance, new Date(ms));
  await drainHealthAlerts();
}

describe('poller health on Steam failures inside the session callback', () => {
  it('backs off 40 s, 80 s, ... and flags steam_unavailable only after >=3 failures over >=15 min, silently', async () => {
    registerHealthAlerts(fakeApp() as unknown as FastifyInstance);

    const delays: number[] = [];
    const statuses: string[] = [];
    let t = T0;
    for (let i = 0; i < 6; i += 1) {
      await cycleAt(t);
      expect(health).not.toBeNull();
      const next = (health as HealthRow).nextPollAt as Date;
      delays.push((next.getTime() - t) / 1000);
      statuses.push(`${(health as HealthRow).status}/${(health as HealthRow).reason ?? '-'}`);
      // A cycle before next_poll_at does not touch Steam.
      const callsBefore = (listConfirmations as jest.Mock).mock.calls.length;
      await cycleAt(next.getTime() - 1000);
      expect((listConfirmations as jest.Mock).mock.calls.length).toBe(callsBefore);
      t = next.getTime();
    }

    expect(delays).toEqual([40, 80, 160, 320, 640, 1280]);
    // failures at t = 0, 40, 120, 280, 600 s are under 15 min; the 6th (t = 1240 s) crosses it.
    expect(statuses).toEqual(['ok/-', 'ok/-', 'ok/-', 'ok/-', 'ok/-', 'attention/steam_unavailable']);
    expect((health as HealthRow).failCount).toBe(6);
    expect(sendTelegramMessage).not.toHaveBeenCalled();
  });
});
