from typing import Any

from aiogram import F, Router
from aiogram.filters import Command
from aiogram.types import CallbackQuery, InlineKeyboardMarkup, Message

from app import api, ui
from app.api import BackendError
from app.keyboards import ask_kb, back_kb, card_kb, inbox_kb, second_tap_kb
from app.texts import t

router = Router()


def render_inbox(data: dict[str, Any], index: int, account_id: int = 0) -> tuple[str, InlineKeyboardMarkup]:
    lang = data['language']
    items = data['items']
    if not items:
        return t(lang, 'inbox_empty'), back_kb(lang)
    index = max(0, min(index, len(items) - 1))
    return items[index]['text'], inbox_kb(lang, items, index, account_id)


async def show_inbox(target: Message | CallbackQuery, index: int = 0, account_id: int = 0, note: str = '') -> None:
    try:
        data = await api.inbox(target.from_user.id, account_id)
        if account_id and not data['items']:
            data = await api.inbox(target.from_user.id)  # this account is done, go on with the rest
            account_id = 0
    except Exception as err:  # noqa: BLE001
        await ui.report(target, 'inbox', err)
        return
    text, kb = render_inbox(data, index, account_id)
    await ui.show(target, f'{note}\n\n{text}' if note else text, kb)


@router.message(Command('inbox', 'confirm'))
async def inbox_command(message: Message) -> None:
    await show_inbox(message)


@router.callback_query(F.data == 'm:inbox')
async def inbox_button(callback: CallbackQuery) -> None:
    await callback.answer()
    await show_inbox(callback)


@router.callback_query(F.data.regexp(r'^ip:\d+:\d+$'))
async def inbox_page(callback: CallbackQuery) -> None:
    await callback.answer()
    _, account_id, index = callback.data.split(':')
    await show_inbox(callback, int(index), int(account_id))


# i:<id>:<action>            a notification card
# i:<id>:<action>:<acc>:<n>  the same request opened in the inbox screen
# Actions: a approve, r reject, s approve a one-sided trade for sure, n "no" to that question.
@router.callback_query(F.data.regexp(r'^i:\d+:[arsn](:\d+:\d+)?$'))
async def decide(callback: CallbackQuery) -> None:
    _, raw_id, action, *rest = callback.data.split(':')
    cache_id = int(raw_id)
    where = tuple(int(part) for part in rest)
    lang = await api.user_lang(callback.from_user.id)

    if action == 'n':
        await callback.answer()
        if where:
            await show_inbox(callback, where[1], where[0])
        else:
            await ui.set_buttons(callback, card_kb(lang, cache_id))
        return

    # Answer first: Steam may take longer than Telegram waits for a button.
    await callback.answer(t(lang, 'sending'))
    accept = action != 'r'
    try:
        await api.respond(callback.from_user.id, cache_id, accept, sure=action == 's')
        note = t(lang, 'approved' if accept else 'rejected')
    except BackendError as err:
        if err.code == 'NEEDS_SECOND_TAP':
            await ui.set_buttons(callback, second_tap_kb(lang, cache_id, where))
            return
        if err.code != 'CONFIRMATION_GONE' and err.status != 404:
            await ui.report(callback, 'respond', err)
            return
        note = t(lang, 'already_handled')
    except Exception as err:  # noqa: BLE001
        await ui.report(callback, 'respond', err)
        return

    if where:
        await show_inbox(callback, where[1], where[0], note)
    else:
        # The backend rewrites the card with the outcome; only the buttons must go at once.
        await ui.set_buttons(callback, None)


@router.callback_query(F.data.regexp(r'^sgl:[ar]:\d+$'))
async def old_card(callback: CallbackQuery) -> None:
    """Cards sent before the inline menu existed."""
    _, action, cache_id = callback.data.split(':')
    await decide(callback.model_copy(update={'data': f'i:{cache_id}:{action}'}).as_(callback.bot))


@router.callback_query(F.data.regexp(r'^ia:\d+$'))
async def ask_approve_all(callback: CallbackQuery) -> None:
    await callback.answer()
    account_id = int(callback.data.split(':')[1])
    try:
        data = await api.inbox(callback.from_user.id, account_id)
    except Exception as err:  # noqa: BLE001
        await ui.report(callback, 'approve all', err)
        return
    lang = data['language']
    items = [item for item in data['items'] if item['bulk']]
    if not items:
        await show_inbox(callback)
        return
    await ui.show(
        callback,
        t(lang, 'approve_all_ask', count=len(items), alias=items[0]['alias']),
        ask_kb(lang, ('y', 'all', account_id), ('ip', account_id, 0)),
    )


@router.callback_query(F.data.regexp(r'^y:all:\d+$'))
async def approve_all(callback: CallbackQuery) -> None:
    lang = await api.user_lang(callback.from_user.id)
    await callback.answer(t(lang, 'sending'))
    await ui.set_buttons(callback, None)  # a second tap must not start it again
    try:
        result = await api.confirm_all(callback.from_user.id, int(callback.data.split(':')[2]))
    except Exception as err:  # noqa: BLE001
        await ui.report(callback, 'approve all', err)
        await show_inbox(callback)
        return
    note = t(lang, 'approve_all_done', confirmed=result['confirmed'])
    if result['failed']:
        note += '\n' + t(lang, 'approve_all_failed', failed=result['failed'])
    await show_inbox(callback, note=note)
