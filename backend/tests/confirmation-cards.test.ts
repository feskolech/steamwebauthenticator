jest.mock('../src/db/pool', () => ({ queryRows: jest.fn(), execute: jest.fn() }));
jest.mock('../src/services/telegramService', () => ({ sendTelegramMessage: jest.fn(), editTelegramMessage: jest.fn() }));

import { execute, queryRows } from '../src/db/pool';
import { finishResolvedCards, renderConfirmationCard, sendConfirmationCard, type CardItem } from '../src/services/confirmationCards';
import { editTelegramMessage, sendTelegramMessage } from '../src/services/telegramService';

const item = (over: Partial<CardItem> = {}): CardItem => ({
  cacheId: 44,
  alias: 'a<b',
  kind: 'trade',
  headline: 'Dimon & Co',
  summary: 'AK-47 | Redline',
  details: null,
  ...over
});
const owner = { userId: 3, accountId: 7, telegramUserId: '555', language: 'ru' };
const queries = queryRows as jest.Mock;
const run = execute as jest.Mock;
let settings: unknown[];
let open: unknown[];

beforeEach(() => {
  jest.clearAllMocks();
  settings = [];
  open = [];
  queries.mockImplementation(async (sql: string) =>
    /telegram_notification_settings/.test(sql) ? settings : /FROM telegram_messages/.test(sql) ? open : []
  );
  run.mockResolvedValue({ affectedRows: 1 });
});

describe('request cards', () => {
  it('escapes everything and lists both sides of a trade', () => {
    const text = renderConfirmationCard(
      'ru',
      item({ details: { give: [{ name: 'AK <1>', color: null, amount: 2 }], receive: [{ name: 'AWP', color: null, amount: 1 }] } })
    );
    expect(text).toBe('<b>💱 Обмен · a&lt;b</b>\nDimon &amp; Co\nОтдаёте: AK &lt;1&gt; ×2\nПолучаете: AWP');
  });

  it('warns about one-sided trades and shows where a sign-in comes from', () => {
    expect(renderConfirmationCard('ru', item({ details: { give: [{ name: 'K', color: null, amount: 1 }], receive: [] } }))).toContain(
      '⚠️ Вы ничего не получаете взамен'
    );
    const login = renderConfirmationCard(
      'en',
      item({
        kind: 'login',
        headline: 'Steam sign-in request from Mozilla/5.0 (Windows NT 10.0) Chrome/1.0 Safari/1 Edg/1',
        summary: 'IP: 1.2.3.4 | Location: Minsk, Region, 53.9,27.5 | Platform: 2'
      })
    );
    expect(login).toContain('Device: Edge · Windows\nIP: 1.2.3.4\nLocation: Minsk, Region\n');
  });

  it('shows how a request ended, in the configured time zone', () => {
    const at = new Date('2026-12-24T11:32:00Z');
    expect(renderConfirmationCard('ru', item(), 'confirmed', { by: 'web', at })).toMatch(/✅ Подтверждено в 14:32 · сайт$/);
    expect(renderConfirmationCard('ru', item(), 'rejected', { by: null, at })).toMatch(/❌ Отклонено в 14:32$/);
    expect(renderConfirmationCard('ru', item(), 'expired', { by: null, at })).toMatch(/⌛ Запрос истёк/);
  });

  it('remembers a sent card, and sends nothing when the topic is off', async () => {
    await expect(sendConfirmationCard(owner, item())).resolves.toBe(true);
    const options = (sendTelegramMessage as jest.Mock).mock.calls[0][2];
    expect(options.inlineKeyboard[0].map((button: { callbackData: string }) => button.callbackData)).toEqual(['i:44:a', 'i:44:r']);
    options.onSent(901);
    expect(run).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO telegram_messages'), ['555', 901, 44]);

    settings = [{ trades: 0, logins: 1, market: 1, session_alerts: 1, quiet_preset: 'off' }];
    (sendTelegramMessage as jest.Mock).mockClear();
    await expect(sendConfirmationCard(owner, item())).resolves.toBe(false);
    expect(sendTelegramMessage).not.toHaveBeenCalled();
  });

  it('finishes every open card of a settled request once', async () => {
    const row = {
      id: 1, chat_id: '555', message_id: '901', cache_id: 44, kind: 'trade', headline: 'X', summary: 's', details_json: null,
      status: 'confirmed', resolved_by: 'web', updated_at: new Date(), alias: 'main', language: 'ru'
    };
    open = [row, { ...row, id: 2, message_id: '902' }];
    run.mockResolvedValueOnce({ affectedRows: 1 }).mockResolvedValueOnce({ affectedRows: 0 });
    await finishResolvedCards();
    expect(editTelegramMessage).toHaveBeenCalledTimes(1);
    expect(editTelegramMessage).toHaveBeenCalledWith('555', '901', expect.stringMatching(/· сайт$/));
  });

  it('a database failure never reaches the caller', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    queries.mockRejectedValue(new Error('down'));
    await expect(finishResolvedCards()).resolves.toBeUndefined();
    error.mockRestore();
  });
});
