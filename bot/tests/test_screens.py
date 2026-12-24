import asyncio
import io
import unittest
from unittest.mock import AsyncMock, patch

from aiogram.methods import AnswerCallbackQuery, EditMessageReplyMarkup, EditMessageText, SendMessage

from app import api
from app.api import BackendError
from app.screens import codes, qr
from tests.fakes import World, account, buttons_of, inbox, make_message, overview, request

BROKEN = {'status': 'broken', 'canApproveQr': False, 'reason': 'revoked'}


class ScreenTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.w = World()

    async def asyncTearDown(self):
        for task in list(codes._refreshers.values()):
            task.cancel()
        codes._refreshers.clear()

    # ---------- menu ----------
    async def test_menu_shows_problems_and_pending(self):
        self.w.backend['GET overview'] = overview(account(pending=2), account(12, 'a<b', health=BROKEN))
        for command in ('/start', '/menu', '/status'):
            await self.w.say(command)
            self.assertIsInstance(self.w.screen, SendMessage)
        self.assertIn('Аккаунтов: 2, в порядке: 1', self.w.screen.text)
        self.assertIn('🔴 <b>a&lt;b</b>: Steam отозвал сессию', self.w.screen.text)
        self.assertEqual(self.w.buttons['📥 Входящие · 2'], 'm:inbox')

    async def test_menu_button_edits_in_place(self):
        self.w.backend['GET overview'] = overview(account())
        await self.w.tap('m:menu')
        self.assertIsInstance(self.w.screen, EditMessageText)
        self.assertEqual(self.w.sent(SendMessage), [])

    async def test_unlinked_user_gets_instructions(self):
        self.w.backend['GET overview'] = BackendError('No linked user for telegram id', 404)
        await self.w.say('/start')
        self.assertIn('/add=КОД', self.w.screen.text)

    async def test_group_chats_are_ignored(self):
        self.w.backend['GET overview'] = overview(account())
        await self.w.say('/codes', chat_type='group')
        await self.w.tap('m:codes', chat_type='supergroup')
        self.assertEqual((self.w.telegram.calls, self.w.requests), ([], []))

    async def test_deleted_menu_is_sent_again(self):
        self.w.backend['GET overview'] = overview(account())
        self.w.telegram.edit_error = 'Bad Request: message to edit not found'
        await self.w.tap('m:menu')
        self.assertIsInstance(self.w.screen, SendMessage)
        self.w.telegram.edit_error = 'Bad Request: message is not modified'
        await self.w.tap('m:menu')
        self.assertEqual(self.w.sent(SendMessage), [])

    async def test_site_login_and_linking(self):
        self.w.backend.update({'POST oauth': {'language': 'ru'}, 'POST link': {'language': 'ru'}, 'GET overview': overview()})
        await self.w.say('/start login_ABC123')
        self.assertEqual(self.w.posted('oauth')[0]['code'], 'ABC123')
        for text in ('/add=LINK42', '/add LINK42'):
            await self.w.say(text)
            self.assertEqual(self.w.posted('link')[0]['code'], 'LINK42')
        await self.w.say('/add')
        self.assertEqual(self.w.posted('link'), [])

    async def test_unknown_text_and_old_buttons_open_the_menu(self):
        self.w.backend['GET overview'] = overview(account())
        await self.w.say('привет')
        self.assertIn('m:codes', self.w.buttons.values())
        await self.w.tap('sgq:1:2')
        self.assertIn('m:codes', self.w.buttons.values())

    # ---------- codes ----------
    async def test_codes_refresh_then_return_to_the_menu(self):
        self.w.backend['GET overview'] = overview(account(alias='a<b'), account(12, code=None, health=BROKEN))
        clock = [0.0]

        async def sleep(seconds):
            clock[0] += seconds

        with patch.object(api, 'call', self.w._call), patch.object(codes.asyncio, 'sleep', sleep), patch.object(
            codes.time, 'monotonic', lambda: clock[0]
        ):
            await codes._refresh(make_message(77, self.w.bot), 12345, 5)
        edits = self.w.sent(EditMessageText)
        self.assertIn('<b>a&lt;b</b>  <code>AB12C</code>', edits[0].text)
        self.assertIn('🔴', edits[0].text)
        self.assertNotIn('<code>', edits[-1].text)
        self.assertGreater(len(edits), 3)
        self.assertLess(clock[0], 180)

    async def test_refresh_ends_when_the_message_is_gone(self):
        self.w.backend['GET overview'] = overview(account())
        self.w.telegram.edit_error = 'Bad Request: message to edit not found'
        with patch.object(api, 'call', self.w._call), patch.object(codes.asyncio, 'sleep', AsyncMock()):
            await asyncio.wait_for(codes._refresh(make_message(77, self.w.bot), 12345, 5), 2)
        self.assertEqual(len(self.w.sent(EditMessageText)), 1)

    async def test_leaving_the_codes_screen_stops_the_refresh(self):
        self.w.backend.update({'GET overview': overview(account()), 'GET inbox': inbox()})
        await self.w.tap('m:codes')
        task = codes._refreshers[(12345, 77)]
        await self.w.tap('m:codes')
        self.assertEqual(len(codes._refreshers), 1)
        await self.w.tap('m:inbox')
        await asyncio.sleep(0)
        self.assertTrue(task.cancelled())
        self.assertEqual(codes._refreshers, {})

    # ---------- inbox ----------
    async def test_inbox_pages_and_clamps(self):
        self.w.backend['GET inbox'] = inbox(request(1), request(2, kind='login', bulk=False), request(3))
        await self.w.tap('m:inbox')
        self.assertEqual(self.w.screen.text, 'card 1')
        self.assertEqual((self.w.buttons['▶'], self.w.buttons['◀']), ('ip:0:1', 'ip:0:2'))
        self.assertEqual(self.w.buttons['✅ Подтвердить все · 2'], 'ia:11')
        await self.w.tap('ip:0:1')
        self.assertEqual(self.w.buttons['✅ Это я, разрешить'], 'i:2:a:0:1')
        self.assertNotIn('ia:11', self.w.buttons.values())
        await self.w.tap('ip:0:9')
        self.assertEqual(self.w.screen.text, 'card 3')

    async def test_empty_inbox(self):
        self.w.backend['GET inbox'] = inbox()
        await self.w.tap('m:inbox')
        self.assertIn('Входящие пусты', self.w.screen.text)

    async def test_deciding_on_the_screen_shows_the_next_request(self):
        self.w.backend.update({'POST respond': {'success': True}, 'GET inbox': inbox(request(2))})
        await self.w.tap('i:1:r:0:0')
        self.assertEqual(self.w.posted('respond')[0], {'telegramUserId': '12345', 'cacheId': 1, 'accept': False, 'sure': False})
        self.assertEqual(self.w.screen.text, '❌ Отклонено\n\ncard 2')
        self.assertIsInstance(self.w.telegram.calls[0], AnswerCallbackQuery)

    async def test_deciding_on_a_card_only_removes_its_buttons(self):
        self.w.backend['POST respond'] = {'success': True}
        for data in ('i:44:a', 'sgl:a:44'):
            await self.w.tap(data)
            self.assertEqual(self.w.posted('respond')[0]['cacheId'], 44)
            self.assertIsNone(self.w.sent(EditMessageReplyMarkup)[0].reply_markup)
            self.assertEqual(self.w.sent(SendMessage), [])

    async def test_stale_card(self):
        self.w.backend['POST respond'] = BackendError('gone', 409, 'CONFIRMATION_GONE')
        await self.w.tap('i:44:a')
        self.assertEqual((len(self.w.sent(EditMessageReplyMarkup)), self.w.sent(SendMessage)), (1, []))

    async def test_failure_keeps_the_card_usable(self):
        self.w.backend['POST respond'] = BackendError('x', 502, 'STEAM_UNAVAILABLE')
        await self.w.tap('i:44:a')
        self.assertEqual(self.w.sent(EditMessageReplyMarkup), [])
        self.assertIn('Steam временно не отвечает', self.w.screen.text)

    async def test_one_sided_trade_needs_a_second_tap(self):
        self.w.backend['POST respond'] = lambda _path, body: (
            {'success': True} if body['sure'] else BackendError('x', 409, 'NEEDS_SECOND_TAP')
        )
        await self.w.tap('i:44:a')
        buttons = buttons_of(self.w.sent(EditMessageReplyMarkup)[0].reply_markup)
        self.assertEqual(sorted(buttons.values()), ['i:44:n', 'i:44:r', 'i:44:s'])
        await self.w.tap('i:44:n')
        self.assertEqual(self.w.posted('respond'), [])
        self.assertIn('i:44:a', buttons_of(self.w.sent(EditMessageReplyMarkup)[0].reply_markup).values())
        await self.w.tap('i:44:s')
        self.assertTrue(self.w.posted('respond')[0]['sure'])

    async def test_approve_all_asks_first(self):
        self.w.backend.update({'GET inbox': inbox(request(1), request(2), request(3, bulk=False)), 'POST confirm-all': {'confirmed': 1, 'failed': 1}})
        await self.w.tap('ia:11')
        self.assertIn('Подтвердить 2 шт.', self.w.screen.text)
        self.assertEqual((self.w.posted('confirm-all'), self.w.buttons), ([], {'Да': 'y:all:11', 'Нет': 'ip:11:0'}))
        await self.w.tap('y:all:11')
        self.assertEqual(self.w.posted('confirm-all'), [{'telegramUserId': '12345', 'accountId': 11}])
        self.assertIn('Подтверждено: 1\nНе получилось: 1', self.w.screen.text)

    # ---------- QR ----------
    QR = {'language': 'ru', 'requestId': 7, 'accounts': [{'id': 11, 'alias': 'main', 'canApproveQr': True}, {'id': 12, 'alias': 'dead', 'canApproveQr': False}]}

    async def test_link_anywhere_in_a_message_starts_the_flow(self):
        self.w.backend['POST qr-login/start'] = self.QR
        for text in ('вот: https://s.team/q/1/99 жду', '/qr s.team/q/1/99'):
            await self.w.say(text)
            self.assertEqual(self.w.posted('qr-login/start')[0]['qrUrl'], 'https://s.team/q/1/99')
        self.assertEqual((self.w.buttons['main'], self.w.buttons['🔒 dead']), ('q:7:11', 'qx'))

    async def test_photo_and_image_file(self):
        self.w.backend['POST qr-login/start'] = self.QR
        photo = [{'file_id': 'f', 'file_unique_id': 'u', 'width': 1, 'height': 1}]
        document = {'file_id': 'f', 'file_unique_id': 'u', 'mime_type': 'image/png'}
        for fields in ({'photo': photo}, {'document': document}):
            with patch('aiogram.Bot.download', AsyncMock(return_value=io.BytesIO(b'x'))), patch.object(
                qr, 'decode_qr_image', return_value='https://s.team/q/1/99'
            ):
                await self.w._feed(message=make_message(1, **fields))
            self.assertIn('q:7:11', self.w.buttons.values())
        with patch('aiogram.Bot.download', AsyncMock(return_value=io.BytesIO(b'x'))), patch.object(
            qr, 'decode_qr_image', return_value='https://evil.example/q/1/99'
        ):
            await self.w._feed(message=make_message(1, photo=photo))
        self.assertIn('не найден', self.w.screen.text)

    async def test_unavailable_account_only_explains(self):
        await self.w.tap('qx')
        self.assertTrue(self.w.sent(AnswerCallbackQuery)[0].show_alert)
        self.assertEqual(self.w.posted(''), [])

    async def test_qr_result_and_failure(self):
        self.w.backend['POST qr-login/approve'] = {'accountAlias': 'a<b', 'device': 'PC-25', 'ip': '1.2.3.4', 'location': None}
        await self.w.tap('q:7:11')
        self.assertEqual(self.w.screen.text, '✅ <b>a&lt;b</b>: вход разрешён\nPC-25 · 1.2.3.4')
        self.w.backend['POST qr-login/approve'] = BackendError('x', 410, 'QR_EXPIRED')
        await self.w.tap('q:7:11')
        self.assertIn('QR-код истёк', self.w.screen.text)

    # ---------- accounts and settings ----------
    async def test_account_screen_offers_reconnect_only_with_a_public_address(self):
        broken = account(12, health=BROKEN, pending=1)
        self.w.backend['GET overview'] = overview(broken)
        await self.w.tap('m:account:12')
        self.assertEqual(self.w.buttons['🔧 Переподключить на сайте'], 'https://steam.example.com/accounts/12')
        self.assertEqual(self.w.buttons['📥 Входящие · 1'], 'ip:12:0')
        self.w.backend['GET overview'] = overview(broken, app_url='http://localhost:3100')
        await self.w.tap('m:account:12')
        self.assertNotIn('🔧 Переподключить на сайте', self.w.buttons)
        self.assertIn('Переподключите аккаунт на сайте', self.w.screen.text)

    async def test_risky_switches_ask_first(self):
        self.w.backend.update({'GET overview': overview(account()), 'PATCH accounts/11': {'success': True}})
        for data in ('ac:11:t:all', 'ac:11:l:1'):
            await self.w.tap(data)
            self.assertEqual(self.w.posted('accounts'), [])
            self.assertEqual(self.w.buttons, {'Да': f'{data}:y', 'Нет': 'm:account:11'})
        await self.w.tap('ac:11:l:1:y')
        self.assertEqual(self.w.posted('accounts'), [{'telegramUserId': '12345', 'autoLogins': True}])
        await self.w.tap('ac:11:t:incoming_only')
        self.assertEqual(self.w.posted('accounts'), [{'telegramUserId': '12345', 'autoTrades': 'incoming_only'}])
        await self.w.tap('ac:11:m:1')
        self.assertEqual(self.w.posted('accounts'), [{'telegramUserId': '12345', 'muted': True}])

    async def test_settings(self):
        state = {'language': 'ru', 'timeZone': 'Europe/Moscow', 'trades': True, 'logins': True, 'market': False, 'sessionAlerts': True, 'quietPreset': 'off'}
        self.w.backend.update({'GET settings': state, 'PATCH settings': lambda _path, patch: {**state, **patch}})
        await self.w.tap('m:settings')
        self.assertEqual((self.w.buttons['✅ Обмены'], self.w.buttons['⬜ Маркет']), ('s:trades:0', 's:market:1'))
        await self.w.tap('s:quiet:23-08')
        self.assertEqual(self.w.posted('settings'), [{'quietPreset': '23-08'}])
        self.assertIn('Тихие часы: 23–08', self.w.screen.text)
        await self.w.tap('s:lang:en')
        self.assertIn('Notification settings', self.w.screen.text)
        await self.w.tap('s:role:1')
        self.assertEqual(self.w.posted('settings'), [])
