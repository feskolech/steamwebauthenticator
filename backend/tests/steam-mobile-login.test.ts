jest.mock('steam-session', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { EventEmitter } = require('events');
  class FakeLoginSession extends EventEmitter {
    static instances: any[] = [];
    static behavior: Record<string, (self: any, ...args: any[]) => any> = {};
    platform: number;
    loginTimeout = 30000;
    accessToken: string | null = null;
    refreshToken: string | null = null;
    _startSessionResponse: any = null;
    startWithCredentials = jest.fn(async (...args: any[]) => FakeLoginSession.behavior.startWithCredentials(this, ...args));
    submitSteamGuardCode = jest.fn(async (...args: any[]) => FakeLoginSession.behavior.submitSteamGuardCode?.(this, ...args));
    startWithQR = jest.fn(async () => FakeLoginSession.behavior.startWithQR(this));
    getWebCookies = jest.fn(async () =>
      FakeLoginSession.behavior.getWebCookies
        ? FakeLoginSession.behavior.getWebCookies(this)
        : ['steamLoginSecure=76561198000000001%7C%7Cweb-token; Path=/', 'sessionid=sid123; Path=/']
    );
    cancelLoginAttempt = jest.fn();
    constructor(platform: number) {
      super();
      this.platform = platform;
      FakeLoginSession.instances.push(this);
    }
    get steamID() {
      return { getSteamID64: () => '76561198000000001' };
    }
  }
  return { LoginSession: FakeLoginSession, LoginApprover: class {} };
});
jest.mock('steam-user', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { EventEmitter } = require('events');
  return class FakeSteamUser extends EventEmitter {
    steamID = { getSteamID64: () => '76561198000000001' };
    logOn() {
      setImmediate(() => {
        this.emit('loggedOn');
        this.emit('webSession', 'user-sid', ['steamLoginSecure=76561198000000001%7C%7Cclient-token; Path=/']);
      });
    }
    webLogOn() {}
    logOff() {}
    enableTwoFactor(cb: (e: null, r: unknown) => void) {
      cb(null, { status: 1, shared_secret: 'new-shared', identity_secret: 'new-identity', revocation_code: 'R1' });
    }
    finalizeTwoFactor(_secret: Buffer, _code: string, cb: (e: null) => void) {
      cb(null);
    }
  };
});
jest.mock('steam-totp', () => ({ generateAuthCode: jest.fn(() => 'ABCDE'), getDeviceID: jest.fn() }));
jest.mock('../src/services/steamService', () => ({
  ...jest.requireActual('../src/services/steamService'),
  respondToConfirmation: jest.fn()
}));

import SteamTotp from 'steam-totp';
import { respondToConfirmation } from '../src/services/steamService';
import { classifySteamError } from '../src/services/sessionHealth';
import { loginMobile, loginMobileWithoutPassword } from '../src/services/steamMobileLogin';
import { finishSteamEnrollment, startSteamEnrollment } from '../src/services/steamEnrollmentService';

const FakeLoginSession = jest.requireMock('steam-session').LoginSession;
const MOBILE_APP = 3;

function authenticateSoon(self: any) {
  setImmediate(() => {
    self.accessToken = 'mobile-access';
    self.refreshToken = 'mobile-refresh';
    self.emit('authenticated');
  });
}

beforeEach(() => {
  FakeLoginSession.instances.length = 0;
  FakeLoginSession.behavior = {};
  (SteamTotp.generateAuthCode as jest.Mock).mockReturnValue('ABCDE');
});

