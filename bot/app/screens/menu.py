from typing import Any

from aiogram import F, Router
from aiogram.filters import Command, CommandObject, CommandStart
from aiogram.types import CallbackQuery, InlineKeyboardMarkup, Message

from app import api, ui
from app.keyboards import health_icon, menu_kb
from app.texts import t

router = Router()


def render_menu(data: dict[str, Any]) -> tuple[str, InlineKeyboardMarkup]:
    lang = data['language']
    accounts = data['accounts']
    lines = [t(lang, 'menu_title')]
    if accounts:
        healthy = sum(1 for account in accounts if account['health']['status'] == 'ok')
        lines.append(t(lang, 'menu_accounts', total=len(accounts), healthy=healthy))
        lines += [
            f"{health_icon(account)} {t(lang, 'account_line', alias=account['alias'], health=health_text(lang, account))}"
            for account in accounts
            if account['health']['status'] in ('attention', 'broken')
        ]
        pending = data['pendingTotal']
        lines += ['', t(lang, 'menu_pending', count=pending) if pending else t(lang, 'menu_idle')]
    else:
        lines += ['', t(lang, 'no_accounts')]
    return '\n'.join(lines), menu_kb(lang, data['pendingTotal'])


def health_text(lang: str, account: dict[str, Any]) -> str:
    health = account['health']
    reason = health.get('reason')
    return t(lang, f'reason_{reason}' if reason else f"health_{health['status']}")


async def show_menu(target: Message | CallbackQuery) -> None:
    try:
        text, kb = render_menu(await api.overview(target.from_user.id))
    except Exception as err:  # noqa: BLE001
        await ui.report(target, 'menu', err)
        return
    await ui.show(target, text, kb)


@router.message(CommandStart(deep_link=True, magic=F.args.startswith('login_')))
async def approve_site_login(message: Message, command: CommandObject) -> None:
    try:
        response = await api.call(
            'POST',
            'oauth',
            {
                'code': (command.args or '').removeprefix('login_'),
                'telegramUserId': str(message.from_user.id),
                'username': message.from_user.username,
            },
        )
    except Exception as err:  # noqa: BLE001
        await ui.report(message, 'site login', err)
        return
    await message.answer(t(response.get('language'), 'login_approved'))


@router.message(CommandStart())
@router.message(Command('menu', 'status'))
async def menu_command(message: Message) -> None:
    await show_menu(message)


@router.callback_query(F.data == 'm:menu')
async def menu_button(callback: CallbackQuery) -> None:
    await callback.answer()
    await show_menu(callback)


@router.callback_query(F.data == 'x')
async def nothing(callback: CallbackQuery) -> None:
    await callback.answer()


async def link(message: Message, code: str) -> None:
    if not code:
        await message.answer(t(await api.user_lang(message.from_user.id), 'add_usage'))
        return
    try:
        response = await api.call(
            'POST',
            'link',
            {'code': code, 'telegramUserId': str(message.from_user.id), 'username': message.from_user.username},
        )
    except Exception as err:  # noqa: BLE001
        await ui.report(message, 'link', err)
        return
    await message.answer(t(api.remember_lang(message.from_user.id, response.get('language')), 'linked'))
    await show_menu(message)


@router.message(F.text.regexp(r'^/add(@\w+)?([=\s]|$)'))
async def add_command(message: Message) -> None:
    await link(message, message.text.replace('=', ' ', 1).partition(' ')[2].strip())
