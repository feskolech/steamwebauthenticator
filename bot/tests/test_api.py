import unittest
from unittest.mock import AsyncMock, patch

import aiohttp

from app import api, config
from app.keyboards import cb


class FakeResponse:
    def __init__(self, status, body):
        self.status = status
        self.body = body

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    async def json(self, content_type=None):
        if isinstance(self.body, Exception):
            raise self.body
        return self.body


class FakeHttp:
    def __init__(self, response):
        self.response = response
        self.headers = None
        self.url = None

    def request(self, method, url, json=None, headers=None):
        self.url, self.headers = url, headers
        return self.response


class ApiTests(unittest.IsolatedAsyncioTestCase):
    async def call(self, secret, status=200, body=None):
        http = FakeHttp(FakeResponse(status, body if body is not None else {}))
        with patch.object(api, 'get_session', return_value=http), patch.object(config, 'BOT_API_SECRET', secret), patch.object(
            config, 'BOT_TOKEN', '42:TOKEN'
        ):
            result = await api.call('GET', 'profile/1')
        return http, result

    async def test_sends_the_secret_and_never_the_bot_token(self):
        http, _ = await self.call('s3cret')
        self.assertEqual(http.headers['x-bot-api-secret'], 's3cret')
        self.assertNotIn('x-telegram-bot-token', http.headers)
        self.assertTrue(http.url.endswith('/api/telegram/bot/profile/1'))

    async def test_legacy_token_only_without_a_secret(self):
        http, _ = await self.call('')
        self.assertEqual(http.headers['x-telegram-bot-token'], '42:TOKEN')
        self.assertNotIn('x-bot-api-secret', http.headers)

    async def test_errors_carry_status_and_code(self):
        with self.assertRaises(api.BackendError) as caught:
            await self.call('s', 409, {'code': 'CONFIRMATION_GONE', 'message': 'gone'})
        self.assertEqual((caught.exception.status, caught.exception.code), (409, 'CONFIRMATION_GONE'))
        with self.assertRaises(api.BackendError) as caught:
            await self.call('s', 502, ValueError('not json'))
        self.assertEqual(caught.exception.status, 502)

    def test_error_texts(self):
        def text(error):
            return api.error_text('ru', error)

        self.assertIn('/add=КОД', text(api.BackendError('No linked user for telegram id', 404)))
        self.assertIn('недоступен', text(aiohttp.ClientError()))
        self.assertIn('недоступен', text(TimeoutError()))
        self.assertIn('недоступен', text(api.BackendError('x', 500)))
        self.assertIn('Steam временно', text(api.BackendError('x', 502, 'STEAM_UNAVAILABLE')))
        self.assertEqual(text(api.BackendError('a <b>', 400)), 'Не получилось: a &lt;b&gt;')
        self.assertLess(len(text(api.BackendError('x' * 5000, 400))), 250)

    async def test_language_falls_back_and_is_cached(self):
        api._lang_cache.clear()
        with patch.object(api, 'call', AsyncMock(side_effect=aiohttp.ClientError())):
            self.assertEqual(await api.user_lang(1), 'en')
        with patch.object(api, 'call', AsyncMock(return_value={'language': 'ru'})) as call:
            self.assertEqual([await api.user_lang(1), await api.user_lang(1)], ['ru', 'ru'])
        call.assert_awaited_once()

    def test_logs_never_contain_the_token(self):
        with self.assertLogs(level='ERROR') as logs:
            api.log_error('menu', api.BackendError('boom', 500, 'INTERNAL'))
        self.assertIn('status=500', logs.output[0])

    def test_callback_data_limit(self):
        self.assertEqual(cb('i', 2**53, 's', 2**53, 99), f'i:{2**53}:s:{2**53}:99')
        with self.assertRaises(ValueError):
            cb('x' * 65)
