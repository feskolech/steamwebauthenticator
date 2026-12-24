jest.mock('../src/db/pool', () => ({
  queryRows: jest.fn(),
  execute: jest.fn(),
  db: {
    getConnection: jest.fn()
  }
}));

jest.mock('../src/middleware/rateLimiters', () => ({
  guardLoginByIp: jest.fn().mockResolvedValue(undefined),
  guardLogin2faByIp: jest.fn().mockResolvedValue(undefined),
  guardRegisterByIp: jest.fn().mockResolvedValue(undefined),
  guardWriteByIp: jest.fn().mockResolvedValue(undefined)
}));

jest.mock('../src/services/accountOrganizationService', () => ({
  listAccountTagsByAccountIds: jest.fn().mockImplementation(async (_userId: number, accountIds: number[]) => {
    const map = new Map<number, Array<{ id: number; name: string; createdAt: Date }>>();
    for (const accountId of accountIds) {
      map.set(accountId, [{ id: 3, name: 'main', createdAt: new Date('2026-06-22T07:00:00Z') }]);
    }
    return map;
  }),
  listFoldersByUser: jest.fn().mockResolvedValue([]),
  listTagsByUser: jest.fn().mockResolvedValue([])
}));

jest.mock('../src/services/steamService', () => {
  const actual = jest.requireActual('../src/services/steamService');
  return {
    ...actual,
    respondToConfirmation: jest.fn(),
    listConfirmations: jest.fn()
  };
});

jest.mock('../src/services/steamSessionManager', () => {
  const actual = jest.requireActual('../src/services/steamSessionManager');
  return {
    ...actual,
    withAccountSession: jest.fn(),
    getSessionHealth: jest.fn()
  };
});

jest.mock('../src/services/steamMobileLogin', () => ({
  loginMobile: jest.fn(),
  loginMobileWithoutPassword: jest.fn()
}));

import { buildApp } from '../src/app';
import { loginMobile, loginMobileWithoutPassword } from '../src/services/steamMobileLogin';
import { execute, queryRows } from '../src/db/pool';
import { env } from '../src/config/env';
import { encryptForUser } from '../src/utils/crypto';
import { signSessionToken } from '../src/utils/jwt';
import jwt from 'jsonwebtoken';
import { listConfirmations, respondToConfirmation } from '../src/services/steamService';
import { getSessionHealth, withAccountSession } from '../src/services/steamSessionManager';
import { decodeAccountSession, encodeAccountSession } from '../src/utils/accountSession';

const USER_ID = 7;
const PASSWORD_HASH = '$2a$10$123456789012345678901u4u56DxsYjQbTkM1Y5AcQq5VULh1l9Km';
const SHARED_SECRET = Buffer.from('steamguard-test-shared-secret').toString('base64');
const IDENTITY_SECRET = Buffer.from('steamguard-test-identity-secret').toString('base64');
const respondToConfirmationMock = respondToConfirmation as jest.MockedFunction<typeof respondToConfirmation>;
const withAccountSessionMock = withAccountSession as jest.MockedFunction<typeof withAccountSession>;
const getSessionHealthMock = getSessionHealth as jest.MockedFunction<typeof getSessionHealth>;
const FIXTURE_MA = {
  account_name: 'main',
  shared_secret: SHARED_SECRET,
  identity_secret: IDENTITY_SECRET,
  steamid: '76561198000000001'
};
let fixtureSession: Record<string, unknown> | null = null;

function sessionCookie(payload: { id: number; email: string; role: 'user' | 'admin' }): string {
  return `sg_token=${signSessionToken(payload)}`;
}

function sensitiveCookie(userId = USER_ID): string {
  const token = jwt.sign(
    {
      id: userId,
      purpose: 'sensitive'
    },
    env.JWT_SECRET,
    {
      algorithm: 'HS256',
      expiresIn: '10m',
      issuer: 'steamguard-web',
      audience: 'steamguard-web-sensitive',
      subject: String(userId)
    }
  );

  return `sg_sensitive=${token}`;
}

async function csrfContext(app: Awaited<ReturnType<typeof buildApp>>) {
  const response = await app.inject({ method: 'GET', url: '/api/auth/csrf' });
  const csrfToken = response.json<{ csrfToken: string }>().csrfToken;
  const csrfCookie = response.cookies.find((cookie) => cookie.name === '_csrf');

  if (!csrfCookie) {
    throw new Error('CSRF cookie was not issued');
  }

  return {
    csrfToken,
    csrfCookie: `_csrf=${csrfCookie.value}`
  };
}

