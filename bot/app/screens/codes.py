import asyncio
import time
from typing import Any

from aiogram import F, Router
from aiogram.filters import Command
from aiogram.types import CallbackQuery, InlineKeyboardMarkup, Message

from app import api, ui
from app.keyboards import back, button, health_icon, markup
from app.screens.menu import render_menu
from app.texts import t

router = Router()

SHOW_SECONDS = 120

_refreshers: dict[tuple[int, int], asyncio.Task[None]] = {}


def render_codes(data: dict[str, Any]) -> tuple[str, InlineKeyboardMarkup]:
    lang = data['language']
    lines = [f"<b>{t(lang, 'codes')}</b>", '']
    for account in data['accounts']:
        code = account.get('code')
        value = f'<code>{code}</code>' if code else t(lang, 'code_missing')
        lines.append(f"{health_icon(account)} {t(lang, 'account_name', alias=account['alias'])}  {value}")
    lines += ['', t(lang, 'codes_hint')] if data['accounts'] else [t(lang, 'no_accounts')]
    return '\n'.join(lines), markup([[button(t(lang, 'refresh'), 'm', 'codes')], back(lang)])


def stop_refresh(message: Message | None) -> None:
    """Any other screen in the same message ends its code refresh."""
    if message is not None:
        task = _refreshers.pop((message.chat.id, message.message_id), None)
        if task and task is not asyncio.current_task():
            task.cancel()


async def _refresh(message: Message, user_id: int, seconds_left: int) -> None:
    """Keeps codes fresh for two minutes, then goes back to the menu so no old codes stay in the chat."""
    key = (message.chat.id, message.message_id)
    until = time.monotonic() + SHOW_SECONDS
    try:
        while True:
            await asyncio.sleep(seconds_left + 1)
            try:
                data = await api.overview(user_id)
            except Exception as err:  # noqa: BLE001 - try again with the next period
                api.log_error('codes refresh', err)
                seconds_left = 30
                if time.monotonic() >= until:
                    return
                continue
            expired = time.monotonic() >= until
            text, kb = render_menu(data) if expired else render_codes(data)
            if not await ui.edit(message, text, kb) or expired:
                return
            seconds_left = int(data['secondsLeft'])
    finally:
        if _refreshers.get(key) is asyncio.current_task():
            del _refreshers[key]


async def show_codes(target: Message | CallbackQuery) -> None:
    user_id = target.from_user.id
    try:
        data = await api.overview(user_id)
    except Exception as err:  # noqa: BLE001
        await ui.report(target, 'codes', err)
        return
    shown = await ui.show(target, *render_codes(data))
    if shown is not None and data['accounts']:
        stop_refresh(shown)
        _refreshers[(shown.chat.id, shown.message_id)] = asyncio.create_task(
            _refresh(shown, user_id, int(data['secondsLeft']))
        )


@router.message(Command('codes'))
async def codes_command(message: Message) -> None:
    await show_codes(message)


@router.callback_query(F.data == 'm:codes')
async def codes_button(callback: CallbackQuery) -> None:
    await callback.answer()
    await show_codes(callback)