describe('loginMobile', () => {
  it('loginMobile uses MobileApp and generated guard code', async () => {
    FakeLoginSession.behavior.startWithCredentials = (self: any) => {
      authenticateSoon(self);
      return { actionRequired: false };
    };

    const session = await loginMobile({ accountName: 'main', password: 'pw', sharedSecret: 'secret' });

    const ls = FakeLoginSession.instances[0];
    expect(ls.platform).toBe(MOBILE_APP);
    expect(SteamTotp.generateAuthCode).toHaveBeenCalledWith('secret');
    expect(ls.startWithCredentials).toHaveBeenCalledWith({
      accountName: 'main',
      password: 'pw',
      steamGuardCode: 'ABCDE'
    });
    expect(session).toMatchObject({
      steamid: '76561198000000001',
      steamLoginSecure: '76561198000000001||web-token',
      sessionid: 'sid123',
      oauthToken: 'mobile-access',
      refreshToken: 'mobile-refresh',
      renewCheckedAt: expect.any(Number)
    });
  });

  it('loginMobile maps InvalidPassword', async () => {
    FakeLoginSession.behavior.startWithCredentials = () => {
      throw Object.assign(new Error('InvalidPassword'), { eresult: 5 });
    };
    await expect(loginMobile({ accountName: 'main', password: 'bad', sharedSecret: 's' })).rejects.toMatchObject({
      code: 'STEAM_INVALID_PASSWORD'
    });
  });

  it('loginMobile maps RateLimitExceeded', async () => {
    FakeLoginSession.behavior.startWithCredentials = () => {
      throw Object.assign(new Error('RateLimitExceeded'), { eresult: 84 });
    };
    await expect(loginMobile({ accountName: 'main', password: 'pw', sharedSecret: 's' })).rejects.toMatchObject({
      code: 'STEAM_RATE_LIMITED'
    });
  });

  it('submits a fresh code once after the next 30s boundary when Steam still asks for one', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      (SteamTotp.generateAuthCode as jest.Mock).mockReturnValueOnce('FIRST').mockReturnValueOnce('SECND');
      FakeLoginSession.behavior.startWithCredentials = () => ({ actionRequired: true, validActions: [{ type: 3 }] });
      FakeLoginSession.behavior.submitSteamGuardCode = (self: any) => authenticateSoon(self);

      const promise = loginMobile({ accountName: 'main', password: 'pw', sharedSecret: 's' });
      await jest.advanceTimersByTimeAsync(0);
      const ls = FakeLoginSession.instances[0];
      expect(ls.submitSteamGuardCode).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(32_000);
      await expect(promise).resolves.toMatchObject({ refreshToken: 'mobile-refresh' });
      expect(ls.submitSteamGuardCode).toHaveBeenCalledTimes(1);
      expect(ls.submitSteamGuardCode).toHaveBeenCalledWith('SECND');
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('loginMobile library timeout', () => {
  it('sets loginTimeout before starting so the guard-code retry survives a ~30s wait', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      // 500 ms into a TOTP window: the retry waits ~30.5 s, longer than steam-session's 30 s default.
      jest.setSystemTime(new Date(Math.floor(Date.now() / 30_000) * 30_000 + 500));
      let timeoutAtStart: number | undefined;
      FakeLoginSession.behavior.startWithCredentials = (self: any) => {
        timeoutAtStart = self.loginTimeout;
        // Like the real library: polling starts now and emits `timeout` after loginTimeout ms.
        setTimeout(() => self.emit('timeout'), self.loginTimeout);
        return { actionRequired: true, validActions: [{ type: 3 }, { type: 4 }] };
      };
      FakeLoginSession.behavior.submitSteamGuardCode = (self: any) => authenticateSoon(self);

      const promise = loginMobile({ accountName: 'main', password: 'pw', sharedSecret: 's' });
      promise.catch(() => undefined);
      await jest.advanceTimersByTimeAsync(32_000);

      await expect(promise).resolves.toMatchObject({ refreshToken: 'mobile-refresh' });
      expect(timeoutAtStart).toBeGreaterThanOrEqual(30_000 + 30_000);
      expect(FakeLoginSession.instances[0].submitSteamGuardCode).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('sets loginTimeout on the passwordless QR session before starting it', async () => {
    let timeoutAtStart: number | undefined;
    FakeLoginSession.behavior.startWithQR = (self: any) => {
      timeoutAtStart = self.loginTimeout;
      self._startSessionResponse = { clientId: '1', version: 1 };
      return { actionRequired: true };
    };
    (respondToConfirmation as jest.Mock).mockImplementation(async () => {
      authenticateSoon(FakeLoginSession.instances[0]);
      return true;
    });
    await loginMobileWithoutPassword({
      ma: { account_name: 'main', shared_secret: 's', identity_secret: 'i' },
      session: { steamid: '76561198000000001', oauthToken: 'web' },
      approveDelayMs: 0
    });
    expect(timeoutAtStart).toBeGreaterThan(30_000);
  });
});

describe('loginMobileWithoutPassword', () => {
  it('waits 8 s before approving and uses the client id that is current by then', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      (respondToConfirmation as jest.Mock).mockReset().mockImplementation(async () => {
        authenticateSoon(FakeLoginSession.instances[0]);
        return true;
      });
      FakeLoginSession.behavior.startWithQR = (self: any) => {
        self._startSessionResponse = { clientId: '1', version: 1 };
        return { actionRequired: true };
      };
      const promise = loginMobileWithoutPassword({
        ma: { account_name: 'main', shared_secret: 's', identity_secret: 'i' },
        session: { steamid: '76561198000000001', oauthToken: 'web' }
      });
      await jest.advanceTimersByTimeAsync(7_900);
      expect(respondToConfirmation).not.toHaveBeenCalled();
      FakeLoginSession.instances[0]._startSessionResponse.clientId = '2';
      await jest.advanceTimersByTimeAsync(200);
      await promise;
      expect(respondToConfirmation).toHaveBeenCalledTimes(1);
      expect(respondToConfirmation).toHaveBeenCalledWith(expect.objectContaining({ confirmationId: 'auth:2' }));
    } finally {
      jest.useRealTimers();
    }
  });

  it('approves its own QR session with the current session (proven passwordless method)', async () => {
    FakeLoginSession.behavior.startWithQR = (self: any) => {
      self._startSessionResponse = { clientId: '998877', version: 2 };
      return { actionRequired: true, qrChallengeUrl: 'https://s.team/q/1/998877' };
    };
    (respondToConfirmation as jest.Mock).mockImplementation(async () => {
      authenticateSoon(FakeLoginSession.instances[0]);
      return true;
    });
    const ma = { account_name: 'main', shared_secret: 's', identity_secret: 'i', steamid: '76561198000000001' };
    const current = { steamid: '76561198000000001', oauthToken: 'web-access', steamLoginSecure: 'x', sessionid: 'y' };

    const session = await loginMobileWithoutPassword({ ma, session: current, approveDelayMs: 0 });

    expect(FakeLoginSession.instances[0].platform).toBe(MOBILE_APP);
    expect(respondToConfirmation).toHaveBeenCalledWith({
      ma,
      session: current,
      confirmationId: 'auth:998877',
      nonce: 'authsession:998877:2',
      accept: true
    });
    expect(session).toMatchObject({ oauthToken: 'mobile-access', refreshToken: 'mobile-refresh', sessionid: 'sid123' });
  });
});

describe('web cookie timeout', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('a hung getWebCookies rejects after 20 s with a transient Steam timeout', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
    FakeLoginSession.behavior.startWithQR = (self: any) => {
      self._startSessionResponse = { clientId: '1', version: 1 };
      return { actionRequired: true };
    };
    FakeLoginSession.behavior.getWebCookies = () => new Promise(() => undefined);
    (respondToConfirmation as jest.Mock).mockImplementation(async () => {
      authenticateSoon(FakeLoginSession.instances[0]);
      return true;
    });
    const settled = loginMobileWithoutPassword({
      ma: { account_name: 'main', shared_secret: 's', identity_secret: 'i' },
      session: { steamid: '76561198000000001', oauthToken: 'web' },
      approveDelayMs: 0
    }).then(
      () => new Error('expected a timeout'),
      (error: unknown) => error as Error
    );
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    await jest.advanceTimersByTimeAsync(20_000);
    const error = await settled;
    expect(error.message).toBe('Steam request timed out');
    expect(classifySteamError(error)).toBe('transient');
  });
});

