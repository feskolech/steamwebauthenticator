const created: Array<{ platform: number; inst: any }> = [];
let renewMode: 'true' | 'false' | 'throw' = 'true';
/** Method names whose promise never settles (simulates a hung Steam request). */
const hanging = new Set<string>();
const never = () => new Promise<never>(() => undefined);

const DEFAULT_COOKIES = ['steamLoginSecure=76561198000000000%7C%7Ccookie.token.x; Path=/', 'sessionid=abc123; Path=/'];
let cookies = DEFAULT_COOKIES;

jest.mock('steam-session', () => {
  class LoginSession {
    refreshToken?: string;
    accessToken?: string;
    steamID = { getSteamID64: () => '76561198000000000' };
    renewRefreshToken = jest.fn(async () => {
      if (hanging.has('renewRefreshToken')) return never();
      if (renewMode === 'throw') {
        throw new Error('renew boom');
      }
      if (renewMode === 'true') {
        this.refreshToken = 'NEW.REFRESH.TOKEN';
      }
      return renewMode === 'true';
    });
    refreshAccessToken = jest.fn(async () => {
      if (hanging.has('refreshAccessToken')) return never();
      this.accessToken = 'MOBILE.ACCESS.TOKEN';
    });
    getWebCookies = jest.fn(async () => {
      if (hanging.has('getWebCookies')) return never();
      return cookies;
    });
    constructor(public platform: number) {
      created.push({ platform, inst: this });
    }
  }
  return { LoginSession, LoginApprover: class {} };
});

import { classifySteamError } from '../src/services/sessionHealth';
import {
  canApproveQr,
  platformForToken,
  refreshSteamSession,
  sessionNeedsRefresh
} from '../src/services/steamService';
import type { MaFile, SteamSessionState } from '../src/utils/mafile';

const NOW = 1_800_000_000;
const DAY = 86400;

