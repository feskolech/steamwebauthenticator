import { execute, queryRows } from '../db/pool';

export type HealthStatus = 'ok' | 'refreshing' | 'attention' | 'broken';
export type HealthReason =
  | 'revoked'
  | 'renew_failed'
  | 'no_refresh_token'
  | 'steam_unavailable';

export type HealthRow = {
  status: HealthStatus;
  reason: HealthReason | null;
  failCount: number;
  firstFailAt: Date | null;
  nextPollAt: Date | null;
  lastOkAt: Date | null;
  lastErrorAt: Date | null;
  notifiedStatus: HealthStatus | null;
};

export type HealthEvent =
  | { type: 'success'; canApproveQr: boolean; refreshExpiresAt: Date | null; renewFailed: boolean }
  | { type: 'failure'; kind: 'revoked' | 'no_refresh_token' | 'transient' };

export type SessionHealth = {
  status: HealthStatus;
  canApproveQr: boolean;
  reason?: HealthReason;
  refreshTokenExpiresAt?: string;
  lastRefreshAt?: string;
  lastErrorAt?: string;
};

const MAX_DELAY_SEC = 3600;
const RENEW_WARN_MS = 7 * 86_400_000;
const UNAVAILABLE_MIN_FAILS = 3;
const UNAVAILABLE_MIN_MS = 15 * 60_000;

export function classifySteamError(err: unknown): 'revoked' | 'no_refresh_token' | 'transient' {
  const message = err instanceof Error ? err.message : String(err ?? '');
  if (message.startsWith('Steam session expired. Open account details')) {
    return 'no_refresh_token';
  }
  if (/AccessDenied|InvalidParam|Revoked|Expired/.test(message)) {
    return 'revoked';
  }
  return 'transient';
}

export function nextPollDelaySec(failCount: number, status: HealthStatus, pollIntervalSec: number): number {
  if (status === 'broken') {
    return MAX_DELAY_SEC;
  }
  if (failCount <= 0) {
    return pollIntervalSec;
  }
  return Math.min(MAX_DELAY_SEC, pollIntervalSec * 2 ** Math.min(failCount, 20));
}

export function nextHealth(
  prev: HealthRow | null,
  event: HealthEvent,
  now: Date,
  pollIntervalSec: number
): HealthRow {
  const notifiedStatus = prev?.notifiedStatus ?? null;
  const at = (sec: number) => new Date(now.getTime() + sec * 1000);

  if (event.type === 'success') {
    let status: HealthStatus = 'ok';
    let reason: HealthReason | null = null;
    // Only mobile sessions renew their refresh token; the others simply end with it and need a warning in time.
    if (
      (event.renewFailed || !event.canApproveQr) &&
      event.refreshExpiresAt &&
      event.refreshExpiresAt.getTime() - now.getTime() <= RENEW_WARN_MS
    ) {
      status = 'attention';
      reason = 'renew_failed';
    }
    return {
      status,
      reason,
      failCount: 0,
      firstFailAt: null,
      nextPollAt: at(nextPollDelaySec(0, status, pollIntervalSec)),
      lastOkAt: now,
      lastErrorAt: prev?.lastErrorAt ?? null,
      notifiedStatus
    };
  }

  const failCount = (prev?.failCount ?? 0) + 1;
  const firstFailAt = prev?.firstFailAt ?? now;

  if (event.kind === 'revoked' || event.kind === 'no_refresh_token') {
    return {
      status: 'broken',
      reason: event.kind,
      failCount,
      firstFailAt,
      nextPollAt: at(nextPollDelaySec(failCount, 'broken', pollIntervalSec)),
      lastOkAt: prev?.lastOkAt ?? null,
      lastErrorAt: now,
      notifiedStatus
    };
  }

  // Transient: never changes status by itself, except the sustained-outage threshold.
  let status: HealthStatus = !prev || prev.status === 'refreshing' ? 'ok' : prev.status;
  let reason: HealthReason | null = prev?.status === 'refreshing' ? null : prev?.reason ?? null;
  if (
    status !== 'broken' &&
    failCount >= UNAVAILABLE_MIN_FAILS &&
    now.getTime() - firstFailAt.getTime() >= UNAVAILABLE_MIN_MS
  ) {
    status = 'attention';
    reason = 'steam_unavailable';
  }
  return {
    status,
    reason,
    failCount,
    firstFailAt,
    nextPollAt: at(nextPollDelaySec(failCount, status, pollIntervalSec)),
    lastOkAt: prev?.lastOkAt ?? null,
    lastErrorAt: now,
    notifiedStatus
  };
}

