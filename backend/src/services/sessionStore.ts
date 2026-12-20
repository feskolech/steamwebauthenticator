import { execute, queryRows } from '../db/pool';
import { decodeAccountSession, encodeAccountSession } from '../utils/accountSession';
import type { SteamSessionState } from '../utils/mafile';

export type AccountRef = { accountId: number; userId: number; passwordHash: string };
export type StoredSession = { session: SteamSessionState | null; version: number };

type SessionRow = { session_json: string; version: number };

export async function loadSession(ref: AccountRef): Promise<StoredSession> {
  const rows = await queryRows<SessionRow[]>(
    'SELECT session_json, version FROM account_sessions WHERE account_id = ? LIMIT 1',
    [ref.accountId]
  );
  const row = rows[0];
  if (!row) {
    return { session: null, version: 0 };
  }
  return {
    session: decodeAccountSession(row.session_json, ref.passwordHash, ref.userId),
    version: Number(row.version ?? 0)
  };
}

/** Optimistic-concurrency save. Returns false when another writer got there first. */
export async function saveSessionIfVersion(
  ref: AccountRef,
  session: SteamSessionState,
  version: number
): Promise<boolean> {
  const encoded = encodeAccountSession(session, ref.passwordHash, ref.userId);
  if (version === 0) {
    const result = await execute(
      'INSERT IGNORE INTO account_sessions (account_id, session_json, version) VALUES (?, ?, 1)',
      [ref.accountId, encoded]
    );
    if (result.affectedRows > 0) {
      return true;
    }
    // A legacy row (written before versioning) still carries version 0: claim it with a CAS update.
  }
  const result = await execute(
    'UPDATE account_sessions SET session_json = ?, version = version + 1 WHERE account_id = ? AND version = ?',
    [encoded, ref.accountId, version]
  );
  return result.affectedRows > 0;
}

/** Unconditional upsert (reconnect). */
export async function forceSaveSession(ref: AccountRef, session: SteamSessionState): Promise<void> {
  const encoded = encodeAccountSession(session, ref.passwordHash, ref.userId);
  await execute(
    `INSERT INTO account_sessions (account_id, session_json, version) VALUES (?, ?, 1)
     ON DUPLICATE KEY UPDATE session_json = VALUES(session_json), version = version + 1`,
    [ref.accountId, encoded]
  );
}
