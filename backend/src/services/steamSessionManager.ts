import { EventEmitter } from 'events';
import { env } from '../config/env';
import { queryRows } from '../db/pool';
import { withAccountLock } from '../utils/accountLock';
import { decryptForUser } from '../utils/crypto';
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
import { loadSession, saveSessionIfVersion, type AccountRef } from './sessionStore';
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

/**
 * Single entry point for anything that uses an account's Steam session.
 * Under the per-account lock: load → refresh if needed → save (optimistic) → run fn,
 * retrying fn once after a session-expired error.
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
      await recordHealth(ref, successEvent(ma, session), source);
    };

    if (sessionNeedsRefresh(ma, session)) {
      await refresh();
    }

    let result: T;
    try {
      result = await fn({ ma, session });
    } catch (error) {
      if (refreshed || !isSteamSessionExpiredError(error)) {
        throw error;
      }
      await refresh();
      result = await fn({ ma, session });
    }

    if (!refreshed) {
      await recordRecoveryIfNeeded(ref, ma, session, source);
    }
    return result;
  });
}

export async function getSessionHealth(ref: AccountRef): Promise<SessionHealth> {
  const [ma, stored, row] = await Promise.all([loadMa(ref), loadSession(ref), loadHealth(ref.accountId)]);
  return toApiHealth(row, canApproveQr(ma, stored.session), refreshExpiresAt(ma, stored.session));
}
