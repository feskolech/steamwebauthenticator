import { ApiError, qrApprovalError, sendApiError, toApiError, type ApiErrorCode } from '../src/utils/apiErrors';
import { SessionBusyError } from '../src/utils/accountLock';

function steamError(message: string, eresult?: number): Error {
  return Object.assign(new Error(message), eresult === undefined ? {} : { eresult });
}

describe('toApiError', () => {
  const cases: Array<[string, unknown, ApiErrorCode, number]> = [
    ['existing ApiError passes through', new ApiError('QR_EXPIRED', 'gone'), 'QR_EXPIRED', 410],
    [
      'invalid Steam password',
      Object.assign(new Error('Steam rejected the password'), { code: 'STEAM_INVALID_PASSWORD' }),
      'STEAM_INVALID_PASSWORD',
      400
    ],
    [
      'Steam rate limit',
      Object.assign(new Error('Too many attempts'), { code: 'STEAM_RATE_LIMITED' }),
      'STEAM_RATE_LIMITED',
      429
    ],
    ['account lock busy', new SessionBusyError(11), 'SESSION_BUSY', 503],
    ['invalid QR', new Error('The QR code is not a valid Steam login challenge.'), 'QR_INVALID', 400],
    [
      'QR needs mobile token',
      new Error('A current Steam Mobile session is required. Reconnect this account and try again.'),
      'QR_NEEDS_MOBILE_TOKEN',
      409
    ],
    ['transient Steam failure', steamError('Steam request failed: 502', undefined), 'STEAM_UNAVAILABLE', 502],
    ['Steam network error', Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }), 'STEAM_UNAVAILABLE', 502],
    ['Steam eresult failure', steamError('Fail', 2), 'STEAM_UNAVAILABLE', 502],
    ['revoked refresh token', steamError('AccessDenied', 15), 'SESSION_BROKEN', 409],
    [
      'no refresh token',
      new Error('Steam session expired. Open account details and update session.'),
      'SESSION_BROKEN',
      409
    ],
    ['unknown non-Steam error', new TypeError('Cannot read properties of undefined'), 'INTERNAL', 500],
    ['non-error value', 'boom', 'INTERNAL', 500]
  ];

  it.each(cases)('%s', (_label, input, code, status) => {
    const result = toApiError(input);
    expect(result).toBeInstanceOf(ApiError);
    expect(result.code).toBe(code);
    expect(result.status).toBe(status);
  });

  it('does not expose internal error messages', () => {
    expect(toApiError(new TypeError('secret internals')).message).not.toContain('secret internals');
  });
});

describe('qrApprovalError', () => {
  it.each(['FileNotFound', 'Expired'])('maps %s raised inside QR approval to QR_EXPIRED 410', (message) => {
    const result = toApiError(qrApprovalError(steamError(message, 9)));
    expect(result.code).toBe('QR_EXPIRED');
    expect(result.status).toBe(410);
  });

  it('leaves other QR approval errors alone', () => {
    const original = steamError('AccessDenied', 15);
    expect(qrApprovalError(original)).toBe(original);
  });
});

describe('sendApiError', () => {
  function fakeReply() {
    const reply: any = {};
    reply.code = jest.fn(() => reply);
    reply.send = jest.fn(() => reply);
    return reply;
  }

  function fakeRequest() {
    return { log: { error: jest.fn(), warn: jest.fn() } } as any;
  }

  it('logs 5xx with error level and sends { code, message }', () => {
    const request = fakeRequest();
    const reply = fakeReply();
    sendApiError(request, reply, new SessionBusyError(3));
    expect(reply.code).toHaveBeenCalledWith(503);
    expect(reply.send).toHaveBeenCalledWith({ code: 'SESSION_BUSY', message: expect.any(String) });
    expect(request.log.error).toHaveBeenCalledWith(expect.objectContaining({ code: 'SESSION_BUSY' }), expect.any(String));
    expect(request.log.warn).not.toHaveBeenCalled();
  });

  it('logs 4xx with warn level', () => {
    const request = fakeRequest();
    const reply = fakeReply();
    sendApiError(request, reply, new Error('The QR code is not a valid Steam login challenge.'));
    expect(reply.code).toHaveBeenCalledWith(400);
    expect(request.log.warn).toHaveBeenCalledWith(expect.objectContaining({ code: 'QR_INVALID' }), expect.any(String));
    expect(request.log.error).not.toHaveBeenCalled();
  });
});
