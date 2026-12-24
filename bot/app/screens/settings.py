from typing import Any

from aiogram import F, Router
from aiogram.filters import Command
from aiogram.types import CallbackQuery, InlineKeyboardMarkup, Message

from app import api, ui
from app.keyboards import settings_kb
from app.texts import t

router = Router()


def render_settings(settings: dict[str, Any]) -> tuple[str, InlineKeyboardMarkup]:
    lang = settings['language']
    lines = [
        t(lang, 'settings_title'),
        f"{t(lang, 'quiet')}: {t(lang, 'quiet_' + settings['quietPreset'])}",
        '',
        t(lang, 'settings_hint', zone=settings['timeZone']),
    ]
    return '\n'.join(lines), settings_kb(lang, settings)


async def show_settings(target: Message | CallbackQuery, patch: dict[str, Any] | None = None) -> None:
    try:
        text, kb = render_settings(await api.settings(target.from_user.id, patch))
    except Exception as err:  # noqa: BLE001
        await ui.report(target, 'settings', err)
        return
    await ui.show(target, text, kb)


@router.message(Command('settings'))
async def settings_command(message: Message) -> None:
    await show_settings(message)


@router.callback_query(F.data == 'm:settings')
async def settings_button(callback: CallbackQuery) -> None:
    await callback.answer()
    await show_settings(callback)


@router.callback_query(
    F.data.regexp(r'^s:((trades|logins|market|sessionAlerts):[01]|quiet:(off|23-08|01-08)|lang:(ru|en))$')
)
async def change_setting(callback: CallbackQuery) -> None:
    await callback.answer()
    _, key, value = callback.data.split(':')
    if key == 'quiet':
        patch: dict[str, Any] = {'quietPreset': value}
    elif key == 'lang':
        patch = {'language': value}
    else:
        patch = {key: value == '1'}
    await show_settings(callback, patch)
