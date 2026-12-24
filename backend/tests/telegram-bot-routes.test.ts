jest.mock('../src/db/pool', () => ({
  queryRows: jest.fn(),
  execute: jest.fn(),
  db: {
    getConnection: jest.fn()
  }
}));

jest.mock('../src/config/env', () => {
  const actual = jest.requireActual('../src/config/env');
  return {
    ...actual,
    env: {
      ...actual.env,
      TELEGRAM_BOT_TOKEN: 'test-bot-token'
    }
  };
});

jest.mock('../src/services/steamService', () => {
  const actual = jest.requireActual('../src/services/steamService');
  return {
    ...actual,
    respondToConfirmation: jest.fn()
  };
});

jest.mock('../src/services/steamSessionManager', () => {
  const actual = jest.requireActual('../src/services/steamSessionManager');
  return {
    ...actual,
    withAccountSession: jest.fn()
  };
});

jest.mock('../src/services/wsHub', () => ({
  wsHub: {
    sendToUser: jest.fn()
  }
}));

import { buildApp } from '../src/app';
import { env } from '../src/config/env';
import { execute, queryRows } from '../src/db/pool';
import { encryptForUser } from '../src/utils/crypto';
import { respondToConfirmation } from '../src/services/steamService';
import { withAccountSession } from '../src/services/steamSessionManager';
import { wsHub } from '../src/services/wsHub';

const USER_ID = 7;
const PASSWORD_HASH = '$2a$10$123456789012345678901u4u56DxsYjQbTkM1Y5AcQq5VULh1l9Km';
const SHARED_SECRET = Buffer.from('steamguard-test-shared-secret').toString('base64');
const IDENTITY_SECRET = Buffer.from('steamguard-test-identity-secret').toString('base64');

const queryRowsMock = queryRows as jest.MockedFunction<typeof queryRows>;
const executeMock = execute as jest.MockedFunction<typeof execute>;
const respondMock = respondToConfirmation as jest.MockedFunction<typeof respondToConfirmation>;
const withAccountSessionMock = withAccountSession as jest.MockedFunction<typeof withAccountSession>;
const FIXTURE_CTX = {
  ma: {
    account_name: 'main',
    shared_secret: SHARED_SECRET,
    identity_secret: IDENTITY_SECRET,
    steamid: '76561198000000001'
  },
  session: null
} as never;
const wsHubMock = wsHub.sendToUser as jest.MockedFunction<typeof wsHub.sendToUser>;

function botHeaders() {
  return { 'x-telegram-bot-token': env.TELEGRAM_BOT_TOKEN };
}

function encryptedMa(): string {
  return encryptForUser(
    JSON.stringify({
      account_name: 'main',
      shared_secret: SHARED_SECRET,
      identity_secret: IDENTITY_SECRET,
      steamid: '76561198000000001'
    }),
    PASSWORD_HASH,
    USER_ID
  );
}

