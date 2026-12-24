"""Runs real updates through the real dispatcher; only Telegram and the backend are fake."""
import datetime
from typing import Any
from unittest.mock import patch

from aiogram import Bot
from aiogram.client.session.base import BaseSession
from aiogram.exceptions import TelegramBadRequest
from aiogram.methods import AnswerCallbackQuery, EditMessageReplyMarkup, EditMessageText, SendMessage
from aiogram.types import CallbackQuery, Chat, Message, Update, User

from app import api
from app.main import build_dispatcher

USER = User(id=12345, is_bot=False, first_name='T', username='tester')
dispatcher = build_dispatcher()


class FakeSession(BaseSession):
    def __init__(self) -> None:
        super().__init__()
        self.calls: list[Any] = []
        self.edit_error: str | None = None

    async def make_request(self, bot: Bot, method: Any, timeout: int | None = None) -> Any:
        self.calls.append(method)
        if isinstance(method, (EditMessageText, EditMessageReplyMarkup)):
            if self.edit_error:
                raise TelegramBadRequest(method=method, message=self.edit_error)
            return make_message(method.message_id, bot)
        if isinstance(method, SendMessage):
            return make_message(500, bot)
        return True

    async def close(self) -> None:
        pass

    async def stream_content(self, *args: Any, **kwargs: Any) -> Any:
        yield b''


def make_message(message_id: int = 77, bot: Bot | None = None, chat_type: str = 'private', **fields: Any) -> Message:
    message = Message(
        message_id=message_id,
        date=datetime.datetime.now(datetime.UTC),
        chat=Chat(id=12345, type=chat_type),
        from_user=USER,
        **fields,
    )
    return message.as_(bot) if bot else message


class World:
    """A chat with the bot. `backend` maps "METHOD path-prefix" to a response, an exception or a function."""

    def __init__(self) -> None:
        self.telegram = FakeSession()
        self.bot = Bot('42:TEST', session=self.telegram)
        self.backend: dict[str, Any] = {'GET profile': {'language': 'ru'}}
        self.requests: list[tuple[str, str, Any]] = []
        api._lang_cache.clear()

    async def _call(self, method: str, path: str, payload: Any = None) -> Any:
        self.requests.append((method, path, payload))
        for key, value in self.backend.items():
            want_method, prefix = key.split(' ', 1)
            if method == want_method and path.startswith(prefix):
                value = value(path, payload) if callable(value) else value
                if isinstance(value, Exception):
                    raise value
                return value
        raise AssertionError(f'unexpected backend call {method} {path}')

    async def _feed(self, **event: Any) -> None:
        self.telegram.calls.clear()
        self.requests.clear()
        with patch.object(api, 'call', self._call):
            await dispatcher.feed_update(self.bot, Update(update_id=1, **event))

    async def say(self, text: str, chat_type: str = 'private') -> None:
        from aiogram.types import MessageEntity

        entities = [MessageEntity(type='bot_command', offset=0, length=len(text.split()[0]))] if text.startswith('/') else None
        await self._feed(message=make_message(1, chat_type=chat_type, text=text, entities=entities))

    async def tap(self, data: str, message_id: int = 77, chat_type: str = 'private') -> None:
        message = make_message(message_id, chat_type=chat_type, text='x')
        await self._feed(callback_query=CallbackQuery(id='1', from_user=USER, chat_instance='c', data=data, message=message))

    def sent(self, kind: type) -> list[Any]:
        return [call for call in self.telegram.calls if isinstance(call, kind)]

    @property
    def screen(self) -> Any:
        """The last message shown: edited in place or sent anew."""
        return [call for call in self.telegram.calls if isinstance(call, (EditMessageText, SendMessage))][-1]

    @property
    def buttons(self) -> dict[str, str]:
        return buttons_of(self.screen.reply_markup)

    @property
    def toast(self) -> str | None:
        return self.sent(AnswerCallbackQuery)[0].text

    def posted(self, prefix: str) -> list[Any]:
        return [payload for method, path, payload in self.requests if method != 'GET' and path.startswith(prefix)]


def buttons_of(markup: Any) -> dict[str, str]:
    return {button.text: button.callback_data or button.url for row in markup.inline_keyboard for button in row}


def account(account_id: int = 11, alias: str = 'main', **over: Any) -> dict[str, Any]:
    return {
        'id': account_id,
        'alias': alias,
        'code': 'AB12C',
        'health': {'status': 'ok', 'canApproveQr': True},
        'pending': 0,
        'muted': False,
        'autoTrades': 'off',
        'autoLogins': False,
        **over,
    }


def overview(*accounts: dict[str, Any], app_url: str = 'https://steam.example.com') -> dict[str, Any]:
    return {
        'language': 'ru',
        'appUrl': app_url,
        'secondsLeft': 20,
        'accounts': list(accounts),
        'pendingTotal': sum(item['pending'] for item in accounts),
    }


def request(cache_id: int, account_id: int = 11, kind: str = 'trade', bulk: bool = True) -> dict[str, Any]:
    return {'cacheId': cache_id, 'accountId': account_id, 'alias': 'main', 'kind': kind, 'text': f'card {cache_id}', 'bulk': bulk}


def inbox(*items: dict[str, Any]) -> dict[str, Any]:
    return {'language': 'ru', 'items': list(items)}
