type Script = (client: any) => void;
let script: Script;
const clients: any[] = [];

jest.mock('steam-user', () => {
  const { EventEmitter } = jest.requireActual('events');
  return class FakeSteamUser extends EventEmitter {
    steamID = { getSteamID64: () => '76561198000000001' };
    logOn = jest.fn(() => setImmediate(() => script(this)));
    webLogOn = jest.fn();
    logOff = jest.fn();
    enableTwoFactor(cb: (e: null, r: unknown) => void) {
      cb(null, { status: 1, shared_secret: 'new-shared', identity_secret: 'new-identity', revocation_code: 'R1' });
    }
    finalizeTwoFactor(_secret: Buffer, _code: string, cb: (e: null) => void) {
      cb(null);
    }
    constructor() {
      super();
      clients.push(this);
    }
  };
});
jest.mock('steam-session', () => ({
  // Any use of this library for a sign-in would be a new "mobile app" or QR session.
  LoginSession: class {
    constructor() {
      throw new Error('the server must sign in as the desktop client only');
    }
  },
  LoginApprover: class {}
}));
jest.mock('steam-totp', () => ({ generateAuthCode: jest.fn(() => 'ABCDE'), getDeviceID: jest.fn() }));

import { finishSteamEnrollment, loginWithPassword, startSteamEnrollment } from '../src/services/steamEnrollmentService';
import { toApiError } from '../src/utils/apiErrors';

const params = { accountName: 'main', password: 'pw', sharedSecret: 'shared' };
const succeed: Script = (client) => {
  client.emit('refreshToken', 'client-refresh');
  client.emit('loggedOn');
  client.emit('webSession', 'sid', ['steamLoginSecure=76561198000000001%7C%7Cclient-access; Path=/']);
};

beforeEach(() => {
  clients.length = 0;
  script = succeed;
});

describe('desktop sign-in', () => {
  it('uses the password and a generated code, then closes the connection', async () => {
    let answer = '';
    script = (client) => {
      client.emit('steamGuard', null, (code: string) => {
        answer = code;
        succeed(client);
      }, false);
    };
    await expect(loginWithPassword(params)).resolves.toMatchObject({
      steamid: '76561198000000001',
      steamLoginSecure: '76561198000000001||client-access',
      sessionid: 'sid',
      oauthToken: 'client-access',
      refreshToken: 'client-refresh'
    });
    expect(answer).toBe('ABCDE');
    expect(clients).toHaveLength(1);
    expect(clients[0].logOn).toHaveBeenCalledWith({ accountName: 'main', password: 'pw' });
    expect(clients[0].logOff).toHaveBeenCalled();
  });

  it.each([
    ['InvalidPassword', 'STEAM_INVALID_PASSWORD'],
    ['RateLimitExceeded', 'STEAM_RATE_LIMITED'],
    ['AccountLoginDeniedThrottle', 'STEAM_RATE_LIMITED']
  ])('reports %s with its own code', async (message, code) => {
    script = (client) => client.emit('error', new Error(message));
    const error = await loginWithPassword(params).catch((failure: unknown) => failure);
    expect(toApiError(error).code).toBe(code);
  });

  it('a rejected guard code is not tried again, and an email code is not supported', async () => {
    script = (client) => client.emit('steamGuard', null, () => undefined, true);
    expect(toApiError(await loginWithPassword(params).catch((e: unknown) => e)).code).toBe('STEAM_GUARD_INVALID');
    script = (client) => client.emit('steamGuard', 'example.com', () => undefined, false);
    expect(toApiError(await loginWithPassword(params).catch((e: unknown) => e)).code).toBe('STEAM_GUARD_UNSUPPORTED');
    expect(clients).toHaveLength(2);
  });

  it('linking a new guard signs in once, not twice', async () => {
    const { pendingId } = await startSteamEnrollment({ userId: 1, accountName: 'main', password: 'pw' });
    const result = await finishSteamEnrollment({ userId: 1, pendingId, activationCode: '12345' });
    expect(clients).toHaveLength(1);
    expect(result.session).toMatchObject({ refreshToken: 'client-refresh' });
    expect(result.ma.Session).toMatchObject({ RefreshToken: 'client-refresh' });
  });
});
