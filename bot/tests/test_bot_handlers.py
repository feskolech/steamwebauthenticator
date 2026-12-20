import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import aiohttp
from aiogram.exceptions import TelegramBadRequest

import bot as bot_module


class FakeMessage:
    def __init__(self, text='/start', user_id=12345, username='tester'):
        self.text = text
        self.from_user = SimpleNamespace(id=user_id, username=username)
        self.answers = []

    async def answer(self, text, **kwargs):
        self.answers.append({'text': text, **kwargs})


class FakeCallbackMessage:
    def __init__(self):
        self.answers = []
        self.markup_removed = False

    async def edit_reply_markup(self, reply_markup=None):
        self.markup_removed = reply_markup is None

    async def answer(self, text, **kwargs):
        self.answers.append({'text': text, **kwargs})


class FakeCallback:
    def __init__(self, data='sgl:a:44', user_id=12345):
        self.data = data
        self.from_user = SimpleNamespace(id=user_id)
        self.message = FakeCallbackMessage()
        self.answers = []

    async def answer(self, text=None, **kwargs):
        self.answers.append({'text': text, **kwargs})


class BotHandlerTests(unittest.IsolatedAsyncioTestCase):
    async def test_start_plain_shows_localized_command_help(self):
        message = FakeMessage('/start')
        with patch.object(bot_module, 'get_user_language', AsyncMock(return_value='ru')):
            await bot_module.start_plain(message)

        self.assertIn('Команды:', message.answers[0]['text'])
        self.assertIn('/accounts', message.answers[0]['text'])

    async def test_start_login_deep_link_approves_oauth(self):
        message = FakeMessage('/start login_ABC123')
        with patch.object(bot_module, 'call_backend', AsyncMock(return_value={'language': 'ru'})) as call_backend:
            await bot_module.start_with_param(message)

        call_backend.assert_awaited_once_with(
            'POST',
            '/api/telegram/bot/oauth',
            {'code': 'ABC123', 'telegramUserId': '12345', 'username': 'tester'},
        )
        self.assertIn('Вход подтверждён', message.answers[0]['text'])

    async def test_add_command_links_telegram_account(self):
        message = FakeMessage('/add=LINK42')
        with patch.object(bot_module, 'get_user_language', AsyncMock(return_value='en')), patch.object(
            bot_module, 'call_backend', AsyncMock(return_value={'language': 'ru'})
        ) as call_backend:
            await bot_module.fallback(message)

        call_backend.assert_awaited_once_with(
            'POST',
            '/api/telegram/bot/link',
            {'code': 'LINK42', 'telegramUserId': '12345', 'username': 'tester'},
        )
        self.assertEqual(message.answers[0]['text'], 'Telegram успешно привязан.')

    async def test_accounts_lists_backend_accounts(self):
        message = FakeMessage('/accounts')
        with patch.object(bot_module, 'get_user_language', AsyncMock(return_value='en')), patch.object(
            bot_module,
            'call_backend',
            AsyncMock(return_value={'items': [{'id': 7, 'alias': 'main', 'steamid': '76561198000000001'}]}),
        ):
            await bot_module.accounts(message)

        self.assertIn('Your Steam accounts:', message.answers[0]['text'])
        self.assertIn('[7] main (76561198000000001)', message.answers[0]['text'])

    async def test_codes_escapes_alias_html(self):
        message = FakeMessage('/codes')
        with patch.object(bot_module, 'get_user_language', AsyncMock(return_value='en')), patch.object(
            bot_module, 'call_backend', AsyncMock(return_value=[{'alias': 'test_account<&>', 'code': 'AB12C'}])
        ):
            await bot_module.codes(message)

        self.assertIn('test_account&lt;&amp;&gt;', message.answers[0]['text'])
        self.assertIn('<code>AB12C</code>', message.answers[0]['text'])
        self.assertEqual(message.answers[0]['parse_mode'], 'HTML')

    async def test_codes_accepts_items_dict(self):
        message = FakeMessage('/codes')
        with patch.object(bot_module, 'get_user_language', AsyncMock(return_value='en')), patch.object(
            bot_module, 'call_backend', AsyncMock(return_value={'items': [{'alias': 'main', 'code': 'ABCDE'}]})
        ):
            await bot_module.codes(message)

        self.assertIn('<code>ABCDE</code>', message.answers[0]['text'])

    async def test_unlinked_user_gets_link_hint(self):
        message = FakeMessage('/accounts')
        err = bot_module.BackendError('No linked user for telegram id', 404)
        with patch.object(bot_module, 'get_user_language', AsyncMock(return_value='ru')), patch.object(
            bot_module, 'call_backend', AsyncMock(side_effect=err)
        ):
            await bot_module.accounts(message)

        self.assertEqual(message.answers[0]['text'], bot_module.tr('ru', 'not_linked'))

    async def test_backend_down_gets_unavailable(self):
        for err in (bot_module.BackendError('HTTP 502', 502), aiohttp.ClientError()):
            message = FakeMessage('/accounts')
            with patch.object(bot_module, 'get_user_language', AsyncMock(return_value='en')), patch.object(
                bot_module, 'call_backend', AsyncMock(side_effect=err)
            ):
                await bot_module.accounts(message)

            self.assertEqual(message.answers[0]['text'], bot_module.tr('en', 'backend_unavailable'))

    async def test_backend_code_maps_to_specific_text(self):
        cases = (
            (bot_module.BackendError('Steam is temporarily unavailable.', 502, 'STEAM_UNAVAILABLE'), 'steam_unavailable'),
            (bot_module.BackendError('Account busy', 503, 'SESSION_BUSY'), 'session_busy'),
            (bot_module.BackendError('Unexpected server error.', 500, 'INTERNAL'), 'backend_unavailable'),
            (bot_module.BackendError('HTTP 502', 502), 'backend_unavailable'),
        )
        for lang in ('en', 'ru'):
            for err, key in cases:
                message = FakeMessage('/accounts')
                with patch.object(bot_module, 'get_user_language', AsyncMock(return_value=lang)), patch.object(
                    bot_module, 'call_backend', AsyncMock(side_effect=err)
                ):
                    await bot_module.accounts(message)

                self.assertEqual(message.answers[0]['text'], bot_module.tr(lang, key))

    async def test_call_backend_sends_secret_and_no_legacy_token(self):
        captured = {}

        class FakeResponse:
            status = 200

            async def json(self, content_type=None):
                return {}

        class FakeRequest:
            async def __aenter__(self):
                return FakeResponse()

            async def __aexit__(self, *exc):
                return False

        def fake_request(*args, **kwargs):
            captured.update(kwargs['headers'])
            return FakeRequest()

        fake_session = SimpleNamespace(request=fake_request)
        with patch.object(bot_module, 'get_session', return_value=fake_session), patch.object(
            bot_module, 'BOT_API_SECRET', 's3cret'
        ):
            await bot_module.call_backend('GET', '/api/telegram/bot/codes/1')

        self.assertEqual(captured['x-bot-api-secret'], 's3cret')
        self.assertNotIn('x-telegram-bot-token', captured)

    async def test_call_backend_uses_legacy_token_only_without_secret(self):
        captured = {}

        class FakeResponse:
            status = 200

            async def json(self, content_type=None):
                return {}

        class FakeRequest:
            async def __aenter__(self):
                return FakeResponse()

            async def __aexit__(self, *exc):
                return False

        def fake_request(*args, **kwargs):
            captured.clear()
            captured.update(kwargs['headers'])
            return FakeRequest()

        fake_session = SimpleNamespace(request=fake_request)
        with patch.object(bot_module, 'get_session', return_value=fake_session), patch.object(
            bot_module, 'BOT_API_SECRET', ''
        ), patch.object(bot_module, 'BOT_TOKEN', 'legacy-bot-token'):
            await bot_module.call_backend('GET', '/api/telegram/bot/codes/1')

        self.assertEqual(captured['x-telegram-bot-token'], 'legacy-bot-token')
        self.assertNotIn('x-bot-api-secret', captured)

    def test_auth_mode_warning_only_without_secret(self):
        with patch.object(bot_module, 'BOT_API_SECRET', ''), self.assertLogs(level='WARNING') as logs:
            bot_module.warn_if_legacy_auth()
        self.assertTrue(any('BOT_API_SECRET' in line for line in logs.output))
        self.assertFalse(any('legacy-bot-token' in line for line in logs.output))

        with patch.object(bot_module, 'BOT_API_SECRET', 's3cret'), self.assertNoLogs(level='WARNING'):
            bot_module.warn_if_legacy_auth()

    async def test_reply_error_logs_exception_without_tokens(self):
        message = FakeMessage()
        err = bot_module.BackendError('Steam is temporarily unavailable.', 502, 'STEAM_UNAVAILABLE')
        with patch.object(bot_module, 'BOT_TOKEN', '123:tok-secret'), patch.object(
            bot_module, 'BOT_API_SECRET', 'api-secret'
        ), self.assertLogs(level='ERROR') as logs:
            await bot_module.reply_error(message, 'en', 'confirm_failed', err)

        joined = '\n'.join(logs.output)
        self.assertIn('confirm_failed', joined)
        self.assertIn('BackendError: Steam is temporarily unavailable.', joined)
        self.assertNotIn('tok-secret', joined)
        self.assertNotIn('api-secret', joined)
        self.assertEqual(len(message.answers), 1)

    async def test_callback_failure_logs_exception(self):
        callback = FakeCallback()
        with self.assertLogs(level='ERROR') as logs:
            await bot_module.callback_failure(callback, 'en', 'qr_failed', RuntimeError('boom'))

        joined = '\n'.join(logs.output)
        self.assertIn('qr_failed', joined)
        self.assertIn('boom', joined)
        self.assertEqual(len(callback.message.answers), 1)

    async def test_call_backend_carries_backend_code(self):
        class FakeResponse:
            status = 503

            async def json(self, content_type=None):
                return {'code': 'SESSION_BUSY', 'message': 'This account is busy.'}

        class FakeRequest:
            async def __aenter__(self):
                return FakeResponse()

            async def __aexit__(self, *exc):
                return False

        fake_session = SimpleNamespace(request=lambda *args, **kwargs: FakeRequest())
        with patch.object(bot_module, 'get_session', return_value=fake_session):
            with self.assertRaises(bot_module.BackendError) as ctx:
                await bot_module.call_backend('GET', '/api/telegram/bot/codes/1')

        self.assertEqual(ctx.exception.status, 503)
        self.assertEqual(ctx.exception.code, 'SESSION_BUSY')
        self.assertEqual(str(ctx.exception), 'This account is busy.')

    async def test_callback_answered_before_backend_call(self):
        callback = FakeCallback('sgl:a:44')
        order = []

        async def fake_answer(text=None, **kwargs):
            order.append('answer')

        async def fake_call(method, path, payload=None):
            order.append('backend')
            return {'language': 'en'}

        callback.answer = fake_answer
        with patch.object(bot_module, 'get_user_language', AsyncMock(return_value='en')), patch.object(
            bot_module, 'call_backend', AsyncMock(side_effect=fake_call)
        ):
            await bot_module.inline_login_decision(callback)

        self.assertEqual(order, ['answer', 'backend'])

    async def test_qr_approved_even_if_edit_markup_fails(self):
        callback = FakeCallback('sgq:81:7')

        async def boom(reply_markup=None):
            raise TelegramBadRequest(method=None, message='message is not modified')

        callback.message.edit_reply_markup = boom
        with patch.object(bot_module, 'get_user_language', AsyncMock(return_value='en')), patch.object(
            bot_module,
            'call_backend',
            AsyncMock(return_value={'success': True, 'accountAlias': 'main', 'language': 'en'}),
        ):
            await bot_module.qr_login_decision(callback)

        self.assertIn('QR login approved for main', callback.message.answers[0]['text'])
        self.assertFalse(any(a.get('show_alert') for a in callback.answers))

    async def test_alert_truncated_to_200(self):
        self.assertLessEqual(len(bot_module.short('x' * 500)), 200)
        self.assertTrue(bot_module.short('x' * 500).endswith('...'))
        self.assertEqual(bot_module.short('abc'), 'abc')

        callback = FakeCallback('bad')
        with patch.object(bot_module, 'get_user_language', AsyncMock(return_value='en')):
            await bot_module.inline_login_decision(callback)
        self.assertTrue(callback.answers[0]['show_alert'])
        self.assertLessEqual(len(callback.answers[0]['text']), 200)

    async def test_long_backend_error_is_truncated_in_failure_message(self):
        callback = FakeCallback('sgl:a:44')
        with patch.object(bot_module, 'get_user_language', AsyncMock(return_value='en')), patch.object(
            bot_module, 'call_backend', AsyncMock(side_effect=bot_module.BackendError('x' * 500, 400))
        ):
            await bot_module.inline_login_decision(callback)

        text = callback.message.answers[0]['text']
        self.assertLess(len(text), 260)
        self.assertEqual(callback.message.answers[0]['parse_mode'], 'HTML')

    async def test_confirm_resolves_pending_trade_and_calls_backend(self):
        message = FakeMessage('/confirm 9001')
        calls = []

        async def fake_call(method, path, payload=None):
            calls.append((method, path, payload))
            if method == 'GET':
                return {'items': [{'account_id': 7, 'confirmation_id': '9001', 'nonce': 'nonce-1'}]}
            return {'success': True, 'language': 'en'}

        with patch.object(bot_module, 'get_user_language', AsyncMock(return_value='en')), patch.object(
            bot_module, 'call_backend', AsyncMock(side_effect=fake_call)
        ):
            await bot_module.confirm(message)

        self.assertEqual(calls[0], ('GET', '/api/telegram/bot/confirms/12345', None))
        self.assertEqual(
            calls[1],
            (
                'POST',
                '/api/telegram/bot/confirm',
                {'telegramUserId': '12345', 'accountId': 7, 'confirmationId': '9001', 'nonce': 'nonce-1'},
            ),
        )
        self.assertEqual(message.answers[0]['text'], 'Trade confirmation sent to Steam successfully.')

    async def test_status_reports_backend_ok(self):
        message = FakeMessage('/status')
        with patch.object(bot_module, 'get_user_language', AsyncMock(return_value='ru')), patch.object(
            bot_module, 'call_backend', AsyncMock(return_value={'items': []})
        ):
            await bot_module.status(message)

        self.assertEqual(message.answers[0]['text'], 'Соединение с backend: OK')

    async def test_inline_button_posts_response_and_clears_markup(self):
        callback = FakeCallback('sgl:r:44')
        with patch.object(bot_module, 'get_user_language', AsyncMock(return_value='en')), patch.object(
            bot_module,
            'call_backend',
            AsyncMock(
                return_value={
                    'success': True,
                    'kind': 'login',
                    'accountId': 7,
                    'confirmationId': 'auth:1',
                    'status': 'rejected',
                    'language': 'en',
                }
            ),
        ) as call_backend:
            await bot_module.inline_login_decision(callback)

        call_backend.assert_awaited_once_with(
            'POST',
            '/api/telegram/bot/respond',
            {'telegramUserId': '12345', 'cacheId': 44, 'accept': False},
        )
        self.assertEqual(len(callback.answers), 1)
        self.assertTrue(callback.message.markup_removed)
        self.assertIn('login rejected', callback.message.answers[0]['text'])

    async def test_qr_command_shows_only_owned_account_choices(self):
        message = FakeMessage('/qr https://s.team/q/1/123')
        command = SimpleNamespace(args='https://s.team/q/1/123')
        with patch.object(bot_module, 'get_user_language', AsyncMock(return_value='en')), patch.object(
            bot_module,
            'call_backend',
            AsyncMock(return_value={'requestId': 81, 'accounts': [{'id': 7, 'alias': 'main'}], 'language': 'en'}),
        ) as call_backend:
            await bot_module.qr_command(message, command)

        call_backend.assert_awaited_once_with(
            'POST',
            '/api/telegram/bot/qr-login/start',
            {'telegramUserId': '12345', 'qrUrl': 'https://s.team/q/1/123'},
        )
        self.assertIn('Choose the Steam account', message.answers[0]['text'])
        keyboard = message.answers[0]['reply_markup']
        self.assertEqual(keyboard.inline_keyboard[0][0].callback_data, 'sgq:81:7')

    async def test_qr_button_approves_selected_account_only_once(self):
        callback = FakeCallback('sgq:81:7')
        with patch.object(bot_module, 'get_user_language', AsyncMock(return_value='en')), patch.object(
            bot_module,
            'call_backend',
            AsyncMock(return_value={'success': True, 'accountAlias': 'main', 'language': 'en', 'device': 'Chrome'}),
        ) as call_backend:
            await bot_module.qr_login_decision(callback)

        call_backend.assert_awaited_once_with(
            'POST',
            '/api/telegram/bot/qr-login/approve',
            {'telegramUserId': '12345', 'requestId': 81, 'accountId': 7},
        )
        self.assertTrue(callback.message.markup_removed)
        self.assertIn('QR login approved for main', callback.message.answers[0]['text'])


if __name__ == '__main__':
    unittest.main()
