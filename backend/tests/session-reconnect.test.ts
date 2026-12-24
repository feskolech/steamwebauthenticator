jest.mock('../src/utils/redis', () => ({ getRedis: jest.fn(() => null) }));
jest.mock('../src/db/pool', () => ({ queryRows: jest.fn(), execute: jest.fn() }));
jest.mock('../src/utils/crypto', () => ({
  decryptForUser: jest.fn(() => '{}'),
  encryptForUser: jest.fn(() => 'enc-ma')
}));
jest.mock('../src/utils/mafile', () => ({ parseMaFile: jest.fn() }));
jest.mock('../src/services/sessionStore', () => ({
  loadSession: jest.fn(),
  saveSessionIfVersion: jest.fn(),
  forceSaveSession: jest.fn()
}));
jest.mock('../src/services/steamService', () => ({
  ...jest.requireActual('../src/services/steamService'),
  refreshSteamSession: jest.fn(),
  sessionNeedsRefresh: jest.fn(() => false),
  canApproveQr: jest.fn(() => true)
}));
jest.mock('../src/services/steamMobileLogin', () => ({
  loginMobile: jest.fn(),
  loginMobileWithoutPassword: jest.fn()
}));
jest.mock('../src/services/sessionHealth', () => ({
  ...jest.requireActual('../src/services/sessionHealth'),
  loadHealth: jest.fn(),
  saveHealth: jest.fn()
}));
jest.mock('../src/services/telegramService', () => ({ sendTelegramMessage: jest.fn() }));
jest.mock('../src/services/sessionNotificationService', () => ({
  ...jest.requireActual('../src/services/sessionNotificationService'),
  replaceSessionExpiredNotification: jest.fn(),
  clearSessionExpiredNotifications: jest.fn()
}));

import type { FastifyInstance } from 'fastify';
import { env } from '../src/config/env';
import { execute, queryRows } from '../src/db/pool';
import { parseMaFile } from '../src/utils/mafile';
import { forceSaveSession, loadSession } from '../src/services/sessionStore';
import { refreshSteamSession, sessionNeedsRefresh } from '../src/services/steamService';
import { loginMobile, loginMobileWithoutPassword } from '../src/services/steamMobileLogin';
import { loadHealth, saveHealth, type HealthRow } from '../src/services/sessionHealth';
import { sendTelegramMessage } from '../src/services/telegramService';
import {
  clearSessionExpiredNotifications,
  replaceSessionExpiredNotification
} from '../src/services/sessionNotificationService';
import {
  reconnectWithoutPassword,
  reconnectWithPassword,
  sessionEvents,
  withAccountSession
} from '../src/services/steamSessionManager';
import { drainHealthAlerts, registerHealthAlerts } from '../src/services/sessionAlerts';

const ref = { accountId: 7, userId: 3, passwordHash: 'hash' };
const ma = { account_name: 'main', shared_secret: 'shared', identity_secret: 'id', steamid: '76561198000000001' };
const mobileSession = {
  steamid: '76561198000000001',
  steamLoginSecure: '76561198000000001||mobile-access',
  sessionid: 'sid',
  oauthToken: 'mobile-access',
  refreshToken: 'mobile-refresh',
  renewCheckedAt: 1
};

let health: HealthRow | null;

function healthRow(overrides: Partial<HealthRow>): HealthRow {
  return {
    status: 'ok',
    reason: null,
    failCount: 0,
    firstFailAt: null,
    nextPollAt: null,
    lastOkAt: null,
    lastErrorAt: null,
    notifiedStatus: null,
    ...overrides
  };
}

const fakeApp = { addHook: jest.fn() } as unknown as FastifyInstance;

let telegramSettingsRows: unknown[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  sessionEvents.removeAllListeners();
  health = null;
  (loadHealth as jest.Mock).mockImplementation(async () => health);
  (saveHealth as jest.Mock).mockImplementation(async (_id, row) => {
    health = row;
  });
  (parseMaFile as jest.Mock).mockReturnValue(ma);
  (loadSession as jest.Mock).mockResolvedValue({ session: { oauthToken: 'web-access' }, version: 1 });
  (execute as jest.Mock).mockResolvedValue({ affectedRows: 1 });
  (queryRows as jest.Mock).mockImplementation(async (sql: string) => {
    if (/telegram_notification_settings|telegram_account_mutes/.test(sql)) return telegramSettingsRows;
    if (sql.includes('telegram_user_id')) {
      return [{ alias: 'Main', telegram_user_id: '555', language: 'ru' }];
    }
    return [{ encrypted_ma: 'enc' }];
  });
  (sessionNeedsRefresh as jest.Mock).mockReturnValue(false);
  registerHealthAlerts(fakeApp);
});