function encryptedMa(accountName = 'main'): string {
  return encryptForUser(
    JSON.stringify({
      account_name: accountName,
      shared_secret: SHARED_SECRET,
      identity_secret: IDENTITY_SECRET,
      steamid: '76561198000000001'
    }),
    PASSWORD_HASH,
    USER_ID
  );
}

function accountRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 11,
    user_id: USER_ID,
    password_hash: PASSWORD_HASH,
    alias: 'Main',
    account_name: 'main',
    steamid: '76561198000000001',
    encrypted_ma: encryptedMa(),
    encrypted_revocation_code: null,
    source: 'mafile',
    auto_confirm: 0,
    auto_confirm_trades: 0,
    auto_confirm_trade_mode: 'all',
    auto_confirm_logins: 0,
    auto_confirm_delay_sec: 0,
    last_code: null,
    last_active: null,
    folder_id: null,
    folder_name: null,
    created_at: new Date('2026-06-22T07:00:00Z'),
    ...overrides
  };
}

describe('account and bot API routes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (queryRows as jest.MockedFunction<typeof queryRows>).mockReset();
    (execute as jest.MockedFunction<typeof execute>).mockReset();
    respondToConfirmationMock.mockReset();
    fixtureSession = null;
    withAccountSessionMock.mockReset();
    withAccountSessionMock.mockImplementation(async (_ref, fn) =>
      fn({ ma: FIXTURE_MA, session: fixtureSession } as never)
    );
    getSessionHealthMock.mockReset();
    getSessionHealthMock.mockResolvedValue({ status: 'ok', canApproveQr: true });
  });

  it('lists owned accounts with organization metadata', async () => {
    const queryRowsMock = queryRows as jest.MockedFunction<typeof queryRows>;
    queryRowsMock.mockImplementation((async (sql: string) => {
      if (sql.includes('FROM users WHERE id')) return [{ id: USER_ID, password_hash: PASSWORD_HASH }];
      return [
      {
        id: 11,
        alias: 'Main',
        account_name: 'main',
        steamid: '76561198000000001',
        source: 'mafile',
        auto_confirm: 0,
        auto_confirm_trades: 1,
        auto_confirm_trade_mode: 'incoming_only',
        auto_confirm_logins: 0,
        auto_confirm_delay_sec: 5,
        last_code: 'ABC12',
        last_active: new Date('2026-06-22T07:00:00Z'),
        folder_id: 2,
        folder_name: 'Farm',
        created_at: new Date('2026-06-21T07:00:00Z'),
        has_recovery_code: 1
      }
      ];
    }) as never);

    const app = await buildApp();
    const response = await app.inject({
      method: 'GET',
      url: '/api/accounts',
      headers: {
        cookie: sessionCookie({ id: USER_ID, email: 'user@example.com', role: 'user' })
      }
    });

    expect(response.statusCode).toBe(200);
    expect(queryRowsMock).toHaveBeenCalledWith(expect.stringContaining('WHERE a.user_id = ?'), [USER_ID]);
    expect(response.json().items[0]).toMatchObject({
      id: 11,
      alias: 'Main',
      accountName: 'main',
      source: 'mafile',
      autoConfirmTrades: true,
      autoConfirmTradeMode: 'incoming_only',
      autoConfirmLogins: false,
      folderName: 'Farm',
      hasRecoveryCode: true,
      tags: [{ id: 3, name: 'main', createdAt: expect.any(String) }]
    });

    await app.close();
  });

  it('accounts list includes sessionHealth', async () => {
    (queryRows as jest.MockedFunction<typeof queryRows>).mockImplementation((async (sql: string) => {
      if (sql.includes('FROM users WHERE id')) return [{ id: USER_ID, password_hash: PASSWORD_HASH }];
      if (sql.includes('FROM user_accounts a')) return [accountRow({ has_recovery_code: 0 })];
      return [];
    }) as never);
    getSessionHealthMock.mockResolvedValue({ status: 'attention', reason: 'client_token', canApproveQr: false });

    const app = await buildApp();
    const response = await app.inject({
      method: 'GET',
      url: '/api/accounts',
      headers: { cookie: sessionCookie({ id: USER_ID, email: 'user@example.com', role: 'user' }) }
    });

    expect(response.statusCode).toBe(200);
    expect(getSessionHealthMock).toHaveBeenCalledWith({ accountId: 11, userId: USER_ID, passwordHash: PASSWORD_HASH });
    expect(response.json().items[0].sessionHealth).toEqual({
      status: 'attention',
      reason: 'client_token',
      canApproveQr: false
    });

    await app.close();
  });

  it('account detail includes sessionHealth', async () => {
    (queryRows as jest.MockedFunction<typeof queryRows>).mockImplementation((async (sql: string) => {
      if (sql.includes('FROM users WHERE id')) return [{ id: USER_ID, password_hash: PASSWORD_HASH }];
      if (sql.includes('FROM user_accounts a')) return [accountRow()];
      return [];
    }) as never);

    const app = await buildApp();
    const response = await app.inject({
      method: 'GET',
      url: '/api/accounts/11',
      headers: { cookie: sessionCookie({ id: USER_ID, email: 'user@example.com', role: 'user' }) }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ id: 11, sessionHealth: { status: 'ok', canApproveQr: true } });

    await app.close();
  });

  it('qr approve on client token returns QR_NEEDS_MOBILE_TOKEN 409', async () => {
    (queryRows as jest.MockedFunction<typeof queryRows>).mockImplementation((async (sql: string) => {
      if (sql.includes('FROM user_accounts a')) return [accountRow()];
      return [];
    }) as never);
    (execute as jest.MockedFunction<typeof execute>).mockResolvedValue({ affectedRows: 1 } as never);
    // No mobile-audience refresh token: a SteamClient/web session cannot approve QR logins.
    fixtureSession = { steamid: '76561198000000001', steamLoginSecure: '76561198000000001||web', sessionid: 'sid' };

    const app = await buildApp();
    const csrf = await csrfContext(app);
    const response = await app.inject({
      method: 'POST',
      url: '/api/steamauth/11/qr-login/approve',
      headers: {
        cookie: `${sessionCookie({ id: USER_ID, email: 'user@example.com', role: 'user' })}; ${sensitiveCookie()}; ${csrf.csrfCookie}`,
        'csrf-token': csrf.csrfToken
      },
      payload: { qrUrl: 'https://s.team/q/1/123456789' }
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'QR_NEEDS_MOBILE_TOKEN' });
    expect(withAccountSessionMock).toHaveBeenCalledWith(
      { accountId: 11, userId: USER_ID, passwordHash: PASSWORD_HASH },
      expect.any(Function),
      { source: 'web' }
    );

    await app.close();
  });

  it('generates live Steam Guard codes for owned accounts', async () => {
    const queryRowsMock = queryRows as jest.MockedFunction<typeof queryRows>;
    queryRowsMock
      .mockResolvedValueOnce([{ id: USER_ID, password_hash: PASSWORD_HASH }] as never)
      .mockResolvedValueOnce([{ id: 11, encrypted_ma: encryptedMa() }] as never);

    const app = await buildApp();
    const response = await app.inject({
      method: 'GET',
      url: '/api/accounts/live-codes',
      headers: {
        cookie: sessionCookie({ id: USER_ID, email: 'user@example.com', role: 'user' })
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      validForSec: expect.any(Number),
      items: [{ accountId: 11, code: expect.any(String) }]
    });
    expect(response.json().items[0].code).toHaveLength(5);

    await app.close();
  });

  it('imports JSON maFile payloads and stores extracted sessions', async () => {
    const queryRowsMock = queryRows as jest.MockedFunction<typeof queryRows>;
    const executeMock = execute as jest.MockedFunction<typeof execute>;
    queryRowsMock.mockResolvedValueOnce([{ id: USER_ID, password_hash: PASSWORD_HASH }] as never);
    executeMock
      .mockResolvedValueOnce({ insertId: 44 } as never)
      .mockResolvedValueOnce({ affectedRows: 1 } as never)
      .mockResolvedValueOnce({ affectedRows: 1 } as never);

    const app = await buildApp();
    const csrf = await csrfContext(app);
    const response = await app.inject({
      method: 'POST',
      url: '/api/accounts/import',
      headers: {
        cookie: `${sessionCookie({ id: USER_ID, email: 'user@example.com', role: 'user' })}; ${csrf.csrfCookie}`,
        'csrf-token': csrf.csrfToken
      },
      payload: {
        alias: 'Imported',
        ma: {
          account_name: 'imported',
          shared_secret: SHARED_SECRET,
          identity_secret: IDENTITY_SECRET,
          Revocation_code: 'R12345',
          Session: {
            SteamID: '76561198000000002',
            SteamLoginSecure: '76561198000000002||token',
            SessionID: 'sessionid',
            AccessToken: 'access-token',
            RefreshToken: 'refresh-token'
          }
        }
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      id: 44,
      alias: 'Imported',
      accountName: 'imported',
      steamid: '76561198000000002',
      source: 'mafile',
      hasRecoveryCode: true
    });
    expect(executeMock).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('INSERT INTO user_accounts'),
      expect.arrayContaining([USER_ID, 'Imported', 'imported', '76561198000000002'])
    );
    expect(executeMock).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('INSERT INTO account_sessions'),
      expect.arrayContaining([44, expect.any(String)])
    );

    await app.close();
  });

  it('updates account alias and separate trade/login auto-confirm settings', async () => {
    const queryRowsMock = queryRows as jest.MockedFunction<typeof queryRows>;
    const executeMock = execute as jest.MockedFunction<typeof execute>;
    queryRowsMock.mockResolvedValueOnce([
      {
        id: 11,
        user_id: USER_ID,
        alias: 'Old',
        account_name: 'main',
        steamid: '76561198000000001',
        encrypted_ma: encryptedMa(),
        encrypted_revocation_code: null,
        source: 'mafile',
        auto_confirm: 0,
        auto_confirm_trades: 0,
        auto_confirm_trade_mode: 'all',
        auto_confirm_logins: 0,
        auto_confirm_delay_sec: 0,
        last_code: null,
        last_active: null,
        folder_id: null,
        folder_name: null,
        created_at: new Date('2026-06-22T07:00:00Z')
      }
    ] as never);
    executeMock.mockResolvedValue({ affectedRows: 1 } as never);

    const app = await buildApp();
    const csrf = await csrfContext(app);
    const response = await app.inject({
      method: 'PATCH',
      url: '/api/accounts/11',
      headers: {
        cookie: `${sessionCookie({ id: USER_ID, email: 'user@example.com', role: 'user' })}; ${csrf.csrfCookie}`,
        'csrf-token': csrf.csrfToken
      },
      payload: {
        alias: 'New Alias',
        autoConfirmTrades: true,
        autoConfirmTradeMode: 'incoming_only',
        autoConfirmLogins: false,
        autoConfirmDelaySec: 120
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ success: true });
    expect(executeMock).toHaveBeenCalledWith(
      expect.stringContaining('auto_confirm_trades = ?'),
      ['New Alias', 1, 'incoming_only', 0, 60, 11, USER_ID]
    );

    await app.close();
  });

  it('serves bot API account list and fresh code routes with ownership checks', async () => {
    const queryRowsMock = queryRows as jest.MockedFunction<typeof queryRows>;
    const executeMock = execute as jest.MockedFunction<typeof execute>;
    queryRowsMock
      .mockResolvedValueOnce([
        {
          id: 11,
          alias: 'Main',
          account_name: 'main',
          steamid: '76561198000000001',
          auto_confirm: 0,
          auto_confirm_trades: 1,
          auto_confirm_trade_mode: 'all',
          auto_confirm_logins: 0,
          auto_confirm_delay_sec: 5,
          last_code: null,
          last_active: null,
          folder_id: null,
          folder_name: null
        }
      ] as never)
      .mockResolvedValueOnce([
        {
          id: 11,
          user_id: USER_ID,
          encrypted_ma: encryptedMa(),
          password_hash: PASSWORD_HASH
        }
      ] as never);
    executeMock.mockResolvedValue({ affectedRows: 1 } as never);

    const app = await buildApp();
    const cookie = sessionCookie({ id: USER_ID, email: 'user@example.com', role: 'user' });

    const accountsResponse = await app.inject({
      method: 'GET',
      url: '/api/user/accounts',
      headers: { cookie }
    });
    expect(accountsResponse.statusCode).toBe(200);
    expect(accountsResponse.json().items[0]).toMatchObject({
      id: 11,
      alias: 'Main',
      autoConfirmTrades: true,
      autoConfirmTradeMode: 'all',
      autoConfirmLogins: false
    });

    const codeResponse = await app.inject({
      method: 'GET',
      url: '/api/account/11/code',
      headers: { cookie }
    });
    expect(codeResponse.statusCode).toBe(200);
    expect(codeResponse.json().code).toHaveLength(5);
    expect(executeMock).toHaveBeenCalledWith(expect.stringContaining('UPDATE user_accounts SET last_code = ?'), [
      expect.any(String),
      11
    ]);

    await app.close();
  });

  it('confirms a trade through the user bot API route using cached nonce', async () => {
    const queryRowsMock = queryRows as jest.MockedFunction<typeof queryRows>;
    const executeMock = execute as jest.MockedFunction<typeof execute>;
    queryRowsMock
      .mockResolvedValueOnce([accountRow()] as never)
      .mockResolvedValueOnce([{ nonce: 'nonce-123' }] as never);
    executeMock.mockResolvedValue({ affectedRows: 1 } as never);
    respondToConfirmationMock.mockResolvedValueOnce(true);

    const app = await buildApp();
    const csrf = await csrfContext(app);
    const response = await app.inject({
      method: 'POST',
      url: '/api/account/11/confirm/trade/offer-1',
      headers: {
        cookie: `${sessionCookie({ id: USER_ID, email: 'user@example.com', role: 'user' })}; ${csrf.csrfCookie}`,
        'csrf-token': csrf.csrfToken
      },
      payload: {}
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ success: true });
    expect(respondToConfirmationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        confirmationId: 'offer-1',
        nonce: 'nonce-123',
        accept: true
      })
    );
    expect(executeMock).toHaveBeenCalledWith(expect.stringContaining("SET status = 'confirmed'"), [11, 'offer-1']);

    await app.close();
  });

  it('rejects user bot API trade confirmation when nonce is unavailable', async () => {
    const queryRowsMock = queryRows as jest.MockedFunction<typeof queryRows>;
    queryRowsMock
      .mockResolvedValueOnce([accountRow()] as never)
      .mockResolvedValueOnce([] as never);

    const app = await buildApp();
    const csrf = await csrfContext(app);
    const response = await app.inject({
      method: 'POST',
      url: '/api/account/11/confirm/trade/offer-1',
      headers: {
        cookie: `${sessionCookie({ id: USER_ID, email: 'user@example.com', role: 'user' })}; ${csrf.csrfCookie}`,
        'csrf-token': csrf.csrfToken
      },
      payload: {}
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ message: 'Missing nonce. Fetch trade queue first.' });
    expect(respondToConfirmationMock).not.toHaveBeenCalled();

    await app.close();
  });

  it('routes user bot API trade confirmation through withAccountSession without writing sessions itself', async () => {
    const queryRowsMock = queryRows as jest.MockedFunction<typeof queryRows>;
    const executeMock = execute as jest.MockedFunction<typeof execute>;
    queryRowsMock
      .mockResolvedValueOnce([accountRow()] as never)
      .mockResolvedValueOnce([{ nonce: 'nonce-123' }] as never);
    executeMock.mockResolvedValue({ affectedRows: 1 } as never);
    respondToConfirmationMock.mockResolvedValueOnce(true);

    const app = await buildApp();
    const csrf = await csrfContext(app);
    const response = await app.inject({
      method: 'POST',
      url: '/api/account/11/confirm/trade/offer-1',
      headers: {
        cookie: `${sessionCookie({ id: USER_ID, email: 'user@example.com', role: 'user' })}; ${csrf.csrfCookie}`,
        'csrf-token': csrf.csrfToken
      },
      payload: {}
    });

    expect(response.statusCode).toBe(200);
    expect(withAccountSessionMock).toHaveBeenCalledWith(
      { accountId: 11, userId: USER_ID, passwordHash: PASSWORD_HASH },
      expect.any(Function),
      { source: 'api' }
    );
    expect(respondToConfirmationMock).toHaveBeenCalledWith(
      expect.objectContaining({ ma: FIXTURE_MA, session: null, confirmationId: 'offer-1', nonce: 'nonce-123' })
    );
    expect(executeMock).toHaveBeenCalledTimes(1);
    expect(executeMock).toHaveBeenCalledWith(expect.stringContaining("SET status = 'confirmed'"), [11, 'offer-1']);
    expect(executeMock).not.toHaveBeenCalledWith(expect.stringContaining('account_sessions'), expect.anything());

    await app.close();
  });

  it('user bot API maps a revoked session to SESSION_BROKEN 409', async () => {
    const queryRowsMock = queryRows as jest.MockedFunction<typeof queryRows>;
    queryRowsMock
      .mockResolvedValueOnce([accountRow()] as never)
      .mockResolvedValueOnce([{ nonce: 'nonce-123' }] as never);
    withAccountSessionMock.mockRejectedValueOnce(Object.assign(new Error('AccessDenied'), { eresult: 15 }));

    const app = await buildApp();
    const csrf = await csrfContext(app);
    const response = await app.inject({
      method: 'POST',
      url: '/api/account/11/confirm/trade/offer-1',
      headers: {
        cookie: `${sessionCookie({ id: USER_ID, email: 'user@example.com', role: 'user' })}; ${csrf.csrfCookie}`,
        'csrf-token': csrf.csrfToken
      },
      payload: {}
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'SESSION_BROKEN' });

    await app.close();
  });

  it('exports decrypted maFile only after sensitive auth', async () => {
    const queryRowsMock = queryRows as jest.MockedFunction<typeof queryRows>;
    queryRowsMock
      .mockResolvedValueOnce([accountRow({ alias: 'Main Account' })] as never)
      .mockResolvedValueOnce([{ id: USER_ID, password_hash: PASSWORD_HASH }] as never);

    const app = await buildApp();
    const response = await app.inject({
      method: 'GET',
      url: '/api/accounts/11/export',
      headers: {
        cookie: `${sessionCookie({ id: USER_ID, email: 'user@example.com', role: 'user' })}; ${sensitiveCookie()}`
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('application/json');
    expect(response.headers['content-disposition']).toContain('Main Account.maFile');
    expect(JSON.parse(response.body)).toMatchObject({
      account_name: 'main',
      shared_secret: SHARED_SECRET,
      identity_secret: IDENTITY_SECRET
    });

    await app.close();
  });

  it('returns decrypted recovery code only after sensitive auth', async () => {
    const queryRowsMock = queryRows as jest.MockedFunction<typeof queryRows>;
    queryRowsMock
      .mockResolvedValueOnce([
        accountRow({
          encrypted_revocation_code: encryptForUser('R12345', PASSWORD_HASH, USER_ID)
        })
      ] as never)
      .mockResolvedValueOnce([{ id: USER_ID, password_hash: PASSWORD_HASH }] as never);

    const app = await buildApp();
    const response = await app.inject({
      method: 'GET',
      url: '/api/accounts/11/recovery-code',
      headers: {
        cookie: `${sessionCookie({ id: USER_ID, email: 'user@example.com', role: 'user' })}; ${sensitiveCookie()}`
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ recoveryCode: 'R12345' });

    await app.close();
  });

  it('stores manually supplied Steam session data and clears stale session warnings', async () => {
    const queryRowsMock = queryRows as jest.MockedFunction<typeof queryRows>;
    const executeMock = execute as jest.MockedFunction<typeof execute>;
    queryRowsMock
      .mockResolvedValueOnce([{ id: USER_ID, password_hash: PASSWORD_HASH }] as never)
      .mockResolvedValueOnce([accountRow()] as never)
      .mockResolvedValueOnce([] as never);
    executeMock.mockResolvedValue({ affectedRows: 1 } as never);

    const app = await buildApp();
    const csrf = await csrfContext(app);
    const response = await app.inject({
      method: 'POST',
      url: '/api/accounts/11/session',
      headers: {
        cookie: `${sessionCookie({ id: USER_ID, email: 'user@example.com', role: 'user' })}; ${sensitiveCookie()}; ${csrf.csrfCookie}`,
        'csrf-token': csrf.csrfToken
      },
      payload: {
        steamid: '76561198000000001',
        steamLoginSecure: '76561198000000001||secure-token',
        sessionid: 'session-id',
        refreshToken: 'refresh-token'
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ success: true });
    expect(executeMock).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('INSERT INTO account_sessions'),
      [11, expect.any(String)]
    );
    expect(executeMock).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('UPDATE account_session_health SET next_poll_at'),
      [expect.any(Date), 11]
    );
    expect(executeMock).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining("type = 'steam_session_expired'"),
      [USER_ID, 11]
    );
    expect(executeMock).toHaveBeenNthCalledWith(
      4,
      expect.stringContaining('session_updated'),
      [USER_ID, 11]
    );

    await app.close();
  });
  it('manual session update keeps refresh token when the body omits it', async () => {
    const queryRowsMock = queryRows as jest.MockedFunction<typeof queryRows>;
    const executeMock = execute as jest.MockedFunction<typeof execute>;
    const stored = encodeAccountSession(
      { steamid: '76561198000000001', steamLoginSecure: 'old', sessionid: 'old', refreshToken: 'stored-refresh' },
      PASSWORD_HASH,
      USER_ID
    );
    queryRowsMock.mockImplementation((async (sql: string) => {
      if (sql.includes('FROM users WHERE id')) return [{ id: USER_ID, password_hash: PASSWORD_HASH }];
      if (sql.includes('FROM user_accounts a')) return [accountRow()];
      if (sql.includes('FROM account_sessions')) return [{ session_json: stored, version: 4 }];
      return [];
    }) as never);
    executeMock.mockResolvedValue({ affectedRows: 1 } as never);

    const app = await buildApp();
    const csrf = await csrfContext(app);
    const response = await app.inject({
      method: 'POST',
      url: '/api/accounts/11/session',
      headers: {
        cookie: `${sessionCookie({ id: USER_ID, email: 'user@example.com', role: 'user' })}; ${sensitiveCookie()}; ${csrf.csrfCookie}`,
        'csrf-token': csrf.csrfToken
      },
      payload: {
        steamid: '76561198000000001',
        steamLoginSecure: '76561198000000001||new-token',
        sessionid: 'new-session'
      }
    });

    expect(response.statusCode).toBe(200);
    const write = executeMock.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO account_sessions'));
    expect(write).toBeDefined();
    const saved = decodeAccountSession((write![1] as unknown[])[1] as string, PASSWORD_HASH, USER_ID);
    expect(saved).toMatchObject({ sessionid: 'new-session', refreshToken: 'stored-refresh', oauthToken: 'new-token' });

    await app.close();
  });

  it('manual session update makes the account due for polling right away', async () => {
    const queryRowsMock = queryRows as jest.MockedFunction<typeof queryRows>;
    const executeMock = execute as jest.MockedFunction<typeof execute>;
    queryRowsMock.mockImplementation((async (sql: string) => {
      if (sql.includes('FROM users WHERE id')) return [{ id: USER_ID, password_hash: PASSWORD_HASH }];
      if (sql.includes('FROM user_accounts a')) return [accountRow()];
      return [];
    }) as never);
    executeMock.mockResolvedValue({ affectedRows: 1 } as never);

    const before = Date.now();
    const app = await buildApp();
    const csrf = await csrfContext(app);
    const response = await app.inject({
      method: 'POST',
      url: '/api/accounts/11/session',
      headers: {
        cookie: `${sessionCookie({ id: USER_ID, email: 'user@example.com', role: 'user' })}; ${sensitiveCookie()}; ${csrf.csrfCookie}`,
        'csrf-token': csrf.csrfToken
      },
      payload: { steamid: '76561198000000001', steamLoginSecure: '76561198000000001||t', sessionid: 's' }
    });

    expect(response.statusCode).toBe(200);
    const sqls = executeMock.mock.calls.map(([sql]) => String(sql));
    const saveIdx = sqls.findIndex((sql) => sql.includes('INSERT INTO account_sessions'));
    const pollIdx = sqls.findIndex((sql) => /UPDATE account_session_health\s+SET next_poll_at/.test(sql));
    expect(pollIdx).toBeGreaterThan(saveIdx);
    const [, params] = executeMock.mock.calls[pollIdx] as [string, unknown[]];
    expect(params[1]).toBe(11);
    expect((params[0] as Date).getTime()).toBeGreaterThanOrEqual(before);
    expect((params[0] as Date).getTime()).toBeLessThanOrEqual(Date.now());

    await app.close();
  });

  it('trade list refresh leaves claimed (processing) rows alone and sweeps stale claims', async () => {
    (queryRows as jest.MockedFunction<typeof queryRows>).mockImplementation((async (sql: string) => {
      if (sql.includes('FROM user_accounts a')) return [accountRow({ telegram_user_id: null })];
      return [];
    }) as never);
    const executeMock = execute as jest.MockedFunction<typeof execute>;
    executeMock.mockResolvedValue({ affectedRows: 0, insertId: 0 } as never);
    (listConfirmations as jest.Mock).mockResolvedValueOnce([
      { id: 'c1', nonce: 'n1', type: 'trade', creatorId: '1', headline: 'Trade', summary: 'Item' }
    ]);

    const app = await buildApp();
    const response = await app.inject({
      method: 'GET',
      url: '/api/steamauth/11/trades',
      headers: { cookie: sessionCookie({ id: USER_ID, email: 'user@example.com', role: 'user' }) }
    });

    expect(response.statusCode).toBe(200);
    expect(executeMock).toHaveBeenCalledWith(
      expect.stringMatching(/SET nonce = \?, headline = \?, summary = \?[\s\S]*AND status <> 'processing'/),
      ['n1', 'Trade', 'Item', 11, 'c1']
    );
    expect(executeMock).toHaveBeenCalledWith(
      expect.stringMatching(/SET status = 'pending'[\s\S]*status = 'processing'[\s\S]*confirmation_id IN/),
      [11, 'trade', 2, 'c1']
    );
    expect(executeMock).toHaveBeenCalledWith(
      expect.stringMatching(/SET status = 'expired'[\s\S]*status = 'processing'[\s\S]*confirmation_id NOT IN/),
      [11, 'trade', 2, 'c1']
    );

    await app.close();
  });

  function reconnectQueryRows() {
    (queryRows as jest.MockedFunction<typeof queryRows>).mockImplementation((async (sql: string) => {
      if (sql.includes('FROM users WHERE id')) return [{ id: USER_ID, password_hash: PASSWORD_HASH }];
      if (sql.includes('SELECT encrypted_ma FROM user_accounts')) return [{ encrypted_ma: encryptedMa() }];
      if (sql.includes('SELECT steamid FROM user_accounts')) return [{ steamid: '76561198000000001' }];
      if (sql.includes('FROM user_accounts a')) return [accountRow()];
      return [];
    }) as never);
    (execute as jest.MockedFunction<typeof execute>).mockResolvedValue({ affectedRows: 1, insertId: 0 } as never);
  }

  const mobileSession = {
    steamid: '76561198000000001',
    steamLoginSecure: '76561198000000001||mobile-access',
    sessionid: 'sid',
    oauthToken: 'mobile-access',
    refreshToken: 'mobile-refresh',
    renewCheckedAt: 1
  };

  it('reconnect calls loginMobile with the Steam password and returns sessionHealth', async () => {
    reconnectQueryRows();
    (loginMobile as jest.Mock).mockResolvedValue(mobileSession);

    const app = await buildApp();
    const csrf = await csrfContext(app);
    const response = await app.inject({
      method: 'POST',
      url: '/api/accounts/11/reconnect',
      headers: {
        cookie: `${sessionCookie({ id: USER_ID, email: 'user@example.com', role: 'user' })}; ${sensitiveCookie()}; ${csrf.csrfCookie}`,
        'csrf-token': csrf.csrfToken
      },
      payload: { password: 'steam-pw', guardCode: 'IGNORED' }
    });

    expect(response.statusCode).toBe(200);
    expect(loginMobile).toHaveBeenCalledWith({ accountName: 'main', password: 'steam-pw', sharedSecret: SHARED_SECRET });
    expect(response.json()).toMatchObject({
      success: true,
      steamid: '76561198000000001',
      sessionHealth: { status: expect.any(String), canApproveQr: expect.any(Boolean) }
    });
    expect(execute).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO account_sessions'), [11, expect.any(String)]);

    await app.close();
  });

  it('reconnect maps an invalid Steam password to a 400 with its code', async () => {
    reconnectQueryRows();
    (loginMobile as jest.Mock).mockRejectedValue(
      Object.assign(new Error('Steam rejected the password'), { code: 'STEAM_INVALID_PASSWORD' })
    );

    const app = await buildApp();
    const csrf = await csrfContext(app);
    const response = await app.inject({
      method: 'POST',
      url: '/api/accounts/11/reconnect',
      headers: {
        cookie: `${sessionCookie({ id: USER_ID, email: 'user@example.com', role: 'user' })}; ${sensitiveCookie()}; ${csrf.csrfCookie}`,
        'csrf-token': csrf.csrfToken
      },
      payload: { password: 'wrong' }
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'STEAM_INVALID_PASSWORD' });

    await app.close();
  });

  it('session upgrade reconnects without a password and returns sessionHealth', async () => {
    reconnectQueryRows();
    (loginMobileWithoutPassword as jest.Mock).mockResolvedValue(mobileSession);

    const app = await buildApp();
    const csrf = await csrfContext(app);
    const response = await app.inject({
      method: 'POST',
      url: '/api/accounts/11/session/upgrade',
      headers: {
        cookie: `${sessionCookie({ id: USER_ID, email: 'user@example.com', role: 'user' })}; ${sensitiveCookie()}; ${csrf.csrfCookie}`,
        'csrf-token': csrf.csrfToken
      }
    });

    expect(response.statusCode).toBe(200);
    expect(loginMobileWithoutPassword).toHaveBeenCalledTimes(1);
    expect(response.json()).toMatchObject({ sessionHealth: { status: expect.any(String) } });

    await app.close();
  });

  it.each(['reconnect', 'session/upgrade'])('%s requires sensitive re-auth', async (path) => {
    reconnectQueryRows();

    const app = await buildApp();
    const csrf = await csrfContext(app);
    const response = await app.inject({
      method: 'POST',
      url: `/api/accounts/11/${path}`,
      headers: {
        cookie: `${sessionCookie({ id: USER_ID, email: 'user@example.com', role: 'user' })}; ${csrf.csrfCookie}`,
        'csrf-token': csrf.csrfToken
      },
      payload: { password: 'steam-pw' }
    });

    expect(response.json()).toMatchObject({ code: 'SENSITIVE_AUTH_REQUIRED' });
    expect(loginMobile).not.toHaveBeenCalled();
    expect(loginMobileWithoutPassword).not.toHaveBeenCalled();

    await app.close();
  });

  it('session upgrade returns 404 for an account the user does not own', async () => {
    (queryRows as jest.MockedFunction<typeof queryRows>).mockImplementation((async (sql: string) => {
      if (sql.includes('FROM users WHERE id')) return [{ id: USER_ID, password_hash: PASSWORD_HASH }];
      return [];
    }) as never);

    const app = await buildApp();
    const csrf = await csrfContext(app);
    const response = await app.inject({
      method: 'POST',
      url: '/api/accounts/99/session/upgrade',
      headers: {
        cookie: `${sessionCookie({ id: USER_ID, email: 'user@example.com', role: 'user' })}; ${sensitiveCookie()}; ${csrf.csrfCookie}`,
        'csrf-token': csrf.csrfToken
      }
    });

    expect(response.statusCode).toBe(404);
    expect(loginMobileWithoutPassword).not.toHaveBeenCalled();

    await app.close();
  });
});
