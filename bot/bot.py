import asyncio
import logging
import os
from typing import Any

import aiohttp
from aiogram import Bot, Dispatcher
from aiogram import F
from aiogram.filters import Command, CommandObject, CommandStart
from aiogram.types import CallbackQuery, InlineKeyboardButton, InlineKeyboardMarkup, Message

try:
    import cv2
    import numpy as np
except ImportError:  # Allows bot command tests to run without optional image wheels.
    cv2 = None
    np = None

logging.basicConfig(level=logging.INFO)

BOT_TOKEN = os.getenv('TELEGRAM_BOT_TOKEN', '')
BACKEND_URL = os.getenv('BACKEND_INTERNAL_URL', 'http://backend:3001')

BOT_ENABLED = bool(BOT_TOKEN) and not BOT_TOKEN.startswith('change_me')
bot = Bot(BOT_TOKEN) if BOT_ENABLED else None
dp = Dispatcher()


TEXT = {
    'en': {
        'login_approved': 'Login approved. Return to SteamGuard Web and wait for auto-login.',
        'login_failed': 'Login failed: {error}',
        'bot_ready': (
            'SteamGuard Bot ready.\n'
            'Commands:\n'
            '/add=<code> - link Telegram to web account\n'
            '/accounts - list Steam accounts\n'
            '/codes - get auth codes\n'
            '/confirm <trade_id> - confirm pending trade\n'
            '/qr <Steam QR link> - approve a Steam login QR\n'
            'You can also send a Steam login QR screenshot\n'
            '/status - bot/backend status'
        ),
        'bot_active': 'SteamGuard Bot is active. Use /accounts, /codes or /add=<code> from web settings.',
        'backend_ok': 'Backend connection: OK',
        'backend_error': 'Backend connection error: {error}',
        'no_accounts': 'No Steam accounts linked.',
        'your_accounts': 'Your Steam accounts:',
        'no_codes': 'No linked accounts or codes unavailable.',
        'current_codes': 'Current Steam codes:',
        'confirm_usage': 'Usage: /confirm <trade_id> OR /confirm <account_id>:<trade_id>',
        'no_pending': 'No pending confirmations.',
        'confirm_not_found': 'Trade confirmation id not found in pending queue.',
        'confirm_sent': 'Trade confirmation sent to Steam successfully.',
        'confirm_failed': 'Confirm failed: {error}',
        'invalid_payload': 'Invalid action payload',
        'done': 'Done',
        'inline_result': 'Telegram inline action: {kind} {decision} (account {account_id}, confirmation {confirmation_id}).',
        'approved': 'approved',
        'rejected': 'rejected',
        'action_failed': 'Action failed: {error}',
        'linked': 'Telegram account linked successfully.',
        'link_failed': 'Link failed: {error}',
        'qr_usage': 'Send a Steam login QR screenshot or use /qr <https://s.team/q/...>.',
        'qr_decoding_failed': 'Could not read a Steam QR code from this image.',
        'qr_choose_account': 'Choose the Steam account that should approve this QR login. The request expires in 2 minutes.',
        'qr_no_accounts': 'No Steam accounts are available to approve this QR login.',
        'qr_approved': 'QR login approved for {account}. {target}',
        'qr_failed': 'QR login failed: {error}',
        'unknown_command': 'Unknown command. Use /accounts, /codes, /confirm, /qr or /add=<code>.',
    },
    'ru': {
        'login_approved': 'Вход подтверждён. Вернитесь в SteamGuard Web и дождитесь автологина.',
        'login_failed': 'Ошибка входа: {error}',
        'bot_ready': (
            'Бот SteamGuard готов.\n'
            'Команды:\n'
            '/add=<code> - привязать Telegram к веб-аккаунту\n'
            '/accounts - список Steam-аккаунтов\n'
            '/codes - получить коды\n'
            '/confirm <trade_id> - подтвердить ожидающий трейд\n'
            '/qr <Steam QR ссылка> - подтвердить QR-вход Steam\n'
            'Также можно отправить скриншот QR входа Steam\n'
            '/status - статус бота/бэкенда'
        ),
        'bot_active': 'Бот SteamGuard активен. Используйте /accounts, /codes или /add=<code> из настроек веба.',
        'backend_ok': 'Соединение с backend: OK',
        'backend_error': 'Ошибка соединения с backend: {error}',
        'no_accounts': 'Steam-аккаунты не привязаны.',
        'your_accounts': 'Ваши Steam-аккаунты:',
        'no_codes': 'Нет привязанных аккаунтов или коды недоступны.',
        'current_codes': 'Текущие Steam-коды:',
        'confirm_usage': 'Использование: /confirm <trade_id> ИЛИ /confirm <account_id>:<trade_id>',
        'no_pending': 'Нет ожидающих подтверждений.',
        'confirm_not_found': 'ID подтверждения трейда не найден в очереди.',
        'confirm_sent': 'Подтверждение трейда отправлено в Steam.',
        'confirm_failed': 'Ошибка подтверждения: {error}',
        'invalid_payload': 'Некорректное действие',
        'done': 'Готово',
        'inline_result': 'Действие в Telegram: {kind} {decision} (аккаунт {account_id}, подтверждение {confirmation_id}).',
        'approved': 'подтверждено',
        'rejected': 'отклонено',
        'action_failed': 'Ошибка действия: {error}',
        'linked': 'Telegram успешно привязан.',
        'link_failed': 'Ошибка привязки: {error}',
        'qr_usage': 'Отправьте скриншот QR входа Steam или используйте /qr <https://s.team/q/...>.',
        'qr_decoding_failed': 'Не удалось распознать Steam QR-код на изображении.',
        'qr_choose_account': 'Выберите Steam-аккаунт, который должен подтвердить этот QR-вход. Запрос истечёт через 2 минуты.',
        'qr_no_accounts': 'Нет Steam-аккаунтов для подтверждения этого QR-входа.',
        'qr_approved': 'QR-вход подтверждён для {account}. {target}',
        'qr_failed': 'Ошибка QR-входа: {error}',
        'unknown_command': 'Неизвестная команда. Используйте /accounts, /codes, /confirm, /qr или /add=<code>.',
    },
}


