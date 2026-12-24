import asyncio
import logging
from collections.abc import Awaitable, Callable
from typing import Any

from aiogram import Bot, Dispatcher, F, Router
from aiogram.types import BotCommand, CallbackQuery, Message

from app import api, config
from app.screens import accounts, codes, inbox, menu, qr, settings
from app.screens.menu import show_menu
from app.texts import t

fallback_router = Router()


@fallback_router.message()
async def unknown_message(message: Message) -> None:
    await message.answer(t(await api.user_lang(message.from_user.id), 'unknown'))
    await show_menu(message)


@fallback_router.callback_query()
async def unknown_button(callback: CallbackQuery) -> None:
    """Buttons of messages from older versions."""
    await callback.answer()
    await show_menu(callback)


async def leave_codes_screen(
    handler: Callable[[CallbackQuery, dict[str, Any]], Awaitable[Any]], event: CallbackQuery, data: dict[str, Any]
) -> Any:
    if isinstance(event.message, Message):
        codes.stop_refresh(event.message)
    return await handler(event, data)


def build_dispatcher() -> Dispatcher:
    dispatcher = Dispatcher()
    # Codes and account names must never end up in a group chat.
    dispatcher.message.filter(F.chat.type == 'private')
    dispatcher.callback_query.filter(F.message.chat.type == 'private')
    dispatcher.callback_query.middleware(leave_codes_screen)
    for module in (menu, codes, inbox, accounts, settings, qr):
        dispatcher.include_router(module.router)
    dispatcher.include_router(fallback_router)
    return dispatcher


async def register_commands(bot: Bot) -> None:
    try:
        for lang in ('en', 'ru'):
            commands = [BotCommand(command=name, description=t(lang, f'cmd_{name}')) for name in ('menu', 'codes', 'qr', 'add')]
            await bot.set_my_commands(commands, language_code='ru' if lang == 'ru' else None)
    except Exception as err:  # noqa: BLE001 - the menu works without the command list
        api.log_error('register commands', err)


async def main() -> None:
    logging.basicConfig(level=logging.INFO)
    api.warn_if_legacy_auth()
    if not config.BOT_ENABLED:
        logging.warning('Telegram bot disabled: set a real TELEGRAM_BOT_TOKEN to enable polling')
        while True:
            await asyncio.sleep(3600)

    bot = Bot(config.BOT_TOKEN)
    try:
        await register_commands(bot)
        await build_dispatcher().start_polling(bot)
    finally:
        await api.close_session()