describe('reconnect', () => {
  it('reconnect resets health and notifies recovery', async () => {
    health = healthRow({ status: 'broken', reason: 'revoked', failCount: 3, notifiedStatus: 'broken' });
    (loginMobile as jest.Mock).mockResolvedValue(mobileSession);

    const result = await reconnectWithPassword(ref, 'steam-pw');
    await drainHealthAlerts();

    expect(loginMobile).toHaveBeenCalledWith({ accountName: 'main', password: 'steam-pw', sharedSecret: 'shared' });
    expect(forceSaveSession).toHaveBeenCalledWith(ref, mobileSession);
    expect(result.status).toBe('ok');
    expect(health).toMatchObject({ status: 'ok', failCount: 0, notifiedStatus: 'ok' });
    expect(sendTelegramMessage).toHaveBeenCalledTimes(1);
    expect((sendTelegramMessage as jest.Mock).mock.calls[0][0]).toBe('555');
    expect((sendTelegramMessage as jest.Mock).mock.calls[0][1]).toContain('снова в строю');
    expect(clearSessionExpiredNotifications).toHaveBeenCalledWith(3, 7);
  });

  it('reconnect failure keeps health untouched and rethrows', async () => {
    health = healthRow({ status: 'broken', reason: 'revoked', failCount: 3, notifiedStatus: 'broken' });
    (loginMobile as jest.Mock).mockRejectedValue(Object.assign(new Error('bad'), { code: 'STEAM_INVALID_PASSWORD' }));

    await expect(reconnectWithPassword(ref, 'wrong')).rejects.toMatchObject({ code: 'STEAM_INVALID_PASSWORD' });
    await drainHealthAlerts();

    expect(forceSaveSession).not.toHaveBeenCalled();
    expect(health).toMatchObject({ status: 'broken', failCount: 3 });
    expect(sendTelegramMessage).not.toHaveBeenCalled();
  });

  it('reconnectWithoutPassword approves a MobileApp session using the current session', async () => {
    health = healthRow({ status: 'attention', reason: 'client_token' });
    (loginMobileWithoutPassword as jest.Mock).mockResolvedValue(mobileSession);

    const result = await reconnectWithoutPassword(ref);
    await drainHealthAlerts();

    expect(loginMobileWithoutPassword).toHaveBeenCalledWith({ ma, session: { oauthToken: 'web-access' } });
    expect(forceSaveSession).toHaveBeenCalledWith(ref, mobileSession);
    expect(result.status).toBe('ok');
    expect(sendTelegramMessage).not.toHaveBeenCalled();
  });

  it('reconnectWithoutPassword refreshes a stale session first', async () => {
    (sessionNeedsRefresh as jest.Mock).mockReturnValue(true);
    (refreshSteamSession as jest.Mock).mockResolvedValue({ oauthToken: 'fresh-web' });
    (loginMobileWithoutPassword as jest.Mock).mockResolvedValue(mobileSession);

    await reconnectWithoutPassword(ref);

    expect(loginMobileWithoutPassword).toHaveBeenCalledWith({ ma, session: { oauthToken: 'fresh-web' } });
  });
});

