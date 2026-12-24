import logging

from aiogram.exceptions import TelegramBadRequest
from aiogram.types import CallbackQuery, InlineKeyboardMarkup, Message

from app import api


async def edit(message: Message, text: str, kb: InlineKeyboardMarkup | None = None) -> bool:
    """Edits a message in place. False means it can no longer be edited (deleted or too old)."""
    try:
        await message.edit_text(text, reply_markup=kb, parse_mode='HTML')
    except TelegramBadRequest as err:
        if 'message is not modified' in str(err):
            return True
        logging.info('Telegram message could not be edited: %s', err.message)
        return False
    return True


async def show(target: Message | CallbackQuery, text: str, kb: InlineKeyboardMarkup | None = None) -> Message | None:
    """A button press redraws its own message; a command gets a new one."""
    if isinstance(target, Message):
        return await target.answer(text, reply_markup=kb, parse_mode='HTML')
    message = target.message
    if not isinstance(message, Message):
        return None
    if await edit(message, text, kb):
        return message
    return await message.answer(text, reply_markup=kb, parse_mode='HTML')


async def set_buttons(callback: CallbackQuery, kb: InlineKeyboardMarkup | None) -> None:
    if isinstance(callback.message, Message):
        try:
            await callback.message.edit_reply_markup(reply_markup=kb)
        except TelegramBadRequest:
            pass


async def report(target: Message | CallbackQuery, context: str, err: Exception) -> None:
    """Tells the user what went wrong in a separate message, so the screen they were on stays usable."""
    api.log_error(context, err)
    text = api.error_text(await api.user_lang(target.from_user.id), err)
    message = target if isinstance(target, Message) else target.message
    if isinstance(message, Message):
        await message.answer(text, parse_mode='HTML')