def normalize_lang(value: str | None) -> str:
    return 'ru' if value == 'ru' else 'en'


def tr(lang: str | None, key: str, **kwargs: Any) -> str:
    template = TEXT[normalize_lang(lang)][key]
    return template.format(**kwargs) if kwargs else template


async def get_user_language(telegram_user_id: int | str) -> str:
    try:
        data = await call_backend('GET', f'/api/telegram/bot/profile/{telegram_user_id}')
        return normalize_lang(data.get('language'))
    except Exception:  # noqa: BLE001
        return 'en'


async def call_backend(method: str, path: str, payload: dict[str, Any] | None = None) -> Any:
    url = f"{BACKEND_URL.rstrip('/')}{path}"
    headers = {
        'x-telegram-bot-token': BOT_TOKEN,
        'x-forwarded-proto': 'https',
    }

    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=20)) as session:
        async with session.request(method, url, json=payload, headers=headers) as response:
            data = await response.json(content_type=None)
            if response.status >= 400:
                message = data.get('message') if isinstance(data, dict) else str(data)
                raise RuntimeError(message)
            return data


def decode_qr_image(raw_image: bytes) -> str | None:
    if cv2 is None or np is None:
        return None
    image = cv2.imdecode(np.frombuffer(raw_image, dtype=np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        return None

    decoded, _points, _straight_qrcode = cv2.QRCodeDetector().detectAndDecode(image)
    return decoded.strip() if decoded else None


async def start_qr_login(message: Message, qr_url: str, lang: str) -> None:
    try:
        result = await call_backend(
            'POST',
            '/api/telegram/bot/qr-login/start',
            {'telegramUserId': str(message.from_user.id), 'qrUrl': qr_url},
        )
        accounts = result.get('accounts', [])
        if not accounts:
            await message.answer(tr(lang, 'qr_no_accounts'))
            return

        request_id = int(result['requestId'])
        keyboard = InlineKeyboardMarkup(
            inline_keyboard=[
                [
                    InlineKeyboardButton(
                        text=str(account['alias']),
                        callback_data=f"sgq:{request_id}:{int(account['id'])}",
                    )
                ]
                for account in accounts
            ]
        )
        await message.answer(tr(result.get('language'), 'qr_choose_account'), reply_markup=keyboard)
    except Exception as err:  # noqa: BLE001
        await message.answer(tr(lang, 'qr_failed', error=err))


@dp.message(CommandStart(deep_link=True))
async def start_with_param(message: Message) -> None:
    text = message.text or ''
    parts = text.split(maxsplit=1)
    arg = parts[1] if len(parts) > 1 else ''

    if arg.startswith('login_'):
        code = arg.replace('login_', '', 1)
        try:
            response = await call_backend(
                'POST',
                '/api/telegram/bot/oauth',
                {
                    'code': code,
                    'telegramUserId': str(message.from_user.id),
                    'username': message.from_user.username,
                },
            )
            await message.answer(tr(response.get('language'), 'login_approved'))
        except Exception as err:  # noqa: BLE001
            await message.answer(tr('en', 'login_failed', error=err))
        return

    await message.answer(tr(await get_user_language(message.from_user.id), 'bot_ready'))


@dp.message(CommandStart())
async def start_plain(message: Message) -> None:
    await message.answer(tr(await get_user_language(message.from_user.id), 'bot_ready'))


@dp.message(Command('status'))
async def status(message: Message) -> None:
    lang = await get_user_language(message.from_user.id)
    try:
        await call_backend('GET', f'/api/telegram/bot/accounts/{message.from_user.id}')
        await message.answer(tr(lang, 'backend_ok'))
    except Exception as err:  # noqa: BLE001
        await message.answer(tr(lang, 'backend_error', error=err))


@dp.message(Command('accounts'))
async def accounts(message: Message) -> None:
    lang = await get_user_language(message.from_user.id)
    try:
        data = await call_backend('GET', f'/api/telegram/bot/accounts/{message.from_user.id}')
        items = data.get('items', [])
        if not items:
            await message.answer(tr(lang, 'no_accounts'))
            return

        lines = [tr(lang, 'your_accounts')]
        for item in items:
            lines.append(f"- [{item['id']}] {item['alias']} ({item.get('steamid') or 'no steamid'})")

        await message.answer('\n'.join(lines))
    except Exception as err:  # noqa: BLE001
        await message.answer(tr(lang, 'backend_error', error=err))


@dp.message(Command('codes'))
async def codes(message: Message) -> None:
    lang = await get_user_language(message.from_user.id)
    try:
        data = await call_backend('GET', f'/api/telegram/bot/codes/{message.from_user.id}')
        items = data.get('items', [])
        if not items:
            await message.answer(tr(lang, 'no_codes'))
            return

        lines = [tr(lang, 'current_codes')]
        for item in items:
            lines.append(f"- {item['alias']}: `{item['code']}`")

        await message.answer('\n'.join(lines), parse_mode='Markdown')
    except Exception as err:  # noqa: BLE001
        await message.answer(tr(lang, 'backend_error', error=err))


@dp.message(Command('confirm'))
async def confirm(message: Message) -> None:
    lang = await get_user_language(message.from_user.id)
    text = message.text or ''
    parts = text.split(maxsplit=1)
    if len(parts) < 2:
        await message.answer(tr(lang, 'confirm_usage'))
        return

    identifier = parts[1].strip()

    try:
        pending = await call_backend('GET', f'/api/telegram/bot/confirms/{message.from_user.id}')
        items = pending.get('items', [])
        if not items:
            await message.answer(tr(lang, 'no_pending'))
            return

        chosen = None

        if ':' in identifier:
            left, right = identifier.split(':', 1)
            for item in items:
                if str(item['account_id']) == left and str(item['confirmation_id']) == right:
                    chosen = item
                    break
        else:
            for item in items:
                if str(item['confirmation_id']) == identifier:
                    chosen = item
                    break

        if not chosen:
            await message.answer(tr(lang, 'confirm_not_found'))
            return

        await call_backend(
            'POST',
            '/api/telegram/bot/confirm',
            {
                'telegramUserId': str(message.from_user.id),
                'accountId': int(chosen['account_id']),
                'confirmationId': str(chosen['confirmation_id']),
                'nonce': chosen.get('nonce'),
            },
        )

        await message.answer(tr(lang, 'confirm_sent'))
    except Exception as err:  # noqa: BLE001
        await message.answer(tr(lang, 'confirm_failed', error=err))


@dp.message(Command('qr'))
async def qr_command(message: Message, command: CommandObject) -> None:
    lang = await get_user_language(message.from_user.id)
    qr_url = (command.args or '').strip()
    if not qr_url:
        await message.answer(tr(lang, 'qr_usage'))
        return
    await start_qr_login(message, qr_url, lang)


@dp.message(F.photo)
async def qr_photo(message: Message) -> None:
    lang = await get_user_language(message.from_user.id)
    if bot is None or not message.photo:
        await message.answer(tr(lang, 'qr_decoding_failed'))
        return

    try:
        photo = message.photo[-1]
        file = await bot.get_file(photo.file_id)
        content = await bot.download_file(file.file_path)
        qr_url = decode_qr_image(content.read())
    except Exception:  # noqa: BLE001
        qr_url = None

    if not qr_url:
        await message.answer(tr(lang, 'qr_decoding_failed'))
        return

    await start_qr_login(message, qr_url, lang)


@dp.callback_query(F.data.startswith('sgq:'))
async def qr_login_decision(callback: CallbackQuery) -> None:
    lang = await get_user_language(callback.from_user.id)
    parts = (callback.data or '').split(':')
    if len(parts) != 3 or not parts[1].isdigit() or not parts[2].isdigit():
        await callback.answer(tr(lang, 'invalid_payload'), show_alert=True)
        return

    try:
        result = await call_backend(
            'POST',
            '/api/telegram/bot/qr-login/approve',
            {
                'telegramUserId': str(callback.from_user.id),
                'requestId': int(parts[1]),
                'accountId': int(parts[2]),
            },
        )
        await callback.answer(tr(lang, 'done'))
        if callback.message is not None:
            await callback.message.edit_reply_markup(reply_markup=None)
            target = ' | '.join(str(item) for item in [result.get('device'), result.get('ip'), result.get('location')] if item)
            await callback.message.answer(
                tr(result.get('language'), 'qr_approved', account=result.get('accountAlias', 'Steam'), target=target or 'OK')
            )
    except Exception as err:  # noqa: BLE001
        await callback.answer(tr(lang, 'qr_failed', error=err), show_alert=True)


@dp.callback_query(F.data.startswith('sgl:'))
async def inline_login_decision(callback: CallbackQuery) -> None:
    lang = await get_user_language(callback.from_user.id)
    data = callback.data or ''
    if not data.startswith('sgl:'):
        await callback.answer()
        return

    parts = data.split(':', 2)
    if len(parts) != 3:
        await callback.answer(tr(lang, 'invalid_payload'), show_alert=True)
        return

    action, cache_id_raw = parts[1], parts[2]
    if action not in ('a', 'r') or not cache_id_raw.isdigit():
        await callback.answer(tr(lang, 'invalid_payload'), show_alert=True)
        return

    accept = action == 'a'

    try:
        result = await call_backend(
            'POST',
            '/api/telegram/bot/respond',
            {
                'telegramUserId': str(callback.from_user.id),
                'cacheId': int(cache_id_raw),
                'accept': accept,
            },
        )

        await callback.answer(tr(lang, 'done'))

        if callback.message is not None:
            try:
                await callback.message.edit_reply_markup(reply_markup=None)
            except Exception:  # noqa: BLE001
                pass

            result_lang = normalize_lang(result.get('language'))
            decision = tr(result_lang, 'approved' if accept else 'rejected')
            kind = str(result.get('kind', 'confirmation'))
            account_id = result.get('accountId')
            conf_id = result.get('confirmationId')
            await callback.message.answer(
                tr(
                    result_lang,
                    'inline_result',
                    kind=kind,
                    decision=decision,
                    account_id=account_id,
                    confirmation_id=conf_id,
                )
            )
    except Exception as err:  # noqa: BLE001
        await callback.answer(tr(lang, 'action_failed', error=err), show_alert=True)


@dp.message()
async def fallback(message: Message) -> None:
    lang = await get_user_language(message.from_user.id)
    text = (message.text or '').strip()

    if text.startswith('/add='):
        code = text.split('=', 1)[1]
        try:
            response = await call_backend(
                'POST',
                '/api/telegram/bot/link',
                {
                    'code': code,
                    'telegramUserId': str(message.from_user.id),
                    'username': message.from_user.username,
                },
            )
            await message.answer(tr(response.get('language'), 'linked'))
        except Exception as err:  # noqa: BLE001
            await message.answer(tr(lang, 'link_failed', error=err))
        return

    if text.startswith('/add '):
        code = text.split(maxsplit=1)[1].strip()
        try:
            response = await call_backend(
                'POST',
                '/api/telegram/bot/link',
                {
                    'code': code,
                    'telegramUserId': str(message.from_user.id),
                    'username': message.from_user.username,
                },
            )
            await message.answer(tr(response.get('language'), 'linked'))
        except Exception as err:  # noqa: BLE001
            await message.answer(tr(lang, 'link_failed', error=err))
        return

    await message.answer(tr(lang, 'unknown_command'))


async def main() -> None:
    if not BOT_ENABLED or bot is None:
        logging.warning('Telegram bot disabled: set a real TELEGRAM_BOT_TOKEN to enable polling')
        while True:
            await asyncio.sleep(3600)

    await dp.start_polling(bot)


if __name__ == '__main__':
    asyncio.run(main())
