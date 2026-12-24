import asyncio
import logging
import time
from typing import Any

import aiohttp

from app import config
from app.texts import normalize_lang, t

LANG_TTL_SECONDS = 600


class BackendError(RuntimeError):
    def __init__(self, message: str, status: int | None = None, code: str | None = None) -> None:
        super().__init__(message)
        self.status = status
        self.code = code  # typed backend error code (ApiErrorCode), when the body carried one


_session: aiohttp.ClientSession | None = None
_lang_cache: dict[str, tuple[str, float]] = {}


def get_session() -> aiohttp.ClientSession:
    global _session
    if _session is None or _session.closed:
        # "Approve all" talks to Steam once per request, so it needs more time than a single call.
        _session = aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=90))
    return _session


async def close_session() -> None:
    global _session
    if _session is not None and not _session.closed:
        await _session.close()
    _session = None


def warn_if_legacy_auth() -> None:
    if not config.BOT_API_SECRET:
        logging.warning(
            'BOT_API_SECRET is not set; authenticating to the backend with the legacy '
            'x-telegram-bot-token header. Set BOT_API_SECRET on both the bot and the backend.'
        )


async def call(method: str, path: str, payload: dict[str, Any] | None = None) -> Any:
    headers = {'x-forwarded-proto': 'https'}
    if config.BOT_API_SECRET:
        headers['x-bot-api-secret'] = config.BOT_API_SECRET
    else:
        # Legacy auth for backends without BOT_API_SECRET (see warn_if_legacy_auth).
        headers['x-telegram-bot-token'] = config.BOT_TOKEN

    url = f"{config.BACKEND_URL.rstrip('/')}/api/telegram/bot/{path}"
    async with get_session().request(method, url, json=payload, headers=headers) as response:
        try:
            data = await response.json(content_type=None)
        except (ValueError, aiohttp.ContentTypeError):
            raise BackendError(f'HTTP {response.status}', response.status) from None
        if response.status >= 400:
            body = data if isinstance(data, dict) else {}
            code = body.get('code')
            raise BackendError(
                str(body.get('message') or f'HTTP {response.status}'),
                response.status,
                code if isinstance(code, str) else None,
            )
        return data


def remember_lang(user_id: int, lang: str | None) -> str:
    value = normalize_lang(lang)
    _lang_cache[str(user_id)] = (value, time.monotonic() + LANG_TTL_SECONDS)
    return value


async def user_lang(user_id: int) -> str:
    cached = _lang_cache.get(str(user_id))
    if cached and cached[1] > time.monotonic():
        return cached[0]
    try:
        data = await call('GET', f'profile/{user_id}')
    except Exception:  # noqa: BLE001 - a missing language must never hide the real answer
        return 'en'
    return remember_lang(user_id, data.get('language'))


async def overview(user_id: int) -> dict[str, Any]:
    data = await call('GET', f'overview/{user_id}')
    remember_lang(user_id, data.get('language'))
    return data


async def inbox(user_id: int, account_id: int = 0) -> dict[str, Any]:
    query = f'?accountId={account_id}' if account_id else ''
    return await call('GET', f'inbox/{user_id}{query}')


async def respond(user_id: int, cache_id: int, accept: bool, sure: bool = False) -> dict[str, Any]:
    return await call(
        'POST', 'respond', {'telegramUserId': str(user_id), 'cacheId': cache_id, 'accept': accept, 'sure': sure}
    )


async def confirm_all(user_id: int, account_id: int) -> dict[str, Any]:
    return await call('POST', 'confirm-all', {'telegramUserId': str(user_id), 'accountId': account_id})


async def settings(user_id: int, patch: dict[str, Any] | None = None) -> dict[str, Any]:
    data = await call('PATCH' if patch else 'GET', f'settings/{user_id}', patch)
    remember_lang(user_id, data.get('language'))
    return data


async def patch_account(user_id: int, account_id: int, **patch: Any) -> None:
    await call('PATCH', f'accounts/{account_id}', {'telegramUserId': str(user_id), **patch})


async def qr_start(user_id: int, url: str) -> dict[str, Any]:
    return await call('POST', 'qr-login/start', {'telegramUserId': str(user_id), 'qrUrl': url})


async def qr_approve(user_id: int, request_id: int, account_id: int) -> dict[str, Any]:
    return await call(
        'POST',
        'qr-login/approve',
        {'telegramUserId': str(user_id), 'requestId': request_id, 'accountId': account_id},
    )


CODE_TEXT = {
    'STEAM_UNAVAILABLE': 'steam_unavailable',
    'SESSION_BUSY': 'session_busy',
    'SESSION_BROKEN': 'session_broken',
    'QR_NEEDS_MOBILE_TOKEN': 'session_broken',
    'QR_EXPIRED': 'qr_expired',
    'QR_INVALID': 'qr_invalid',
    'CONFIRMATION_GONE': 'already_handled',
}


def error_text(lang: str | None, err: Exception) -> str:
    if isinstance(err, (aiohttp.ClientError, asyncio.TimeoutError)):
        return t(lang, 'backend_unavailable')
    if isinstance(err, BackendError):
        if err.status == 404 and 'No linked user' in str(err):
            return t(lang, 'not_linked')
        if err.code in CODE_TEXT:
            return t(lang, CODE_TEXT[err.code])
        if err.status is None or err.status >= 500:
            return t(lang, 'backend_unavailable')
    text = str(err)
    return t(lang, 'failed', error=text if len(text) <= 200 else text[:197] + '...')


def log_error(context: str, err: Exception) -> None:
    # Context is a fixed name; never log tokens, secrets or request headers.
    logging.error(
        'Bot handler failed (%s, status=%s, code=%s)',
        context,
        getattr(err, 'status', None),
        getattr(err, 'code', None),
        exc_info=err,
    )