describe('health alerts', () => {
  it('broken alert is sent once per transition', async () => {
    health = healthRow({ status: 'ok' });
    (sessionNeedsRefresh as jest.Mock).mockReturnValue(true);
    (refreshSteamSession as jest.Mock).mockRejectedValue(new Error('AccessDenied'));

    await expect(withAccountSession(ref, async () => 'x')).rejects.toThrow('AccessDenied');
    await expect(withAccountSession(ref, async () => 'x')).rejects.toThrow('AccessDenied');
    // A duplicate transition event (e.g. two processes) must not notify twice either.
    sessionEvents.emit('transition', { accountId: 7, userId: 3, from: 'ok', to: 'broken', reason: 'revoked' });
    await drainHealthAlerts();

    expect(sendTelegramMessage).toHaveBeenCalledTimes(1);
    expect((sendTelegramMessage as jest.Mock).mock.calls[0][1]).toContain(`${env.APP_URL}/accounts/7`);
    expect(replaceSessionExpiredNotification).toHaveBeenCalledTimes(1);
    expect(replaceSessionExpiredNotification).toHaveBeenCalledWith(
      3,
      expect.objectContaining({ accountId: 7, accountAlias: 'Main' })
    );
    const logInserts = (execute as jest.Mock).mock.calls.filter(([sql]) => String(sql).includes('session_expired'));
    expect(logInserts).toHaveLength(1);
    expect(health).toMatchObject({ status: 'broken', notifiedStatus: 'broken' });
  });

  it('first health write that is not broken sends nothing', async () => {
    sessionEvents.emit('transition', { accountId: 7, userId: 3, from: null, to: 'attention', reason: 'client_token' });
    sessionEvents.emit('transition', { accountId: 7, userId: 3, from: null, to: 'ok', reason: null });
    await drainHealthAlerts();
    expect(sendTelegramMessage).not.toHaveBeenCalled();
    expect(replaceSessionExpiredNotification).not.toHaveBeenCalled();
  });

  it('stays silent in Telegram when session alerts are switched off, but still tells the site', async () => {
    telegramSettingsRows = [{ trades: 1, logins: 1, market: 1, session_alerts: 0, quiet_preset: 'off' }];
    health = healthRow({ status: 'broken', reason: 'revoked' });
    sessionEvents.emit('transition', { accountId: 7, userId: 3, from: 'ok', to: 'broken', reason: 'revoked' });
    await drainHealthAlerts();
    telegramSettingsRows = [];
    expect(sendTelegramMessage).not.toHaveBeenCalled();
    expect(replaceSessionExpiredNotification).toHaveBeenCalledTimes(1);
  });

  it('a re-break after recovery notifies again', async () => {
    health = healthRow({ status: 'broken', reason: 'revoked', failCount: 1, notifiedStatus: 'broken' });
    (loginMobile as jest.Mock).mockResolvedValue(mobileSession);
    await reconnectWithPassword(ref, 'pw');
    await drainHealthAlerts();

    (sessionNeedsRefresh as jest.Mock).mockReturnValue(true);
    (refreshSteamSession as jest.Mock).mockRejectedValue(new Error('AccessDenied'));
    await expect(withAccountSession(ref, async () => 'x')).rejects.toThrow('AccessDenied');
    await drainHealthAlerts();

    const texts = (sendTelegramMessage as jest.Mock).mock.calls.map((c) => c[1]);
    expect(texts).toHaveLength(2);
    expect(texts[1]).toContain('Steam отозвал сессию');
  });

  it('broken -> attention -> broken produces two broken alerts', async () => {
    health = healthRow({ status: 'broken', reason: 'revoked', failCount: 1 });
    sessionEvents.emit('transition', { accountId: 7, userId: 3, from: 'ok', to: 'broken', reason: 'revoked' });
    await drainHealthAlerts();
    expect(health).toMatchObject({ notifiedStatus: 'broken' });

    health = { ...(health as HealthRow), status: 'attention', reason: 'client_token', failCount: 0 };
    sessionEvents.emit('transition', { accountId: 7, userId: 3, from: 'broken', to: 'attention', reason: 'client_token' });
    await drainHealthAlerts();
    expect(health).toMatchObject({ notifiedStatus: 'attention' });

    health = { ...(health as HealthRow), status: 'broken', reason: 'revoked', failCount: 1 };
    sessionEvents.emit('transition', { accountId: 7, userId: 3, from: 'attention', to: 'broken', reason: 'revoked' });
    await drainHealthAlerts();

    const texts = (sendTelegramMessage as jest.Mock).mock.calls.map((c) => c[1]);
    expect(texts).toHaveLength(2);
    expect(texts.every((t: string) => t.includes('Steam отозвал сессию'))).toBe(true);
  });
});
