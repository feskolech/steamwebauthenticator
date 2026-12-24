jest.mock('../src/utils/redis', () => ({ getRedis: jest.fn() }));
jest.mock('../src/db/pool', () => ({ queryRows: jest.fn(), execute: jest.fn() }));
jest.mock('../src/utils/crypto', () => ({ decryptForUser: jest.fn(() => '{}') }));
jest.mock('../src/utils/mafile', () => ({ parseMaFile: jest.fn(() => ({ account_name: 'acc' })) }));
jest.mock('../src/services/sessionStore', () => ({
  loadSession: jest.fn(),
  saveSessionIfVersion: jest.fn(),
  forceSaveSession: jest.fn()
}));
jest.mock('../src/services/steamService', () => ({
  ...jest.requireActual('../src/services/steamService'),
  refreshSteamSession: jest.fn(),
  sessionNeedsRefresh: jest.fn(),
  canApproveQr: jest.fn(() => true)
}));
jest.mock('../src/services/sessionHealth', () => ({
  ...jest.requireActual('../src/services/sessionHealth'),
  loadHealth: jest.fn(),
  saveHealth: jest.fn()
}));

import { queryRows } from '../src/db/pool';
import { getRedis } from '../src/utils/redis';
import { decryptForUser } from '../src/utils/crypto';
import { parseMaFile } from '../src/utils/mafile';
import { loadSession, saveSessionIfVersion } from '../src/services/sessionStore';
import { refreshSteamSession, sessionNeedsRefresh } from '../src/services/steamService';
import { loadHealth, saveHealth, type HealthRow } from '../src/services/sessionHealth';
import { sessionEvents, withAccountSession } from '../src/services/steamSessionManager';

const ref = { accountId: 7, userId: 3, passwordHash: 'hash' };