describe('telegram bot internal API routes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    queryRowsMock.mockReset();
    executeMock.mockReset();
    respondMock.mockReset();
    withAccountSessionMock.mockReset();
    withAccountSessionMock.mockImplementation(async (_ref, fn) => fn(FIXTURE_CTX));
  });

  it('links Telegram users with valid /add codes', async () => {
    queryRowsMock
      .mockResolvedValueOnce([{ id: 99, user_id: USER_ID }] as never)
      .mockResolvedValueOnce([{ language: 'ru' }] as never);
    executeMock.mockResolvedValue({ affectedRows: 1 } as never);

    const app = await buildApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/telegram/bot/link',
      headers: botHeaders(),
      payload: { code: 'LINK42', telegramUserId: '12345', username: 'tester' }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ success: true, userId: USER_ID, language: 'ru' });
    expect(executeMock).toHaveBeenNthCalledWith(1, expect.stringContaining('UPDATE users SET telegram_user_id'), [
      '12345',
      'tester',
      USER_ID
    ]);
    expect(executeMock).toHaveBeenNthCalledWith(2, expect.stringContaining('UPDATE telegram_link_codes'), [99]);

    await app.close();
  });

  it('approves Telegram OAuth deep-link codes', async () => {
    executeMock.mockResolvedValueOnce({ affectedRows: 1 } as never);
    queryRowsMock.mockResolvedValueOnce([{ language: 'en' }] as never);

    const app = await buildApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/telegram/bot/oauth',
      headers: botHeaders(),
      payload: { code: 'LOGIN42', telegramUserId: '12345', username: 'tester' }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ success: true, language: 'en' });
    expect(executeMock).toHaveBeenCalledWith(expect.stringContaining('UPDATE telegram_oauth_codes'), [
      '12345',
      'tester',
      'LOGIN42'
    ]);

    await app.close();
  });

  it('returns account lists for linked Telegram users', async () => {
    queryRowsMock
      .mockResolvedValueOnce([{ id: USER_ID }] as never)
      .mockResolvedValueOnce([{ id: 11, alias: 'main', account_name: 'main', steamid: '76561198000000001' }] as never);

    const app = await buildApp();
    const response = await app.inject({
      method: 'GET',
      url: '/api/telegram/bot/accounts/12345',
      headers: botHeaders()
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().items[0]).toMatchObject({ id: 11, alias: 'main' });

    await app.close();
  });

  it('generates Steam Guard codes for linked Telegram users', async () => {
    queryRowsMock
      .mockResolvedValueOnce([{ id: USER_ID, password_hash: PASSWORD_HASH }] as never)
      .mockResolvedValueOnce([{ id: 11, alias: 'main', encrypted_ma: encryptedMa() }] as never);

    const app = await buildApp();
    const response = await app.inject({
      method: 'GET',
      url: '/api/telegram/bot/codes/12345',
      headers: botHeaders()
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().items[0]).toMatchObject({ accountId: 11, alias: 'main', code: expect.any(String) });
    expect(response.json().items[0].code).toHaveLength(5);

    await app.close();
  });

  it('lists pending confirmations for linked Telegram users', async () => {
    queryRowsMock
      .mockResolvedValueOnce([{ id: USER_ID }] as never)
      .mockResolvedValueOnce([
        {
          account_id: 11,
          alias: 'main',
          confirmation_id: '9001',
          nonce: 'nonce-1',
          kind: 'trade',
          headline: 'Selling item',
          summary: 'MP9',
          status: 'pending'
        }
      ] as never);

    const app = await buildApp();
    const response = await app.inject({
      method: 'GET',
      url: '/api/telegram/bot/confirms/12345',
      headers: botHeaders()
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().items[0]).toMatchObject({ account_id: 11, confirmation_id: '9001' });

    await app.close();
  });

  it('confirms trade ids from /confirm and marks cache confirmed', async () => {
    queryRowsMock
      .mockResolvedValueOnce([{ id: USER_ID, password_hash: PASSWORD_HASH, language: 'en' }] as never)
      .mockResolvedValueOnce([{ id: 11 }] as never)
      .mockResolvedValueOnce([{ nonce: 'nonce-1' }] as never);
    executeMock.mockResolvedValue({ affectedRows: 1 } as never);
    respondMock.mockResolvedValueOnce(true);

    const app = await buildApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/telegram/bot/confirm',
      headers: botHeaders(),
      payload: {
        telegramUserId: '12345',
        accountId: 11,
        confirmationId: '9001'
      }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ success: true, language: 'en' });
    expect(withAccountSessionMock).toHaveBeenCalledWith(
      { accountId: 11, userId: USER_ID, passwordHash: PASSWORD_HASH },
      expect.any(Function),
      { source: 'bot' }
    );
    expect(respondMock).toHaveBeenCalledWith(
      expect.objectContaining({ confirmationId: '9001', nonce: 'nonce-1', accept: true })
    );
    expect(executeMock).toHaveBeenCalledWith(
      expect.stringContaining("SET status = 'confirmed'"),
      [11, '9001']
    );

    await app.close();
  });

  it('responds to inline confirmations and emits user events', async () => {
    queryRowsMock
      .mockResolvedValueOnce([{ id: USER_ID, password_hash: PASSWORD_HASH, language: 'ru' }] as never)
      .mockResolvedValueOnce([
        {
          account_id: 11,
          confirmation_id: 'auth:1',
          nonce: 'nonce-1',
          kind: 'login',
          status: 'pending'
        }
      ] as never);
    executeMock.mockResolvedValue({ affectedRows: 1 } as never);
    respondMock.mockResolvedValueOnce(true);

    const app = await buildApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/telegram/bot/respond',
      headers: botHeaders(),
      payload: { telegramUserId: '12345', cacheId: 44, accept: false }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      success: true,
      kind: 'login',
      accountId: 11,
      confirmationId: 'auth:1',
      status: 'rejected',
      language: 'ru'
    });
    expect(respondMock).toHaveBeenCalledWith(
      expect.objectContaining({ confirmationId: 'auth:1', nonce: 'nonce-1', accept: false })
    );
    expect(executeMock).toHaveBeenNthCalledWith(1, expect.stringContaining("SET status = 'processing'"), [44]);
    expect(executeMock).toHaveBeenCalledWith(expect.stringContaining('UPDATE confirmations_cache SET status = ?'), [
      'rejected',
      44
    ]);
    expect(wsHubMock).toHaveBeenCalledWith(USER_ID, 'login:rejected', {
      accountId: 11,
      confirmationId: 'auth:1'
    });

    await app.close();
  });

  function respondQueryRows() {
    queryRowsMock.mockImplementation((async (sql: string) => {
      if (sql.includes('FROM users WHERE telegram_user_id')) {
        return [{ id: USER_ID, password_hash: PASSWORD_HASH, language: 'en' }];
      }
      if (sql.includes('FROM confirmations_cache c')) {
        return [{ account_id: 11, confirmation_id: '9001', nonce: 'nonce-1', kind: 'trade', status: 'pending' }];
      }
      return [];
    }) as never);
  }

  it('respond claims row once: parallel callbacks reach Steam once, the loser gets CONFIRMATION_GONE', async () => {
    respondQueryRows();
    let claimed = false;
    executeMock.mockImplementation((async (sql: string) => {
      if (sql.includes("SET status = 'processing'")) {
        const affectedRows = claimed ? 0 : 1;
        claimed = true;
        return { affectedRows };
      }
      return { affectedRows: 1 };
    }) as never);
    respondMock.mockResolvedValue(true);

    const app = await buildApp();
    const payload = { telegramUserId: '12345', cacheId: 44, accept: true };
    const [first, second] = await Promise.all([
      app.inject({ method: 'POST', url: '/api/telegram/bot/respond', headers: botHeaders(), payload }),
      app.inject({ method: 'POST', url: '/api/telegram/bot/respond', headers: botHeaders(), payload })
    ]);

    expect(respondMock).toHaveBeenCalledTimes(1);
    const statuses = [first.statusCode, second.statusCode].sort();
    expect(statuses).toEqual([200, 409]);
    const loser = first.statusCode === 409 ? first : second;
    expect(loser.json()).toMatchObject({ code: 'CONFIRMATION_GONE' });

    await app.close();
  });

  it('respond resets the claim to pending when Steam fails', async () => {
    respondQueryRows();
    executeMock.mockResolvedValue({ affectedRows: 1 } as never);
    respondMock.mockRejectedValueOnce(Object.assign(new Error('Steam request failed'), { code: 'ECONNRESET' }));

    const app = await buildApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/telegram/bot/respond',
      headers: botHeaders(),
      payload: { telegramUserId: '12345', cacheId: 44, accept: true }
    });

    expect(response.statusCode).toBe(502);
    expect(response.json()).toMatchObject({ code: 'STEAM_UNAVAILABLE' });
    expect(executeMock).toHaveBeenCalledWith(
      expect.stringContaining("SET status = 'pending'"),
      [44]
    );

    await app.close();
  });

  it('respond still answers 400 when Steam declines and releasing the claim fails', async () => {
    respondQueryRows();
    executeMock.mockImplementation((async (sql: string) => {
      if (sql.includes("SET status = 'pending'")) throw new Error('db down');
      return { affectedRows: 1 };
    }) as never);
    respondMock.mockResolvedValueOnce(false);

    const app = await buildApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/telegram/bot/respond',
      headers: botHeaders(),
      payload: { telegramUserId: '12345', cacheId: 44, accept: true }
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ message: 'Steam confirmation failed' });
    expect(executeMock).toHaveBeenCalledWith(expect.stringContaining("SET status = 'pending'"), [44]);

    await app.close();
  });

  it('codes skips broken account and still returns the other codes', async () => {
    queryRowsMock
      .mockResolvedValueOnce([{ id: USER_ID, password_hash: PASSWORD_HASH }] as never)
      .mockResolvedValueOnce([
        { id: 10, alias: 'broken', encrypted_ma: 'not-a-valid-ciphertext' },
        { id: 11, alias: 'main', encrypted_ma: encryptedMa() }
      ] as never);

    const app = await buildApp();
    const response = await app.inject({
      method: 'GET',
      url: '/api/telegram/bot/codes/12345',
      headers: botHeaders()
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().items).toHaveLength(1);
    expect(response.json().items[0]).toMatchObject({ accountId: 11, alias: 'main', code: expect.any(String) });

    await app.close();
  });
});

