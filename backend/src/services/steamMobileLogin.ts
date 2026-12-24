import SteamTotp from 'steam-totp';
import type { MaFile, SteamSessionState } from '../utils/mafile';
import { withSteamTimeout } from '../utils/steamTimeout';
import { parseCookieValue, respondToConfirmation } from './steamService';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { LoginSession } = require('steam-session');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const EAuthTokenPlatformType = require('steam-session/dist/enums-steam/EAuthTokenPlatformType').default;

const AUTH_TIMEOUT_MS = 30_000;
const TOTP_WINDOW_MS = 30_000;
const TOTP_WINDOW_MARGIN_MS = 1_000;
/**
 * steam-session's own poll timeout (default 30 s) starts when polling starts, which can be before our
 * guard-code retry wait: it must cover our auth wait plus one TOTP window. Must be set before start*().
 */
const LIBRARY_LOGIN_TIMEOUT_MS = AUTH_TIMEOUT_MS + TOTP_WINDOW_MS + 5_000;
/** Steam restricted an account after a sign-in that was requested and approved within the same second. */
const SELF_APPROVE_DELAY_MS = 8_000;
const GUARD_TYPE_DEVICE_CODE = 3;
const ERESULT_INVALID_PASSWORD = 5;
const ERESULT_RATE_LIMIT_EXCEEDED = 84;
const ERESULT_INVALID_LOGIN_AUTH_CODE = 65;
const ERESULT_TWO_FACTOR_CODE_MISMATCH = 88;

export class SteamLoginError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'SteamLoginError';
    this.code = code;
  }
}

function eresultOf(error: unknown): number | undefined {
  const value = (error as { eresult?: unknown })?.eresult;
  return typeof value === 'number' ? value : undefined;
}

/** Maps steam-session errors to coded errors (consumed by the API error mapper). Never includes secrets. */
function mapLoginError(error: unknown): Error {
  if (error instanceof SteamLoginError) {
    return error;
  }
  const eresult = eresultOf(error);
  const message = error instanceof Error ? error.message : String(error ?? '');
  if (eresult === ERESULT_INVALID_PASSWORD || message === 'InvalidPassword') {
    return new SteamLoginError('STEAM_INVALID_PASSWORD', 'Steam rejected the password');
  }
  if (eresult === ERESULT_RATE_LIMIT_EXCEEDED || message === 'RateLimitExceeded') {
    return new SteamLoginError('STEAM_RATE_LIMITED', 'Too many Steam login attempts. Try again later.');
  }
  if (
    eresult === ERESULT_INVALID_LOGIN_AUTH_CODE ||
    eresult === ERESULT_TWO_FACTOR_CODE_MISMATCH ||
    message === 'TwoFactorCodeMismatch' ||
    message === 'InvalidLoginAuthCode'
  ) {
    return new SteamLoginError('STEAM_GUARD_INVALID', 'Steam rejected the generated Steam Guard code');
  }
  return error instanceof Error ? error : new Error(message || 'Steam login failed');
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

function msUntilNextCodeWindow(): number {
  return TOTP_WINDOW_MS - (Date.now() % TOTP_WINDOW_MS) + TOTP_WINDOW_MARGIN_MS;
}

/**
 * Subscribes to the session's outcome immediately (so no event is missed) and returns a waiter
 * whose timeout only starts once the caller begins waiting.
 */
function trackAuthentication(loginSession: any): (timeoutMs: number) => Promise<void> {
  const outcome = new Promise<void>((resolve, reject) => {
    loginSession.once('authenticated', () => resolve());
    loginSession.once('timeout', () => reject(new Error('Steam login timed out')));
    loginSession.once('error', (error: unknown) => reject(error));
  });
  outcome.catch(() => undefined);

  return (timeoutMs: number) =>
    new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Steam login timed out')), timeoutMs);
      timer.unref?.();
      outcome.then(
        () => {
          clearTimeout(timer);
          resolve();
        },
        (error) => {
          clearTimeout(timer);
          reject(error);
        }
      );
    });
}

function steamIdFromToken(token: string | null | undefined): string | undefined {
  if (!token || token.split('.').length < 2) {
    return undefined;
  }
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return typeof payload?.sub === 'string' && /^\d{17}$/.test(payload.sub) ? payload.sub : undefined;
  } catch {
    return undefined;
  }
}

