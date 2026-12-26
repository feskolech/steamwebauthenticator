import type { FastifyReply, FastifyRequest } from 'fastify';
import { classifySteamError } from '../services/sessionHealth';
import { SessionBusyError } from './accountLock';

export type ApiErrorCode =
  | 'STEAM_UNAVAILABLE'
  | 'SESSION_BROKEN'
  | 'SESSION_BUSY'
  | 'QR_EXPIRED'
  | 'QR_INVALID'
  | 'QR_NEEDS_MOBILE_TOKEN'
  | 'STEAM_INVALID_PASSWORD'
  | 'STEAM_RATE_LIMITED'
  | 'STEAM_GUARD_INVALID'
  | 'STEAM_GUARD_UNSUPPORTED'
  | 'CONFIRMATION_GONE'
  | 'INTERNAL';

const STATUS: Record<ApiErrorCode, number> = {
  STEAM_UNAVAILABLE: 502,
  SESSION_BROKEN: 409,
  SESSION_BUSY: 503,
  QR_EXPIRED: 410,
  QR_INVALID: 400,
  QR_NEEDS_MOBILE_TOKEN: 409,
  STEAM_INVALID_PASSWORD: 400,
  STEAM_RATE_LIMITED: 429,
  STEAM_GUARD_INVALID: 400,
  STEAM_GUARD_UNSUPPORTED: 400,
  CONFIRMATION_GONE: 409,
  INTERNAL: 500
};

const DEFAULT_MESSAGE: Record<ApiErrorCode, string> = {
  STEAM_UNAVAILABLE: 'Steam is temporarily unavailable. Please try again.',
  SESSION_BROKEN: 'The Steam session for this account is no longer valid. Reconnect the account.',
  SESSION_BUSY: 'This account is busy. Please try again.',
  QR_EXPIRED: 'The Steam login QR code has expired. Scan a fresh one.',
  QR_INVALID: 'The QR code is not a valid Steam login challenge.',
  QR_NEEDS_MOBILE_TOKEN: 'This session cannot approve QR sign-ins. Sign in with the login and password and approve the request here.',
  STEAM_INVALID_PASSWORD: 'Steam rejected the password.',
  STEAM_RATE_LIMITED: 'Steam is rate limiting login attempts. Please wait and try again.',
  STEAM_GUARD_INVALID: 'Steam rejected the generated Steam Guard code.',
  STEAM_GUARD_UNSUPPORTED: 'This account needs a Steam Guard confirmation type that is not supported.',
  CONFIRMATION_GONE: 'This confirmation was already handled or is no longer available.',
  INTERNAL: 'Unexpected server error.'
};

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;

  constructor(code: ApiErrorCode, message?: string, options?: { cause?: unknown }) {
    super(message || DEFAULT_MESSAGE[code]);
    this.name = 'ApiError';
    this.code = code;
    this.status = STATUS[code];
    if (options && 'cause' in options) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

/** Coded Steam login errors (steamEnrollmentService) keep their code and message. */
const PASSTHROUGH_CODES = new Set<ApiErrorCode>([
  'STEAM_INVALID_PASSWORD',
  'STEAM_RATE_LIMITED',
  'STEAM_GUARD_INVALID',
  'STEAM_GUARD_UNSUPPORTED'
]);

const NETWORK_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'ECONNABORTED', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE']);

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err ?? '');
}

/** True for failures that come from talking to Steam (steam-session eresult/WebAPI status, HTTP client, network, Steam-worded). */
function isSteamError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const e = err as { eresult?: unknown; isAxiosError?: unknown; code?: unknown };
  if (typeof e.eresult === 'number' || e.isAxiosError === true) {
    return true;
  }
  if (typeof e.code === 'string' && NETWORK_CODES.has(e.code)) {
    return true;
  }
  // steam-session's WebApiTransport throws `WebAPI error <status>` with the HTTP status as a numeric code.
  if (typeof e.code === 'number' && e.code >= 500) {
    return true;
  }
  return /steam|^WebAPI error \d+/i.test(messageOf(err));
}

/** Wrap errors raised by the QR approver calls: an unknown/expired QR challenge becomes QR_EXPIRED. */
export function qrApprovalError(err: unknown): unknown {
  if (/FileNotFound|Expired/.test(messageOf(err))) {
    return new ApiError('QR_EXPIRED', undefined, { cause: err });
  }
  return err;
}

export function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) {
    return err;
  }

  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && PASSTHROUGH_CODES.has(code as ApiErrorCode)) {
    return new ApiError(code as ApiErrorCode, messageOf(err), { cause: err });
  }
  if (err instanceof SessionBusyError) {
    return new ApiError('SESSION_BUSY', err.message, { cause: err });
  }

  const message = messageOf(err);
  if (message.includes('not a valid Steam login challenge')) {
    return new ApiError('QR_INVALID', message, { cause: err });
  }
  if (message.includes('A current Steam Mobile session is required')) {
    return new ApiError('QR_NEEDS_MOBILE_TOKEN', message, { cause: err });
  }

  const kind = classifySteamError(err);
  if (kind === 'revoked' || kind === 'no_refresh_token') {
    return new ApiError('SESSION_BROKEN', undefined, { cause: err });
  }
  if (isSteamError(err)) {
    return new ApiError('STEAM_UNAVAILABLE', undefined, { cause: err });
  }
  return new ApiError('INTERNAL', undefined, { cause: err });
}

/**
 * Log-safe view of an error. Never pass raw errors to the logger: pino's err serializer copies enumerable
 * props, and an AxiosError carries config/request/response (access tokens, steamLoginSecure cookies, conf keys).
 */
export function sanitizeErrorForLog(err: unknown): Record<string, unknown> {
  if (!err || typeof err !== 'object') {
    return { message: String(err ?? '') };
  }
  const e = err as { name?: unknown; message?: unknown; code?: unknown; eresult?: unknown; response?: { status?: unknown } };
  const out: Record<string, unknown> = {
    name: typeof e.name === 'string' ? e.name : undefined,
    message: typeof e.message === 'string' ? e.message : undefined
  };
  if (typeof e.code === 'string' || typeof e.code === 'number') out.code = e.code;
  if (typeof e.eresult === 'number') out.eresult = e.eresult;
  const status = e.response && typeof e.response === 'object' ? e.response.status : undefined;
  if (typeof status === 'number') out.status = status;
  return out;
}

/** Maps any error to { code, message } with its HTTP status; logs a sanitized error via the request logger. */
export function sendApiError(request: FastifyRequest, reply: FastifyReply, err: unknown): FastifyReply {
  const apiError = toApiError(err);
  const cause = (apiError as { cause?: unknown }).cause ?? err;
  const logPayload = { code: apiError.code, err: sanitizeErrorForLog(cause) };
  if (apiError.status >= 500) {
    request.log.error(logPayload, 'API request failed');
  } else {
    request.log.warn(logPayload, 'API request rejected');
  }
  return reply.code(apiError.status).send({ code: apiError.code, message: apiError.message });
}
