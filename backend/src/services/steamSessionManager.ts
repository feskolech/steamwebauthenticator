import { EventEmitter } from 'events';
import { env } from '../config/env';
import { execute, queryRows } from '../db/pool';
import { withAccountLock } from '../utils/accountLock';
import { toApiError, type ApiErrorCode } from '../utils/apiErrors';
import { decryptForUser, encryptForUser } from '../utils/crypto';
import { parseMaFile, type MaFile, type SteamSessionState } from '../utils/mafile';
import {
  classifySteamError,
  loadHealth,
  nextHealth,
  saveHealth,
  toApiHealth,
  type HealthEvent,
  type HealthReason,
  type HealthStatus,
  type SessionHealth
} from './sessionHealth';
import { forceSaveSession, loadSession, saveSessionIfVersion, type AccountRef } from './sessionStore';
import { loginMobile, loginMobileWithoutPassword } from './steamMobileLogin';
import {
  canApproveQr,
  isSteamSessionExpiredError,
  refreshSteamSession,
  sessionNeedsRefresh,
  tokenExp
} from './steamService';

export type SessionContext = { ma: MaFile; session: SteamSessionState | null };
export type SessionSource = 'poller' | 'web' | 'bot' | 'api';
export type SessionTransition = {
  accountId: number;
  userId: number;
  from: HealthStatus | null;
  to: HealthStatus;
  reason: HealthReason | null;
};

/** Emits 'transition' (SessionTransition) whenever an account's health status changes. */
export const sessionEvents = new EventEmitter();

async function loadMa(ref: AccountRef): Promise<MaFile> {
  const rows = await queryRows<{ encrypted_ma: string }[]>(
    'SELECT encrypted_ma FROM user_accounts WHERE id = ? AND user_id = ? LIMIT 1',
    [ref.accountId, ref.userId]
  );
  const row = rows[0];
  if (!row) {
    throw new Error('Account not found');
  }
  return parseMaFile(decryptForUser(row.encrypted_ma, ref.passwordHash, ref.userId));
}

function refreshExpiresAt(ma: MaFile, session: SteamSessionState | null): Date | null {
  const exp = tokenExp(session?.refreshToken ?? ma.Session?.RefreshToken);
  return exp ? new Date(exp * 1000) : null;
}

function successEvent(ma: MaFile, session: SteamSessionState | null): HealthEvent {
  return {
    type: 'success',
    canApproveQr: canApproveQr(ma, session),
    refreshExpiresAt: refreshExpiresAt(ma, session),
    renewFailed: Boolean(session?.renewFailedAt)
  };
}

/** Must be called while holding the account lock. Health bookkeeping never fails the caller. */
async function recordHealth(ref: AccountRef, event: HealthEvent, source: SessionSource): Promise<void> {
  try {
    const prev = await loadHealth(ref.accountId);
    const next = nextHealth(prev, event, new Date(), env.STEAM_POLL_INTERVAL_SEC);
    await saveHealth(ref.accountId, next);
    if ((prev?.status ?? null) !== next.status) {
      const transition: SessionTransition = {
        accountId: ref.accountId,
        userId: ref.userId,
        from: prev?.status ?? null,
        to: next.status,
        reason: next.reason
      };
      sessionEvents.emit('transition', transition);
    }
  } catch (error) {
    console.error(`Failed to record session health for account ${ref.accountId} (${source}):`, error);
  }
}

/** Success after a failure streak resets health; otherwise skip the write. */
async function recordRecoveryIfNeeded(
  ref: AccountRef,
  ma: MaFile,
  session: SteamSessionState | null,
  source: SessionSource
): Promise<void> {
  try {
    const prev = await loadHealth(ref.accountId);
    if (prev && (prev.failCount > 0 || prev.status === 'broken')) {
      await recordHealth(ref, successEvent(ma, session), source);
    }
  } catch (error) {
    console.error(`Failed to check session health for account ${ref.accountId} (${source}):`, error);
  }
}

/** Errors that say nothing about the session's health: a busy lock or a client-side/user problem. */
const NON_HEALTH_CODES = new Set<ApiErrorCode>([
  'SESSION_BUSY',
  'QR_EXPIRED',
  'QR_INVALID',
  'QR_NEEDS_MOBILE_TOKEN',
  'CONFIRMATION_GONE',
  'STEAM_GUARD_INVALID',
  'STEAM_GUARD_UNSUPPORTED',
  'STEAM_INVALID_PASSWORD'
]);

/**
 * Must be called while holding the account lock. A failure of the session callback is always transient:
 * only a failed refresh may mark a session broken.
 */
async function recordFnFailure(ref: AccountRef, error: unknown, source: SessionSource): Promise<void> {
  if (NON_HEALTH_CODES.has(toApiError(error).code)) {
    return;
  }
  await recordHealth(ref, { type: 'failure', kind: 'transient' }, source);
}

/**
 * Single entry point for anything that uses an account's Steam session.
 * Under the per-account lock: load → refresh if needed → save (optimistic) → run fn,
 * retrying fn once after a session-expired error. A final fn failure is recorded as a transient health failure.
 */