function jwt(payload: { aud: string[]; exp: number }): string {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${enc({ alg: 'none' })}.${enc(payload)}.sig`;
}

const MOBILE_AUD = ['web', 'renew', 'derive', 'mobile'];
const CLIENT_AUD = ['client', 'web', 'renew', 'derive'];
const ma = { shared_secret: 's', identity_secret: 'i', steamid: '76561198000000000' } as unknown as MaFile;

beforeEach(() => {
  created.length = 0;
  cookies = DEFAULT_COOKIES;
  renewMode = 'true';
  hanging.clear();
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('platformForToken', () => {
  it('maps audiences to platforms', () => {
    expect(platformForToken(jwt({ aud: MOBILE_AUD, exp: NOW }))).toBe('MobileApp');
    expect(platformForToken(jwt({ aud: CLIENT_AUD, exp: NOW }))).toBe('WebBrowser');
    expect(platformForToken(jwt({ aud: ['web'], exp: NOW }))).toBe('WebBrowser');
    expect(platformForToken(undefined)).toBe('WebBrowser');
  });
});

describe('refreshSteamSession', () => {
  it('desktop token refreshes through the website and is never renewed directly', async () => {
    const refreshToken = jwt({ aud: CLIENT_AUD, exp: NOW + 10 * DAY });
    const result = await refreshSteamSession(ma, { refreshToken }, { now: NOW });
    expect(created[0].platform).toBe(2);
    expect(created[0].inst.refreshAccessToken).not.toHaveBeenCalled();
    expect(created[0].inst.renewRefreshToken).not.toHaveBeenCalled();
    expect(result.refreshToken).toBe(refreshToken);
  });

  it('takes the steamcommunity.com cookies out of the whole set', async () => {
    cookies = [
      'steamLoginSecure=1%7C%7Cstore; Path=/; Domain=store.steampowered.com',
      'steamLoginSecure=1%7C%7Ccommunity; Path=/; Domain=steamcommunity.com',
      'sessionid=s1; Domain=store.steampowered.com',
      'sessionid=c1; Domain=steamcommunity.com'
    ];
    const result = await refreshSteamSession(ma, { refreshToken: jwt({ aud: CLIENT_AUD, exp: NOW + 200 * DAY }) }, { now: NOW });
    expect(result).toMatchObject({ steamLoginSecure: '1||community', sessionid: 'c1' });
  });

  it('renews when expiring within 30 days and not checked today', async () => {
    const refreshToken = jwt({ aud: MOBILE_AUD, exp: NOW + 10 * DAY });
    const result = await refreshSteamSession(ma, { refreshToken, renewCheckedAt: NOW - 2 * DAY }, { now: NOW });
    expect(created[0].inst.renewRefreshToken).toHaveBeenCalledTimes(1);
    expect(result.refreshToken).toBe('NEW.REFRESH.TOKEN');
    expect(result.renewCheckedAt).toBe(NOW);
  });

  it('does not renew twice within 24h', async () => {
    const refreshToken = jwt({ aud: MOBILE_AUD, exp: NOW + 10 * DAY });
    await refreshSteamSession(ma, { refreshToken, renewCheckedAt: NOW - 3600 }, { now: NOW });
    expect(created[0].inst.renewRefreshToken).not.toHaveBeenCalled();
  });

  it('does not renew far from expiry', async () => {
    const refreshToken = jwt({ aud: MOBILE_AUD, exp: NOW + 200 * DAY });
    await refreshSteamSession(ma, { refreshToken }, { now: NOW });
    expect(created[0].inst.renewRefreshToken).not.toHaveBeenCalled();
  });

  it('records renewFailedAt when renewal throws but still refreshes', async () => {
    renewMode = 'throw';
    const refreshToken = jwt({ aud: MOBILE_AUD, exp: NOW + 10 * DAY });
    const result = await refreshSteamSession(ma, { refreshToken }, { now: NOW });
    expect(result.renewFailedAt).toBe(NOW);
    expect(result.renewCheckedAt).toBe(NOW);
    expect(result.steamLoginSecure).toBeTruthy();
    expect(result.refreshToken).toBe(refreshToken);
  });

  it('clears renewFailedAt when renewal succeeds', async () => {
    const refreshToken = jwt({ aud: MOBILE_AUD, exp: NOW + 10 * DAY });
    const result = await refreshSteamSession(ma, { refreshToken, renewFailedAt: NOW - 5 * DAY }, { now: NOW });
    expect(result.renewFailedAt).toBeUndefined();
  });

  it('leaves renewFailedAt unchanged when renew returns false', async () => {
    renewMode = 'false';
    const refreshToken = jwt({ aud: MOBILE_AUD, exp: NOW + 10 * DAY });
    const result = await refreshSteamSession(ma, { refreshToken, renewFailedAt: NOW - 5 * DAY }, { now: NOW });
    expect(result.renewFailedAt).toBe(NOW - 5 * DAY);
  });

  it('mobile refresh yields mobile oauthToken', async () => {
    const refreshToken = jwt({ aud: MOBILE_AUD, exp: NOW + 200 * DAY });
    const result = await refreshSteamSession(ma, { refreshToken }, { now: NOW });
    expect(created[0].platform).toBe(3);
    expect(created[0].inst.refreshAccessToken).toHaveBeenCalled();
    expect(result.oauthToken).toBe('MOBILE.ACCESS.TOKEN');
  });
});

describe('refreshSteamSession timeouts', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  async function expectTimesOut(promise: Promise<unknown>): Promise<void> {
    const settled = promise.then(
      () => { throw new Error('expected a timeout'); },
      (error: unknown) => error
    );
    await jest.advanceTimersByTimeAsync(19_999);
    let done = false;
    void settled.then(() => { done = true; });
    await Promise.resolve();
    expect(done).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    const error = await settled;
    expect((error as Error).message).toBe('Steam request timed out');
    expect(classifySteamError(error)).toBe('transient');
  }

  it.each(['refreshAccessToken', 'getWebCookies'])('a hung %s rejects after 20 s as transient', async (method) => {
    jest.useFakeTimers();
    hanging.add(method);
    const refreshToken = jwt({ aud: MOBILE_AUD, exp: NOW + 200 * DAY });
    await expectTimesOut(refreshSteamSession(ma, { refreshToken }, { now: NOW }));
  });

  it('a hung renewRefreshToken times out and the refresh still completes', async () => {
    jest.useFakeTimers();
    hanging.add('renewRefreshToken');
    const refreshToken = jwt({ aud: MOBILE_AUD, exp: NOW + 10 * DAY });
    const pending = refreshSteamSession(ma, { refreshToken }, { now: NOW });
    await jest.advanceTimersByTimeAsync(20_000);
    const result = await pending;
    expect(result.renewFailedAt).toBe(NOW);
    expect(result.steamLoginSecure).toBeTruthy();
  });
});

describe('sessionNeedsRefresh', () => {
  const refreshToken = jwt({ aud: MOBILE_AUD, exp: NOW + 200 * DAY });
  const base = (accessExp: number, aud: string[] = ['web', 'mobile']): SteamSessionState => ({
    refreshToken,
    steamLoginSecure: '76561198000000000||cookie',
    sessionid: 'abc',
    oauthToken: jwt({ aud, exp: accessExp })
  });

  it('true when access token expires in 200s', () => {
    expect(sessionNeedsRefresh(ma, base(NOW + 200), NOW)).toBe(true);
  });
  it('false when access token expires in 900s', () => {
    expect(sessionNeedsRefresh(ma, base(NOW + 900), NOW)).toBe(false);
  });
  it('true for a mobile refresh token whose stored access token lacks the mobile audience', () => {
    expect(sessionNeedsRefresh(ma, base(NOW + 900, ['web:community']), NOW)).toBe(true);
  });
  it('true for a mobile refresh token with no stored oauthToken (cookie-only access token)', () => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { oauthToken: _omit, ...noOauth } = base(NOW + 900);
    expect(sessionNeedsRefresh(ma, noOauth, NOW)).toBe(true);
  });
  it('false for a client refresh token with a non-mobile access token', () => {
    const session = { ...base(NOW + 900, ['web:community']), refreshToken: jwt({ aud: CLIENT_AUD, exp: NOW + 200 * DAY }) };
    expect(sessionNeedsRefresh(ma, session, NOW)).toBe(false);
  });
});

describe('canApproveQr', () => {
  it('false for a client token, true for a valid mobile token', () => {
    expect(canApproveQr(ma, { refreshToken: jwt({ aud: CLIENT_AUD, exp: NOW + DAY }) }, NOW)).toBe(false);
    expect(canApproveQr(ma, { refreshToken: jwt({ aud: MOBILE_AUD, exp: NOW + DAY }) }, NOW)).toBe(true);
  });

  it('false for an expired mobile token or one without exp', () => {
    expect(canApproveQr(ma, { refreshToken: jwt({ aud: MOBILE_AUD, exp: NOW - 1 }) }, NOW)).toBe(false);
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const noExp = `${enc({ alg: 'none' })}.${enc({ aud: MOBILE_AUD })}.sig`;
    expect(canApproveQr(ma, { refreshToken: noExp }, NOW)).toBe(false);
  });
});