type HealthDbRow = {
  status: HealthStatus;
  reason: HealthReason | null;
  fail_count: number;
  first_fail_at: Date | null;
  next_poll_at: Date | null;
  last_ok_at: Date | null;
  last_error_at: Date | null;
  notified_status: HealthStatus | null;
};

export async function loadHealth(accountId: number): Promise<HealthRow | null> {
  const rows = await queryRows<HealthDbRow[]>(
    `SELECT status, reason, fail_count, first_fail_at, next_poll_at, last_ok_at, last_error_at, notified_status
     FROM account_session_health WHERE account_id = ? LIMIT 1`,
    [accountId]
  );
  const r = rows[0];
  if (!r) {
    return null;
  }
  return {
    status: r.status,
    reason: r.reason,
    failCount: Number(r.fail_count),
    firstFailAt: r.first_fail_at,
    nextPollAt: r.next_poll_at,
    lastOkAt: r.last_ok_at,
    lastErrorAt: r.last_error_at,
    notifiedStatus: r.notified_status
  };
}

export async function saveHealth(accountId: number, row: HealthRow): Promise<void> {
  await execute(
    `INSERT INTO account_session_health
       (account_id, status, reason, fail_count, first_fail_at, next_poll_at, last_ok_at, last_error_at, notified_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       status = VALUES(status), reason = VALUES(reason), fail_count = VALUES(fail_count),
       first_fail_at = VALUES(first_fail_at), next_poll_at = VALUES(next_poll_at),
       last_ok_at = VALUES(last_ok_at), last_error_at = VALUES(last_error_at),
       notified_status = VALUES(notified_status)`,
    [
      accountId, row.status, row.reason, row.failCount, row.firstFailAt, row.nextPollAt,
      row.lastOkAt, row.lastErrorAt, row.notifiedStatus
    ]
  );
}

/** Makes the poller check this account on its next cycle (e.g. after a manual session update). */
export async function pollSoon(accountId: number, now: Date = new Date()): Promise<void> {
  await execute('UPDATE account_session_health SET next_poll_at = ? WHERE account_id = ?', [now, accountId]);
}

export function toApiHealth(
  row: HealthRow | null,
  canApproveQr: boolean,
  refreshExpiresAt: Date | null
): SessionHealth {
  if (!row) {
    // Never polled yet: report what a success would record for this token.
    const out: SessionHealth = { status: 'ok', canApproveQr };
    if (refreshExpiresAt) out.refreshTokenExpiresAt = refreshExpiresAt.toISOString();
    return out;
  }
  // v2.0.0 flagged desktop sessions as a problem; such rows stay until the next refresh.
  const legacy = (row.reason as string | null) === 'client_token';
  const out: SessionHealth = { status: legacy ? 'ok' : row.status, canApproveQr };
  if (row.reason && !legacy) out.reason = row.reason;
  if (refreshExpiresAt) out.refreshTokenExpiresAt = refreshExpiresAt.toISOString();
  if (row.lastOkAt) out.lastRefreshAt = row.lastOkAt.toISOString();
  if (row.lastErrorAt) out.lastErrorAt = row.lastErrorAt.toISOString();
  return out;
}