export async function withAccountSession<T>(
  ref: AccountRef,
  fn: (ctx: SessionContext) => Promise<T>,
  opts: { source: SessionSource } = { source: 'api' }
): Promise<T> {
  const source = opts.source;
  return withAccountLock(ref.accountId, async () => {
    const ma = await loadMa(ref);
    const stored = await loadSession(ref);
    let session = stored.session;
    let version = stored.version;
    let refreshed = false;

    const refresh = async (): Promise<void> => {
      let next: SteamSessionState;
      try {
        next = await refreshSteamSession(ma, session);
      } catch (error) {
        await recordHealth(ref, { type: 'failure', kind: classifySteamError(error) }, source);
        throw error;
      }
      refreshed = true;
      if (await saveSessionIfVersion(ref, next, version)) {
        session = next;
        version += 1;
      } else {
        // Someone else (e.g. a forced reconnect) wrote a newer session; theirs wins.
        const latest = await loadSession(ref);
        session = latest.session;
        version = latest.version;
      }
    };

    // A refresh only counts as success once Steam accepts the new session: if it still answers
    // "session expired", the failure streak must keep growing so that polling backs off.
    const fail = async (error: unknown): Promise<never> => {
      if (refreshed && !isSteamSessionExpiredError(error)) {
        await recordHealth(ref, successEvent(ma, session), source);
      }
      await recordFnFailure(ref, error, source);
      throw error;
    };

    if (sessionNeedsRefresh(ma, session)) {
      await refresh();
    }

    let result: T;
    try {
      result = await fn({ ma, session });
    } catch (error) {
      if (refreshed || !isSteamSessionExpiredError(error)) {
        return fail(error);
      }
      await refresh();
      try {
        result = await fn({ ma, session });
      } catch (retryError) {
        return fail(retryError);
      }
    }

    if (refreshed) {
      await recordHealth(ref, successEvent(ma, session), source);
    } else {
      await recordRecoveryIfNeeded(ref, ma, session, source);
    }
    return result;
  });
}

export async function getSessionHealth(ref: AccountRef): Promise<SessionHealth> {
  const [ma, stored, row] = await Promise.all([loadMa(ref), loadSession(ref), loadHealth(ref.accountId)]);
  return toApiHealth(row, canApproveQr(ma, stored.session), refreshExpiresAt(ma, stored.session));
}

/** A reconnect holds the lock across a full Steam login (up to ~60 s with the guard-code retry). */
const RECONNECT_LOCK_OPTS = { ttlMs: 120_000, waitMs: 15_000 };

/** Keeps the maFile's embedded session (used by export) in step with the stored session. */
async function syncMaSession(ref: AccountRef, ma: MaFile, session: SteamSessionState): Promise<void> {
  const next: MaFile = {
    ...ma,
    Session: {
      ...(ma.Session ?? {}),
      SteamID: session.steamid ?? ma.Session?.SteamID,
      SteamLoginSecure: session.steamLoginSecure,
      SessionID: session.sessionid,
      OAuthToken: session.oauthToken,
      RefreshToken: session.refreshToken
    }
  };
  await execute(
    'UPDATE user_accounts SET steamid = COALESCE(?, steamid), encrypted_ma = ? WHERE id = ? AND user_id = ?',
    [
      session.steamid ?? null,
      encryptForUser(JSON.stringify(next), ref.passwordHash, ref.userId),
      ref.accountId,
      ref.userId
    ]
  );
}

/** Must be called while holding the account lock. */
async function storeReconnectedSession(
  ref: AccountRef,
  ma: MaFile,
  session: SteamSessionState,
  source: SessionSource
): Promise<SessionHealth> {
  await forceSaveSession(ref, session);
  await syncMaSession(ref, ma, session);
  await recordHealth(ref, successEvent(ma, session), source);
  return toApiHealth(await loadHealth(ref.accountId), canApproveQr(ma, session), refreshExpiresAt(ma, session));
}

/** Fresh MobileApp login with the Steam password; replaces whatever session was stored. */
export async function reconnectWithPassword(
  ref: AccountRef,
  password: string,
  opts: { source: SessionSource } = { source: 'web' }
): Promise<SessionHealth> {
  return withAccountLock(
    ref.accountId,
    async () => {
      const ma = await loadMa(ref);
      const session = await loginMobile({
        accountName: ma.account_name,
        password,
        sharedSecret: ma.shared_secret
      });
      return storeReconnectedSession(ref, ma, session, opts.source);
    },
    RECONNECT_LOCK_OPTS
  );
}

/**
 * Upgrades a live (non-mobile or mobile) session to a fresh MobileApp session without the password,
 * by approving our own QR login. Needs a currently valid access token: revoked accounts need the password.
 */
export async function reconnectWithoutPassword(
  ref: AccountRef,
  opts: { source: SessionSource } = { source: 'web' }
): Promise<SessionHealth> {
  return withAccountLock(
    ref.accountId,
    async () => {
      const ma = await loadMa(ref);
      const stored = await loadSession(ref);
      let session = stored.session;
      if (sessionNeedsRefresh(ma, session)) {
        let refreshed: SteamSessionState;
        try {
          refreshed = await refreshSteamSession(ma, session);
        } catch (error) {
          await recordHealth(ref, { type: 'failure', kind: classifySteamError(error) }, opts.source);
          throw error;
        }
        // Persist right away: a renewed refresh token must not be lost if the upgrade below fails.
        await saveSessionIfVersion(ref, refreshed, stored.version);
        session = refreshed;
      }
      const next = await loginMobileWithoutPassword({ ma, session });
      return storeReconnectedSession(ref, ma, next, opts.source);
    },
    RECONNECT_LOCK_OPTS
  );
}