async function sessionStateFrom(loginSession: any): Promise<SteamSessionState> {
  const cookies: string[] = await withSteamTimeout<string[]>(loginSession.getWebCookies());
  const steamLoginSecure = parseCookieValue(cookies, 'steamLoginSecure');
  const sessionid = parseCookieValue(cookies, 'sessionid');
  if (!steamLoginSecure || !sessionid) {
    throw new Error('Steam login succeeded, but web session cookies are unavailable');
  }
  const steamid =
    loginSession.steamID?.getSteamID64?.() ??
    steamIdFromToken(loginSession.accessToken) ??
    steamIdFromToken(loginSession.refreshToken);
  return {
    steamid,
    steamLoginSecure,
    sessionid,
    oauthToken: loginSession.accessToken ?? undefined,
    refreshToken: loginSession.refreshToken ?? undefined,
    renewCheckedAt: Math.floor(Date.now() / 1000)
  };
}

function cancelQuietly(loginSession: any): void {
  try {
    loginSession.cancelLoginAttempt?.();
  } catch {
    // ignore
  }
}

/** Full credential login as the Steam mobile app; the Steam Guard code comes from shared_secret. */
export async function loginMobile(params: {
  accountName: string;
  password: string;
  sharedSecret: string;
}): Promise<SteamSessionState> {
  const loginSession = new LoginSession(EAuthTokenPlatformType.MobileApp);
  loginSession.loginTimeout = LIBRARY_LOGIN_TIMEOUT_MS;
  const waitForAuthentication = trackAuthentication(loginSession);
  try {
    const start = await loginSession.startWithCredentials({
      accountName: params.accountName,
      password: params.password,
      steamGuardCode: SteamTotp.generateAuthCode(params.sharedSecret)
    });

    if (start?.actionRequired) {
      const wantsDeviceCode = (start.validActions ?? []).some(
        (action: { type: number }) => action.type === GUARD_TYPE_DEVICE_CODE
      );
      if (!wantsDeviceCode) {
        throw new SteamLoginError(
          'STEAM_GUARD_UNSUPPORTED',
          'Steam requires a confirmation that cannot be completed automatically'
        );
      }
      // The first code may have straddled a window boundary: retry once with the next code.
      await sleep(msUntilNextCodeWindow());
      await loginSession.submitSteamGuardCode(SteamTotp.generateAuthCode(params.sharedSecret));
    }

    await waitForAuthentication(AUTH_TIMEOUT_MS);
    return await sessionStateFrom(loginSession);
  } catch (error) {
    throw mapLoginError(error);
  } finally {
    cancelQuietly(loginSession);
  }
}

/**
 * Passwordless MobileApp login (proven on production, Task 1): start a MobileApp QR login and
 * approve it ourselves via the auth-session confirmation, signed with shared_secret and sent with the
 * account's current (valid) access token. LoginApprover cannot be used: it rejects non-mobile tokens.
 */
export async function loginMobileWithoutPassword(params: {
  ma: MaFile;
  session: SteamSessionState | null;
  approveDelayMs?: number;
}): Promise<SteamSessionState> {
  const approveDelayMs = params.approveDelayMs ?? SELF_APPROVE_DELAY_MS;
  const loginSession = new LoginSession(EAuthTokenPlatformType.MobileApp);
  loginSession.loginTimeout = LIBRARY_LOGIN_TIMEOUT_MS;
  const waitForAuthentication = trackAuthentication(loginSession);
  try {
    await loginSession.startWithQR();
    if (approveDelayMs > 0) {
      await sleep(approveDelayMs);
    }
    // Read after the pause: Steam may rotate the client id while the QR login is pending.
    const { clientId, version } = loginSession._startSessionResponse ?? {};
    if (!clientId || !version) {
      throw new Error('Steam did not return a QR login session');
    }

    await respondToConfirmation({
      ma: params.ma,
      session: params.session,
      confirmationId: `auth:${clientId}`,
      nonce: `authsession:${clientId}:${version}`,
      accept: true
    });

    await waitForAuthentication(AUTH_TIMEOUT_MS);
    const next = await sessionStateFrom(loginSession);
    const expected = params.session?.steamid ?? params.ma.steamid;
    if (expected && next.steamid && expected !== next.steamid) {
      throw new Error('Steam returned a session for a different account');
    }
    return next;
  } finally {
    cancelQuietly(loginSession);
  }
}
