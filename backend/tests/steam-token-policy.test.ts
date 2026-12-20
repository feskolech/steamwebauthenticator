const created: Array<{ platform: number; inst: any }> = [];
let renewResult = true;

jest.mock('steam-session', () => {
  class LoginSession {
    refreshToken?: string;
    accessToken?: string;
    steamID = { getSteamID64: () => '76561198000000000' };
    renewRefreshToken = jest.fn(async () => {
      if (renewResult) {
        this.refreshToken = 'NEW.REFRESH.TOKEN';
      }
      return renewResult;
    });
    refreshAccessToken = jest.fn(async () => {
      this.accessToken = 'MOBILE.ACCESS.TOKEN';
    });
    getWebCookies = jest.fn(async () => [
      'steamLoginSecure=76561198000000000%7C%7Ccookie.token.x; Path=/',
      'sessionid=abc123; Path=/'
    ]);
    constructor(public platform: number) {
      created.push({ platform, inst: this });
    }
  }
  return { LoginSession, LoginApprover: class {} };
});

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
  renewResult = true;
});

describe('platformForToken', () => {
  it('maps audiences to platforms', () => {
    expect(platformForToken(jwt({ aud: MOBILE_AUD, exp: NOW }))).toBe('MobileApp');
    expect(platformForToken(jwt({ aud: CLIENT_AUD, exp: NOW }))).toBe('SteamClient');
    expect(platformForToken(jwt({ aud: ['web'], exp: NOW }))).toBe('WebBrowser');
    expect(platformForToken(undefined)).toBe('WebBrowser');
  });
});

describe('refreshSteamSession', () => {
  it('client token refreshes as SteamClient', async () => {
    const refreshToken = jwt({ aud: CLIENT_AUD, exp: NOW + 200 * DAY });
    await refreshSteamSession(ma, { refreshToken }, { now: NOW });
    expect(created[0].platform).toBe(1);
  });

  it('renews when expiring within 30 days and not checked today', async () => {
    const refreshToken = jwt({ aud: CLIENT_AUD, exp: NOW + 10 * DAY });
    const result = await refreshSteamSession(ma, { refreshToken, renewCheckedAt: NOW - 2 * DAY }, { now: NOW });
    expect(created[0].inst.renewRefreshToken).toHaveBeenCalledTimes(1);
    expect(result.refreshToken).toBe('NEW.REFRESH.TOKEN');
    expect(result.renewCheckedAt).toBe(NOW);
  });

  it('does not renew twice within 24h', async () => {
    const refreshToken = jwt({ aud: CLIENT_AUD, exp: NOW + 10 * DAY });
    await refreshSteamSession(ma, { refreshToken, renewCheckedAt: NOW - 3600 }, { now: NOW });
    expect(created[0].inst.renewRefreshToken).not.toHaveBeenCalled();
  });

  it('does not renew far from expiry', async () => {
    const refreshToken = jwt({ aud: MOBILE_AUD, exp: NOW + 200 * DAY });
    await refreshSteamSession(ma, { refreshToken }, { now: NOW });
    expect(created[0].inst.renewRefreshToken).not.toHaveBeenCalled();
  });

  it('mobile refresh yields mobile oauthToken', async () => {
    const refreshToken = jwt({ aud: MOBILE_AUD, exp: NOW + 200 * DAY });
    const result = await refreshSteamSession(ma, { refreshToken }, { now: NOW });
    expect(created[0].platform).toBe(3);
    expect(created[0].inst.refreshAccessToken).toHaveBeenCalled();
    expect(result.oauthToken).toBe('MOBILE.ACCESS.TOKEN');
  });
});

describe('sessionNeedsRefresh', () => {
  const refreshToken = jwt({ aud: MOBILE_AUD, exp: NOW + 200 * DAY });
  const base = (accessExp: number): SteamSessionState => ({
    refreshToken,
    steamLoginSecure: '76561198000000000||cookie',
    sessionid: 'abc',
    oauthToken: jwt({ aud: ['web:community'], exp: accessExp })
  });

  it('true when access token expires in 200s', () => {
    expect(sessionNeedsRefresh(ma, base(NOW + 200), NOW)).toBe(true);
  });
  it('false when access token expires in 900s', () => {
    expect(sessionNeedsRefresh(ma, base(NOW + 900), NOW)).toBe(false);
  });
});

describe('canApproveQr', () => {
  it('false for a client token, true for a valid mobile token', () => {
    expect(canApproveQr(ma, { refreshToken: jwt({ aud: CLIENT_AUD, exp: NOW + DAY }) }, NOW)).toBe(false);
    expect(canApproveQr(ma, { refreshToken: jwt({ aud: MOBILE_AUD, exp: NOW + DAY }) }, NOW)).toBe(true);
  });
});
