from typing import Any

from aiogram import F, Router
from aiogram.filters import Command
from aiogram.types import CallbackQuery, InlineKeyboardMarkup, Message

from app import api, ui
from app.keyboards import account_kb, account_url, accounts_kb, ask_kb, health_icon
from app.screens.menu import health_text
from app.texts import t

router = Router()


def render_accounts(data: dict[str, Any]) -> tuple[str, InlineKeyboardMarkup]:
    lang = data['language']
    text = t(lang, 'accounts_title')
    return (text if data['accounts'] else f"{text}\n{t(lang, 'no_accounts')}"), accounts_kb(lang, data['accounts'])


def render_account(data: dict[str, Any], account: dict[str, Any]) -> tuple[str, InlineKeyboardMarkup]:
    lang = data['language']
    lines = [
        f"{health_icon(account)} {t(lang, 'account_name', alias=account['alias'])}",
        health_text(lang, account),
    ]
    if account['health']['status'] == 'broken' and not account_url(data['appUrl'], account['id']):
        lines.append(t(lang, 'reconnect_hint'))
    if account.get('code'):
        lines.append(t(lang, 'code_line', code=account['code']))
    if account['pending']:
        lines.append(t(lang, 'pending_line', count=account['pending']))
    lines += [
        '',
        t(lang, 'auto_title'),
        t(lang, 'auto_trades', value=t(lang, f"mode_{account['autoTrades']}")),
        t(lang, 'auto_logins', value=t(lang, 'on' if account['autoLogins'] else 'off')),
    ]
    return '\n'.join(lines), account_kb(lang, account, data['appUrl'])


async def show_accounts(target: Message | CallbackQuery) -> None:
    try:
        text, kb = render_accounts(await api.overview(target.from_user.id))
    except Exception as err:  # noqa: BLE001
        await ui.report(target, 'accounts', err)
        return
    await ui.show(target, text, kb)


def find_account(data: dict[str, Any], account_id: int) -> dict[str, Any] | None:
    return next((account for account in data['accounts'] if account['id'] == account_id), None)


async def show_account(callback: CallbackQuery, account_id: int) -> None:
    data = await api.overview(callback.from_user.id)
    account = find_account(data, account_id)
    text, kb = render_account(data, account) if account else render_accounts(data)
    await ui.show(callback, text, kb)


@router.message(Command('accounts'))
async def accounts_command(message: Message) -> None:
    await show_accounts(message)


@router.callback_query(F.data == 'm:accounts')
async def accounts_button(callback: CallbackQuery) -> None:
    await callback.answer()
    await show_accounts(callback)


@router.callback_query(F.data.regexp(r'^m:account:\d+$'))
async def account_button(callback: CallbackQuery) -> None:
    await callback.answer()
    try:
        await show_account(callback, int(callback.data.split(':')[2]))
    except Exception as err:  # noqa: BLE001
        await ui.report(callback, 'account', err)


# ac:<id>:t:<off|incoming_only|all>  ac:<id>:l:<0|1>  ac:<id>:m:<0|1>; a trailing ":y" answers the safety question.
@router.callback_query(F.data.regexp(r'^ac:\d+:(t:(off|incoming_only|all)|[lm]:[01])(:y)?$'))
async def change_account(callback: CallbackQuery) -> None:
    await callback.answer()
    _, raw_id, field, value, *sure = callback.data.split(':')
    account_id = int(raw_id)
    question = {('t', 'all'): 'auto_all_ask', ('l', '1'): 'auto_logins_ask'}.get((field, value))
    try:
        if question and not sure:
            data = await api.overview(callback.from_user.id)
            account = find_account(data, account_id)
            if account:
                lang = data['language']
                await ui.show(
                    callback,
                    t(lang, question, alias=account['alias']),
                    ask_kb(lang, ('ac', account_id, field, value, 'y'), ('m', 'account', account_id)),
                )
            return
        patch = {'t': {'autoTrades': value}, 'l': {'autoLogins': value == '1'}, 'm': {'muted': value == '1'}}[field]
        await api.patch_account(callback.from_user.id, account_id, **patch)
        await show_account(callback, account_id)
    except Exception as err:  # noqa: BLE001
        await ui.report(callback, 'change account', err)
