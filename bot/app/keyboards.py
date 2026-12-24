from typing import Any
from urllib.parse import urlparse

from aiogram.types import InlineKeyboardButton, InlineKeyboardMarkup

from app.texts import t

Rows = list[list[InlineKeyboardButton]]

HEALTH_ICON = {'ok': '🟢', 'refreshing': '🔵', 'attention': '🟡', 'broken': '🔴'}


def cb(*parts: Any) -> str:
    data = ':'.join(str(part) for part in parts)
    if len(data.encode()) > 64:
        raise ValueError('Telegram limits callback data to 64 bytes')
    return data


def button(text: str, *parts: Any) -> InlineKeyboardButton:
    return InlineKeyboardButton(text=text, callback_data=cb(*parts))


def markup(rows: Rows) -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(inline_keyboard=rows)


def back(lang: str) -> list[InlineKeyboardButton]:
    return [button(t(lang, 'back'), 'm', 'menu')]


def back_kb(lang: str) -> InlineKeyboardMarkup:
    return markup([back(lang)])


def health_icon(account: dict[str, Any]) -> str:
    return HEALTH_ICON.get((account.get('health') or {}).get('status', ''), '⚪')


def menu_kb(lang: str, pending: int) -> InlineKeyboardMarkup:
    inbox = t(lang, 'inbox') + (f' · {pending}' if pending else '')
    return markup(
        [
            [button(t(lang, 'codes'), 'm', 'codes'), button(inbox, 'm', 'inbox')],
            [button(t(lang, 'qr'), 'm', 'qr')],
            [button(t(lang, 'accounts'), 'm', 'accounts'), button(t(lang, 'settings'), 'm', 'settings')],
        ]
    )


def inbox_kb(lang: str, items: list[dict[str, Any]], index: int, account_id: int) -> InlineKeyboardMarkup:
    item = items[index]
    where = (account_id, index)
    rows: Rows = [
        [
            button(t(lang, 'allow' if item['kind'] == 'login' else 'approve'), 'i', item['cacheId'], 'a', *where),
            button(t(lang, 'reject'), 'i', item['cacheId'], 'r', *where),
        ]
    ]
    if len(items) > 1:
        last = len(items) - 1
        rows.append(
            [
                button('◀', 'ip', account_id, index - 1 if index > 0 else last),
                button(t(lang, 'inbox_position', index=index + 1, total=len(items)), 'x'),
                button('▶', 'ip', account_id, index + 1 if index < last else 0),
            ]
        )
    bulk = sum(1 for other in items if other['bulk'] and other['accountId'] == item['accountId'])
    if item['bulk'] and bulk > 1:
        rows.append([button(t(lang, 'approve_all', count=bulk), 'ia', item['accountId'])])
    return markup([*rows, back(lang)])


def card_kb(lang: str, cache_id: int) -> InlineKeyboardMarkup:
    return markup([[button(t(lang, 'approve'), 'i', cache_id, 'a'), button(t(lang, 'reject'), 'i', cache_id, 'r')]])


def second_tap_kb(lang: str, cache_id: int, where: tuple[int, ...]) -> InlineKeyboardMarkup:
    return markup(
        [
            [button(t(lang, 'one_sided_yes'), 'i', cache_id, 's', *where)],
            [button(t(lang, 'no'), 'i', cache_id, 'n', *where), button(t(lang, 'reject'), 'i', cache_id, 'r', *where)],
        ]
    )


def qr_kb(lang: str, request_id: int, accounts: list[dict[str, Any]]) -> InlineKeyboardMarkup:
    rows: Rows = [
        [
            button(str(account['alias']), 'q', request_id, account['id'])
            if account.get('canApproveQr', True)
            else button(f"🔒 {account['alias']}", 'qx')
        ]
        for account in accounts
    ]
    return markup([*rows, back(lang)])


def accounts_kb(lang: str, accounts: list[dict[str, Any]]) -> InlineKeyboardMarkup:
    rows: Rows = [
        [
            button(
                f"{health_icon(account)} {account['alias']}"
                + (f" · {account['pending']}" if account['pending'] else '')
                + (' 🔕' if account['muted'] else ''),
                'm',
                'account',
                account['id'],
            )
        ]
        for account in accounts
    ]
    return markup([*rows, back(lang)])


def account_url(app_url: str, account_id: int) -> str | None:
    """Telegram refuses buttons that point to localhost."""
    parsed = urlparse(app_url or '')
    if parsed.scheme != 'https' or '.' not in (parsed.hostname or ''):
        return None
    return f"{app_url.rstrip('/')}/accounts/{account_id}"


def account_kb(lang: str, account: dict[str, Any], app_url: str) -> InlineKeyboardMarkup:
    account_id = account['id']
    rows: Rows = []
    health = account.get('health') or {}
    url = account_url(app_url, account_id)
    if health.get('status') in ('attention', 'broken') and health.get('reason') != 'steam_unavailable' and url:
        rows.append([InlineKeyboardButton(text=t(lang, 'reconnect'), url=url)])
    if account['pending']:
        rows.append([button(f"{t(lang, 'inbox')} · {account['pending']}", 'ip', account_id, 0)])
    for mode in ('off', 'incoming_only', 'all'):
        mark = '● ' if account['autoTrades'] == mode else '○ '
        rows.append([button(mark + t(lang, 'auto_trades', value=t(lang, f'mode_{mode}')), 'ac', account_id, 't', mode)])
    logins = account['autoLogins']
    rows.append([button(t(lang, 'logins_off' if logins else 'logins_on'), 'ac', account_id, 'l', 0 if logins else 1)])
    muted = account['muted']
    rows.append([button(t(lang, 'unmute' if muted else 'mute'), 'ac', account_id, 'm', 0 if muted else 1)])
    rows.append([button('◀ ' + t(lang, 'accounts'), 'm', 'accounts')])
    return markup(rows)


def ask_kb(lang: str, yes: tuple[Any, ...], no: tuple[Any, ...]) -> InlineKeyboardMarkup:
    return markup([[button(t(lang, 'yes'), *yes), button(t(lang, 'no'), *no)]])


def settings_kb(lang: str, settings: dict[str, Any]) -> InlineKeyboardMarkup:
    rows: Rows = [
        [button(f"{'✅' if settings[key] else '⬜'} {t(lang, 'set_' + key)}", 's', key, 0 if settings[key] else 1)]
        for key in ('trades', 'logins', 'market', 'sessionAlerts')
    ]
    rows.append(
        [
            button(('● ' if settings['quietPreset'] == preset else '') + t(lang, f'quiet_{preset}'), 's', 'quiet', preset)
            for preset in ('off', '23-08', '01-08')
        ]
    )
    rows.append(
        [button(('● ' if lang == code else '') + label, 's', 'lang', code) for code, label in (('ru', 'Русский'), ('en', 'English'))]
    )
    return markup([*rows, back(lang)])