function fakeRedis() {
  const store = new Map<string, string>();
  return {
    set: jest.fn(async (key: string, value: string) => {
      if (store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    }),
    eval: jest.fn(async (_s: string, _n: number, key: string, token: string) => {
      if (store.get(key) === token) {
        store.delete(key);
        return 1;
      }
      return 0;
    })
  };
}

/** In-memory session table with optimistic versioning. */
function useStore(initial: Record<string, unknown> | null) {
  const db = { session: initial as unknown, version: initial ? 1 : 0 };
  (loadSession as jest.Mock).mockImplementation(async () => ({ session: db.session, version: db.version }));
  (saveSessionIfVersion as jest.Mock).mockImplementation(async (_r, session, version) => {
    if (version !== db.version) return false;
    db.session = session;
    db.version += 1;
    return true;
  });
  return db;
}

let health: HealthRow | null;

beforeEach(() => {
  jest.resetAllMocks();
  (getRedis as jest.Mock).mockReturnValue(fakeRedis());
  (queryRows as jest.Mock).mockResolvedValue([{ encrypted_ma: 'enc' }]);
  (decryptForUser as jest.Mock).mockReturnValue('{}');
  (parseMaFile as jest.Mock).mockReturnValue({ account_name: 'acc' });
  health = null;
  (loadHealth as jest.Mock).mockImplementation(async () => health);
  (saveHealth as jest.Mock).mockImplementation(async (_id, row) => { health = row; });
  (sessionNeedsRefresh as jest.Mock).mockImplementation((_ma, s) => !s || s.stale === true);
  jest.requireMock('../src/services/steamService').canApproveQr.mockReturnValue(true);
  sessionEvents.removeAllListeners();
});

describe('withAccountSession', () => {
  it('refreshed session is saved before fn runs', async () => {
    useStore({ token: 'old', stale: true });
    (refreshSteamSession as jest.Mock).mockResolvedValue({ token: 'new' });
    const fn = jest.fn(async () => {
      expect(saveSessionIfVersion).toHaveBeenCalledWith(ref, { token: 'new' }, 1);
      throw new Error('fn failed');
    });
    await expect(withAccountSession(ref, fn)).rejects.toThrow('fn failed');
    expect(fn).toHaveBeenCalledWith(expect.objectContaining({ session: { token: 'new' } }));
  });

  it('concurrent callers share one refresh', async () => {
    const db = useStore({ token: 'old', stale: true });
    (refreshSteamSession as jest.Mock).mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 20));
      return { token: 'new' };
    });
    const seen: unknown[] = [];
    const fn = async (ctx: { session: unknown }) => { seen.push(ctx.session); return 'ok'; };
    await expect(Promise.all([withAccountSession(ref, fn), withAccountSession(ref, fn)])).resolves.toEqual(['ok', 'ok']);
    expect(refreshSteamSession).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([{ token: 'new' }, { token: 'new' }]);
    expect(db.version).toBe(2);
  });

  it('retries fn once after session-expired error', async () => {
    useStore({ token: 'old' });
    (refreshSteamSession as jest.Mock).mockResolvedValue({ token: 'new' });
    const fn = jest
      .fn()
      .mockRejectedValueOnce(new Error('Steam session expired'))
      .mockResolvedValueOnce('done');
    await expect(withAccountSession(ref, fn)).resolves.toBe('done');
    expect(refreshSteamSession).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledTimes(2);
    expect(fn.mock.calls[1][0].session).toEqual({ token: 'new' });
  });

  it('does not retry a non-session error', async () => {
    useStore({ token: 'old' });
    const fn = jest.fn().mockRejectedValue(new Error('network down'));
    await expect(withAccountSession(ref, fn)).rejects.toThrow('network down');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(refreshSteamSession).not.toHaveBeenCalled();
  });

  it('version conflict reloads stored session', async () => {
    const db = useStore({ token: 'old', stale: true });
    (refreshSteamSession as jest.Mock).mockImplementation(async () => {
      // Another writer (e.g. reconnect via forceSaveSession) lands while we refresh.
      db.session = { token: 'other' };
      db.version = 5;
      return { token: 'mine' };
    });
    const fn = jest.fn(async () => 'ok');
    await withAccountSession(ref, fn);
    expect(loadSession).toHaveBeenCalledTimes(2);
    expect(fn).toHaveBeenCalledWith(expect.objectContaining({ session: { token: 'other' } }));
  });

  it('revoked refresh emits broken transition', async () => {
    useStore({ token: 'old', stale: true });
    health = {
      status: 'ok', reason: null, failCount: 0, firstFailAt: null, nextPollAt: null,
      lastOkAt: null, lastErrorAt: null, notifiedStatus: null
    };
    (refreshSteamSession as jest.Mock).mockRejectedValue(new Error('AccessDenied'));
    const events: unknown[] = [];
    sessionEvents.on('transition', (e) => events.push(e));
    const fn = jest.fn();
    await expect(withAccountSession(ref, fn)).rejects.toThrow('AccessDenied');
    expect(fn).not.toHaveBeenCalled();
    expect(events).toEqual([{ accountId: 7, userId: 3, from: 'ok', to: 'broken', reason: 'revoked' }]);
    expect(health?.status).toBe('broken');
  });

  it('successful fn after a failure streak records success', async () => {
    useStore({ token: 'ok' });
    health = {
      status: 'broken', reason: 'revoked', failCount: 2, firstFailAt: new Date(), nextPollAt: null,
      lastOkAt: null, lastErrorAt: new Date(), notifiedStatus: null
    };
    const events: unknown[] = [];
    sessionEvents.on('transition', (e) => events.push(e));
    await withAccountSession(ref, async () => 'ok');
    expect(health?.status).toBe('ok');
    expect(health?.failCount).toBe(0);
    expect(events).toEqual([{ accountId: 7, userId: 3, from: 'broken', to: 'ok', reason: null }]);
  });

  it('does not emit when status is unchanged', async () => {
    useStore({ token: 'old', stale: true });
    health = {
      status: 'ok', reason: null, failCount: 0, firstFailAt: null, nextPollAt: null,
      lastOkAt: null, lastErrorAt: null, notifiedStatus: null
    };
    (refreshSteamSession as jest.Mock).mockResolvedValue({ token: 'new' });
    const events: unknown[] = [];
    sessionEvents.on('transition', (e) => events.push(e));
    await withAccountSession(ref, async () => 'ok');
    expect(events).toEqual([]);
    expect(saveHealth).toHaveBeenCalledTimes(1);
  });

  it('fn failure records a transient failure, never broken', async () => {
    useStore({ token: 'ok' });
    await expect(withAccountSession(ref, async () => { throw new Error('AccessDenied'); })).rejects.toThrow('AccessDenied');
    expect(health?.status).toBe('ok');
    expect(health?.failCount).toBe(1);
    expect(health?.lastErrorAt).toBeInstanceOf(Date);
  });

  it('needauth after a successful refresh backs off as transient', async () => {
    useStore({ token: 'old' });
    (refreshSteamSession as jest.Mock).mockResolvedValue({ token: 'new' });
    const fn = jest.fn().mockRejectedValue(new Error('Steam session expired'));
    await expect(withAccountSession(ref, fn)).rejects.toThrow('Steam session expired');
    expect(fn).toHaveBeenCalledTimes(2);
    expect(health?.status).toBe('ok');
    expect(health?.failCount).toBe(1);
  });

  it('repeated needauth after successful refreshes builds up back-off and reaches attention', async () => {
    useStore({ token: 'old' });
    (refreshSteamSession as jest.Mock).mockResolvedValue({ token: 'new' });
    health = {
      status: 'ok', reason: null, failCount: 2, firstFailAt: new Date(Date.now() - 20 * 60_000), nextPollAt: null,
      lastOkAt: null, lastErrorAt: new Date(), notifiedStatus: null
    };
    const fn = jest.fn().mockRejectedValue(new Error('Steam session expired'));
    await expect(withAccountSession(ref, fn)).rejects.toThrow('Steam session expired');
    expect(health?.failCount).toBe(3);
    expect(health?.status).toBe('attention');
    expect(health?.reason).toBe('steam_unavailable');
  });

  it('an unrelated failure after a successful refresh still clears a broken status', async () => {
    useStore({ token: 'old', stale: true });
    (refreshSteamSession as jest.Mock).mockResolvedValue({ token: 'new' });
    health = {
      status: 'broken', reason: 'revoked', failCount: 4, firstFailAt: new Date(), nextPollAt: null,
      lastOkAt: null, lastErrorAt: new Date(), notifiedStatus: null
    };
    await expect(withAccountSession(ref, async () => { throw new Error('network down'); })).rejects.toThrow('network down');
    expect(health?.status).toBe('ok');
    expect(health?.failCount).toBe(1);
  });

  it('busy and client-side errors from fn do not touch health', async () => {
    const { SessionBusyError } = jest.requireActual('../src/utils/accountLock');
    const { ApiError } = jest.requireActual('../src/utils/apiErrors');
    useStore({ token: 'ok' });
    health = {
      status: 'broken', reason: 'revoked', failCount: 2, firstFailAt: new Date(), nextPollAt: null,
      lastOkAt: null, lastErrorAt: new Date(), notifiedStatus: null
    };
    const clientErrors = [
      new SessionBusyError(7),
      new ApiError('QR_EXPIRED'),
      new ApiError('CONFIRMATION_GONE'),
      Object.assign(new Error('Steam rejected the generated Steam Guard code.'), { code: 'STEAM_GUARD_INVALID' }),
      Object.assign(new Error('Steam rejected the password.'), { code: 'STEAM_INVALID_PASSWORD' }),
      new Error('The QR code is not a valid Steam login challenge.')
    ];
    for (const err of clientErrors) {
      await expect(withAccountSession(ref, async () => { throw err; })).rejects.toBe(err);
    }
    expect(saveHealth).not.toHaveBeenCalled();
  });
});
