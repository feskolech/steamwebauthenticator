import {
  classifySteamError,
  nextHealth,
  nextPollDelaySec,
  toApiHealth,
  type HealthRow
} from '../src/services/sessionHealth';

const now = new Date('2026-12-20T12:00:00Z');
const day = 86_400_000;
const okRow: HealthRow = {
  status: 'ok', reason: null, failCount: 0, firstFailAt: null, nextPollAt: null,
  lastOkAt: null, lastErrorAt: null, notifiedStatus: null
};
const success = (over: Partial<{ canApproveQr: boolean; refreshExpiresAt: Date | null; renewFailed: boolean }> = {}) => ({
  type: 'success' as const, canApproveQr: true, refreshExpiresAt: null, renewFailed: false, ...over
});

describe('nextHealth', () => {
  it('success with mobile token is ok and polls after interval', () => {
    const row = nextHealth(null, success(), now, 20);
    expect(row).toMatchObject({ status: 'ok', reason: null, failCount: 0 });
    expect(row.nextPollAt).toEqual(new Date(now.getTime() + 20_000));
    expect(row.lastOkAt).toEqual(now);
  });

  it('a desktop session is healthy, and warns only shortly before it ends', () => {
    const at = (days: number) => success({ canApproveQr: false, refreshExpiresAt: new Date(now.getTime() + days * day) });
    expect(nextHealth(null, at(100), now, 20)).toMatchObject({ status: 'ok', reason: null });
    expect(nextHealth(null, at(5), now, 20)).toMatchObject({ status: 'attention', reason: 'renew_failed' });
  });

  it('renew failure matters only when expiry is within 7 days', () => {
    const soon = nextHealth(null, success({ renewFailed: true, refreshExpiresAt: new Date(now.getTime() + 5 * day) }), now, 20);
    expect(soon).toMatchObject({ status: 'attention', reason: 'renew_failed' });
    const later = nextHealth(null, success({ renewFailed: true, refreshExpiresAt: new Date(now.getTime() + 20 * day) }), now, 20);
    expect(later).toMatchObject({ status: 'ok', reason: null });
  });

  it('revoked and missing refresh token are broken with hourly polling', () => {
    const revoked = nextHealth(okRow, { type: 'failure', kind: 'revoked' }, now, 20);
    expect(revoked).toMatchObject({ status: 'broken', reason: 'revoked' });
    expect(revoked.nextPollAt).toEqual(new Date(now.getTime() + 3600_000));
    expect(nextHealth(okRow, { type: 'failure', kind: 'no_refresh_token' }, now, 20)).toMatchObject({
      status: 'broken', reason: 'no_refresh_token'
    });
  });

  it('transient failures under threshold keep ok', () => {
    const first = nextHealth(okRow, { type: 'failure', kind: 'transient' }, new Date(now.getTime() - 10 * 60_000), 20);
    const second = nextHealth(first, { type: 'failure', kind: 'transient' }, now, 20);
    expect(second).toMatchObject({ status: 'ok', failCount: 2 });
  });

  it('three transient failures over 15 minutes become attention/steam_unavailable', () => {
    const prev: HealthRow = { ...okRow, failCount: 2, firstFailAt: new Date(now.getTime() - 16 * 60_000) };
    expect(nextHealth(prev, { type: 'failure', kind: 'transient' }, now, 20)).toMatchObject({
      status: 'attention', reason: 'steam_unavailable', failCount: 3
    });
  });

  it('success clears failures', () => {
    const prev: HealthRow = { ...okRow, status: 'attention', reason: 'steam_unavailable', failCount: 4, firstFailAt: now };
    expect(nextHealth(prev, success(), now, 20)).toMatchObject({ status: 'ok', reason: null, failCount: 0, firstFailAt: null });
  });
});

describe('nextPollDelaySec', () => {
  it('backs off and caps', () => {
    expect(nextPollDelaySec(0, 'ok', 20)).toBe(20);
    expect(nextPollDelaySec(3, 'ok', 20)).toBe(160);
    expect(nextPollDelaySec(10, 'ok', 20)).toBe(3600);
    expect(nextPollDelaySec(0, 'broken', 20)).toBe(3600);
  });
});

describe('classifySteamError', () => {
  it('classifies', () => {
    expect(classifySteamError(new Error('AccessDenied'))).toBe('revoked');
    expect(classifySteamError('Refresh token Expired')).toBe('revoked');
    expect(classifySteamError(new Error('Steam session expired. Open account details and reconnect'))).toBe('no_refresh_token');
    expect(classifySteamError(new Error('Request failed with status code 503'))).toBe('transient');
    expect(classifySteamError(new Error('Malformed login response'))).toBe('transient');
  });
});

describe('toApiHealth', () => {
  it('a desktop session is ok without a health row and with a row left by v2.0.0', () => {
    expect(toApiHealth(null, false, null)).toEqual({ status: 'ok', canApproveQr: false });
    const legacy = { ...okRow, status: 'attention', reason: 'client_token' } as unknown as HealthRow;
    const health = toApiHealth(legacy, false, null);
    expect(health.status).toBe('ok');
    expect(health.reason).toBeUndefined();
  });

  it('no health row with a QR-capable token reports ok', () => {
    expect(toApiHealth(null, true, null)).toEqual({ status: 'ok', canApproveQr: true });
  });

  it('an existing row wins over the canApproveQr fallback', () => {
    const row: HealthRow = { ...okRow, status: 'broken', reason: 'revoked' };
    expect(toApiHealth(row, false, null)).toMatchObject({ status: 'broken', reason: 'revoked' });
  });
});
