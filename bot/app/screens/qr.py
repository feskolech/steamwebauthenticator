import asyncio
import re

from aiogram import Bot, F, Router
from aiogram.filters import Command, CommandObject
from aiogram.types import CallbackQuery, Message

from app import api, ui
from app.keyboards import back_kb, qr_kb
from app.texts import t

try:
    import cv2
    import numpy as np
except ImportError:  # Allows tests to run without the optional image wheels.
    cv2 = None
    np = None

router = Router()

QR_LINK = re.compile(r'(?:https://)?s\.team/q/\d+/\d+', re.IGNORECASE)


def decode_qr_image(raw_image: bytes) -> str | None:
    if cv2 is None or np is None:
        return None
    image = cv2.imdecode(np.frombuffer(raw_image, dtype=np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        return None
    decoded, _points, _straight = cv2.QRCodeDetector().detectAndDecode(image)
    return decoded.strip() if decoded else None


def find_link(text: str | None) -> str | None:
    match = QR_LINK.search(text or '')
    if not match:
        return None
    return 'https://' + re.sub(r'^https://', '', match.group(0), flags=re.IGNORECASE)


async def choose_account(message: Message, url: str) -> None:
    try:
        result = await api.qr_start(message.from_user.id, url)
    except Exception as err:  # noqa: BLE001
        await ui.report(message, 'qr start', err)
        return
    lang = api.remember_lang(message.from_user.id, result.get('language'))
    accounts = result.get('accounts', [])
    if not accounts:
        await message.answer(t(lang, 'no_accounts'), reply_markup=back_kb(lang))
        return
    await message.answer(t(lang, 'qr_choose'), reply_markup=qr_kb(lang, int(result['requestId']), accounts))


@router.message(Command('qr'))
async def qr_command(message: Message, command: CommandObject) -> None:
    url = find_link(command.args)
    if url:
        await choose_account(message, url)
        return
    lang = await api.user_lang(message.from_user.id)
    await message.answer(t(lang, 'qr_help'), reply_markup=back_kb(lang), parse_mode='HTML')


@router.callback_query(F.data == 'm:qr')
async def qr_button(callback: CallbackQuery) -> None:
    await callback.answer()
    lang = await api.user_lang(callback.from_user.id)
    await ui.show(callback, t(lang, 'qr_help'), back_kb(lang))


@router.message(F.photo | F.document.mime_type.startswith('image/'))
async def qr_photo(message: Message, bot: Bot) -> None:
    url = None
    try:
        # A screenshot sent "as a file" is a document, and it is the sharper of the two.
        content = await bot.download(message.photo[-1] if message.photo else message.document)
        url = find_link(await asyncio.to_thread(decode_qr_image, content.read()))
    except Exception as err:  # noqa: BLE001
        api.log_error('qr image', err)
    if url:
        await choose_account(message, url)
        return
    await message.answer(t(await api.user_lang(message.from_user.id), 'qr_not_found'))


@router.message(F.text.regexp(QR_LINK, mode='search'))
async def qr_link(message: Message) -> None:
    await choose_account(message, find_link(message.text) or '')


@router.callback_query(F.data == 'qx')
async def qr_unavailable(callback: CallbackQuery) -> None:
    await callback.answer(t(await api.user_lang(callback.from_user.id), 'qr_unavailable'), show_alert=True)


@router.callback_query(F.data.regexp(r'^q:\d+:\d+$'))
async def qr_approve(callback: CallbackQuery) -> None:
    lang = await api.user_lang(callback.from_user.id)
    await callback.answer(t(lang, 'sending'))
    await ui.set_buttons(callback, None)  # one request, one attempt
    _, request_id, account_id = callback.data.split(':')
    try:
        result = await api.qr_approve(callback.from_user.id, int(request_id), int(account_id))
    except Exception as err:  # noqa: BLE001
        api.log_error('qr approve', err)
        await ui.show(callback, api.error_text(lang, err), back_kb(lang))
        return
    details = ' · '.join(str(result[key]) for key in ('device', 'ip', 'location') if result.get(key))
    text = t(lang, 'qr_done', account=result.get('accountAlias', 'Steam'))
    await ui.show(callback, text + ('\n' + t(lang, 'plain', value=details) if details else ''), back_kb(lang))