describe('enrollment', () => {
  it('stores a MobileApp session logged in with the new shared_secret after finalizing', async () => {
    FakeLoginSession.behavior.startWithCredentials = (self: any) => {
      authenticateSoon(self);
      return { actionRequired: false };
    };
    const { pendingId } = await startSteamEnrollment({ userId: 1, accountName: 'main', password: 'pw' });
    const result = await finishSteamEnrollment({ userId: 1, pendingId, activationCode: '12345' });

    expect(SteamTotp.generateAuthCode).toHaveBeenCalledWith('new-shared');
    expect(FakeLoginSession.instances[0].startWithCredentials).toHaveBeenCalledWith(
      expect.objectContaining({ accountName: 'main', password: 'pw' })
    );
    expect(result.session).toMatchObject({ oauthToken: 'mobile-access', refreshToken: 'mobile-refresh' });
    expect(result.ma.Session).toMatchObject({ OAuthToken: 'mobile-access', RefreshToken: 'mobile-refresh' });
  });

  it('keeps the steam-user session when the MobileApp login fails (authenticator is already active)', async () => {
    FakeLoginSession.behavior.startWithCredentials = () => {
      throw Object.assign(new Error('RateLimitExceeded'), { eresult: 84 });
    };
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { pendingId } = await startSteamEnrollment({ userId: 2, accountName: 'main', password: 'pw' });
    const result = await finishSteamEnrollment({ userId: 2, pendingId, activationCode: '12345' });

    expect(result.session).toMatchObject({ steamLoginSecure: '76561198000000001||client-token' });
    expect(warn.mock.calls.flat().join(' ')).not.toContain('pw');
    warn.mockRestore();
  });
});
