"""Runs inside the bot container after a real install: every bot screen against the real backend and MySQL."""
import asyncio

from app import api


async def main() -> None:
    user = 777
    data = await api.overview(user)
    account = data['accounts'][0]
    assert account['alias'] == 'smoke' and len(account['code']) == 5, account
    assert data['pendingTotal'] == 4, data

    items = (await api.inbox(user))['items']
    assert [item['kind'] for item in items] == ['trade', 'login', 'market', 'trade'], items
    assert [item['bulk'] for item in items] == [True, False, True, False], items
    assert 'AWP | Asiimov' in items[0]['text'], items[0]
    assert len((await api.inbox(user, account['id']))['items']) == 4

    try:
        await api.respond(user, items[3]['cacheId'], True)
        raise AssertionError('a one-sided trade must need a second tap')
    except api.BackendError as err:
        assert err.code == 'NEEDS_SECOND_TAP', err

    settings = await api.settings(user, {'quietPreset': '23-08', 'market': False, 'language': 'ru'})
    assert (settings['quietPreset'], settings['market'], settings['trades'], settings['language']) == ('23-08', False, True, 'ru')
    assert (await api.settings(user))['quietPreset'] == '23-08'

    await api.patch_account(user, account['id'], muted=True, autoTrades='incoming_only', autoLogins=False)
    changed = (await api.overview(user))['accounts'][0]
    assert (changed['muted'], changed['autoTrades']) == (True, 'incoming_only'), changed
    await api.close_session()
    print('bot API smoke test passed')


asyncio.run(main())