describe('bot API dedicated secret', () => {
  const SECRET = 'bot-api-secret-value-123';
  const envMut = env as { BOT_API_SECRET: string };
  let original: string;

  beforeEach(() => {
    jest.clearAllMocks();
    queryRowsMock.mockReset();
    original = envMut.BOT_API_SECRET;
    queryRowsMock.mockResolvedValue([{ language: 'en' }] as never);
  });

  afterEach(() => {
    envMut.BOT_API_SECRET = original;
  });

  function get(headers: Record<string, string>) {
    return buildApp().then(async (app) => {
      const response = await app.inject({ method: 'GET', url: '/api/telegram/bot/profile/12345', headers });
      await app.close();
      return response;
    });
  }

  it('accepts the correct secret', async () => {
    envMut.BOT_API_SECRET = SECRET;
    const response = await get({ 'x-bot-api-secret': SECRET });
    expect(response.statusCode).toBe(200);
  });

  it('rejects a wrong secret of the same length', async () => {
    envMut.BOT_API_SECRET = SECRET;
    const response = await get({ 'x-bot-api-secret': 'x'.repeat(SECRET.length) });
    expect(response.statusCode).toBe(401);
  });

  it('rejects a secret of different length without throwing', async () => {
    envMut.BOT_API_SECRET = SECRET;
    const response = await get({ 'x-bot-api-secret': 'short' });
    expect(response.statusCode).toBe(401);
  });

  it('does not accept the legacy token when a secret is configured', async () => {
    envMut.BOT_API_SECRET = SECRET;
    const response = await get(botHeaders());
    expect(response.statusCode).toBe(401);
  });

  it('returns 404 for any request carrying x-forwarded-for', async () => {
    envMut.BOT_API_SECRET = SECRET;
    const response = await get({ 'x-bot-api-secret': SECRET, 'x-forwarded-for': '1.2.3.4' });
    expect(response.statusCode).toBe(404);
  });

  it('falls back to the legacy token header when the secret is empty', async () => {
    envMut.BOT_API_SECRET = '';
    const response = await get(botHeaders());
    expect(response.statusCode).toBe(200);
  });

  it('compares the legacy token timing-safely', async () => {
    envMut.BOT_API_SECRET = '';
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const nodeCrypto = require('node:crypto');
    const spy = jest.spyOn(nodeCrypto, 'timingSafeEqual');
    try {
      const wrong = await get({ 'x-telegram-bot-token': 'x'.repeat(env.TELEGRAM_BOT_TOKEN.length) });
      expect(wrong.statusCode).toBe(401);
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('warns about legacy auth once at startup, not on a request', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Fastify = require('fastify');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Writable } = require('node:stream');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const botRoutes = require('../src/routes/bot').default;
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _enc: string, cb: () => void) {
        lines.push(chunk.toString());
        cb();
      }
    });

    envMut.BOT_API_SECRET = '';
    const app = Fastify({ logger: { level: 'warn', stream } });
    await app.register(botRoutes);
    await app.ready();
    const legacyWarnings = () => lines.filter((l) => /BOT_API_SECRET is not set/.test(l));
    expect(legacyWarnings()).toHaveLength(1);
    expect(lines.join('')).not.toContain(env.TELEGRAM_BOT_TOKEN);
    await app.close();

    lines.length = 0;
    envMut.BOT_API_SECRET = SECRET;
    const secured = Fastify({ logger: { level: 'warn', stream } });
    await secured.register(botRoutes);
    await secured.ready();
    expect(legacyWarnings()).toHaveLength(0);
    await secured.close();
  });
});
