jest.mock('../src/db/pool', () => ({ queryRows: jest.fn(), execute: jest.fn() }));

import { execute, queryRows } from '../src/db/pool';
import { forceSaveSession, loadSession, saveSessionIfVersion } from '../src/services/sessionStore';
import { encodeAccountSession } from '../src/utils/accountSession';

const ref = { accountId: 7, userId: 3, passwordHash: 'hash' };
const session = { accessToken: 'a' } as never;

beforeEach(() => jest.resetAllMocks());

describe('sessionStore', () => {
  it('saveSessionIfVersion returns false on lost race and filters by version', async () => {
    (execute as jest.Mock).mockResolvedValue({ affectedRows: 0 });
    await expect(saveSessionIfVersion(ref, session, 4)).resolves.toBe(false);
    const [sql, params] = (execute as jest.Mock).mock.calls[0];
    expect(sql).toContain('version = ?');
    expect(params[params.length - 1]).toBe(4);
    expect(params).toContain(7);
  });

  it('saveSessionIfVersion inserts when no row exists', async () => {
    (execute as jest.Mock).mockResolvedValue({ affectedRows: 1 });
    await expect(saveSessionIfVersion(ref, session, 0)).resolves.toBe(true);
    expect((execute as jest.Mock).mock.calls[0][0]).toContain('INSERT IGNORE');
  });

  it('loadSession returns null session and version 0 when missing', async () => {
    (queryRows as jest.Mock).mockResolvedValue([]);
    await expect(loadSession(ref)).resolves.toEqual({ session: null, version: 0 });
  });

  it('loadSession decodes stored session with version', async () => {
    (queryRows as jest.Mock).mockResolvedValue([
      { session_json: encodeAccountSession({ accessToken: 'x' } as never, 'hash', 3), version: 5 }
    ]);
    const loaded = await loadSession(ref);
    expect(loaded.version).toBe(5);
    expect(loaded.session).toMatchObject({ accessToken: 'x' });
  });

  it('forceSaveSession upserts bumping version', async () => {
    (execute as jest.Mock).mockResolvedValue({ affectedRows: 1 });
    await forceSaveSession(ref, session);
    expect((execute as jest.Mock).mock.calls[0][0]).toContain('version = version + 1');
  });
});

describe('sessionStore legacy rows', () => {
  it('falls back to CAS update when insert finds an existing version-0 row', async () => {
    (execute as jest.Mock).mockResolvedValueOnce({ affectedRows: 0 }).mockResolvedValueOnce({ affectedRows: 1 });
    await expect(saveSessionIfVersion(ref, session, 0)).resolves.toBe(true);
    expect((execute as jest.Mock).mock.calls[1][0]).toContain('UPDATE account_sessions');
  });
});
