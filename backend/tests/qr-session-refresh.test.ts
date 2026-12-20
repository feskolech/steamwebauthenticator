/**
 * A mobile-refresh account whose stored access token lacks the `mobile` audience must be refreshed (and saved)
 * by withAccountSession before the QR approval runs, so the refreshed session is never dropped.
 */
const order: string[] = [];
const approverTokens: string[] = [];

function jwt(payload: { aud: string[]; exp: number }): string {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${enc({ alg: 'none' })}.${enc(payload)}.sig`;
}

const NOW = Math.floor(Date.now() / 1000);
const MOBILE_REFRESH = jwt({ aud: ['web', 'renew', 'derive', 'mobile'], exp: NOW + 200 * 86400 });
const WEB_ACCESS = jwt({ aud: ['web:community'], exp: NOW + 3600 });
const MOBILE_ACCESS = jwt({ aud: ['web', 'mobile'], exp: NOW + 3600 });

jest.mock('steam-session', () => {
  class LoginSession {
    refreshToken?: string;
    accessToken?: string;
    steamID = { getSteamID64: () => '76561198000000000' };
    renewRefreshToken = jest.fn(async () => false);
    refreshAccessToken = jest.fn(async () => {
      order.push('refreshAccessToken');
      this.accessToken = MOBILE_ACCESS;
    });
    getWebCookies = jest.fn(async () => [
      'steamLoginSecure=76561198000000000%7C%7Cfresh.cookie.token; Path=/',
      'sessionid=fresh-sid; Path=/'
    ]);
  }
  class LoginApprover {
    constructor(accessToken: string) {
      order.push('approver');
      approverTokens.push(accessToken);
    }
    async getAuthSessionInfo() {
      return { ip: '1.2.3.4', deviceFriendlyName: 'PC', platformType: 1, location: {} };
    }
    async approveAuthSession() {
      return undefined;
    }
  }
  return { LoginSession, LoginApprover };
});
jest.mock('../src/utils/redis', () => ({ getRedis: jest.fn(() => null) }));
jest.mock('../src/db/pool', () => ({ queryRows: jest.fn(), execute: jest.fn() }));
jest.mock('../src/utils/crypto', () => ({ decryptForUser: jest.fn(() => '{}') }));
jest.mock('../src/utils/mafile', () => ({
  parseMaFile: jest.fn(() => ({ account_name: 'acc', shared_secret: 'c2VjcmV0', steamid: '76561198000000000' }))
}));
jest.mock('../src/services/sessionStore', () => ({
  loadSession: jest.fn(),
  saveSessionIfVersion: jest.fn(),
  forceSaveSession: jest.fn()
}));
jest.mock('../src/services/sessionHealth', () => ({
  ...jest.requireActual('../src/services/sessionHealth'),
  loadHealth: jest.fn(async () => null),
  saveHealth: jest.fn(async () => undefined)
}));

import { queryRows } from '../src/db/pool';
import { loadSession, saveSessionIfVersion } from '../src/services/sessionStore';
import { approveSteamQrLogin } from '../src/services/steamService';
import { withAccountSession } from '../src/services/steamSessionManager';

const ref = { accountId: 7, userId: 3, passwordHash: 'hash' };

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  order.length = 0;
  approverTokens.length = 0;
  (queryRows as jest.Mock).mockResolvedValue([{ encrypted_ma: 'enc' }]);
  (loadSession as jest.Mock).mockResolvedValue({
    session: {
      steamid: '76561198000000000',
      steamLoginSecure: '76561198000000000||web',
      sessionid: 'sid',
      oauthToken: WEB_ACCESS,
      refreshToken: MOBILE_REFRESH
    },
    version: 3
  });
  (saveSessionIfVersion as jest.Mock).mockImplementation(async () => {
    order.push('save');
    return true;
  });
});

it('saves the refreshed mobile session before approveSteamQrLogin contacts Steam', async () => {
  const result = await withAccountSession(
    ref,
    ({ ma, session }) => approveSteamQrLogin({ ma, session, qrChallengeUrl: 'https://s.team/q/1/123456789' }),
    { source: 'web' }
  );

  expect(saveSessionIfVersion).toHaveBeenCalledWith(
    ref,
    expect.objectContaining({ oauthToken: MOBILE_ACCESS, refreshToken: MOBILE_REFRESH }),
    3
  );
  // Exactly one refresh, saved before the approver is created; the approval itself does not refresh again.
  expect(order).toEqual(['refreshAccessToken', 'save', 'approver']);
  expect(approverTokens).toEqual([MOBILE_ACCESS]);
  expect(result.refreshed).toBe(false);
});
