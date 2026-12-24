jest.mock('../src/db/pool', () => ({ queryRows: jest.fn(async () => []), execute: jest.fn() }));

import { getTelegramSettings, isQuiet, shouldNotify, type TelegramSettings } from '../src/services/telegramSettingsService';

const msk = (time: string) => new Date(`2026-12-24T${time}:00+03:00`);
const settings = (over: Partial<TelegramSettings> = {}): TelegramSettings => ({
  trades: true,
  logins: true,
  market: true,
  sessionAlerts: true,
  quietPreset: 'off',
  mutedAccountIds: [],
  ...over
});
const TZ = 'Europe/Moscow';

describe('telegram notification settings', () => {
  it('everything is on by default', async () => {
    await expect(getTelegramSettings(1)).resolves.toEqual(settings());
  });

  it('quiet hours wrap around midnight', () => {
    expect(['23:30', '02:00', '07:59'].map((time) => isQuiet('23-08', msk(time), TZ))).toEqual([true, true, true]);
    expect(['08:00', '12:00', '22:59'].map((time) => isQuiet('23-08', msk(time), TZ))).toEqual([false, false, false]);
    expect(['00:30', '01:00', '08:00'].map((time) => isQuiet('01-08', msk(time), TZ))).toEqual([false, true, false]);
  });

  it('mutes, topics and quiet hours silence requests but never session alerts', () => {
    const quiet = settings({ quietPreset: '23-08', mutedAccountIds: [5] });
    expect(shouldNotify(quiet, 'trade', 5, msk('12:00'), TZ)).toBe(false);
    expect(shouldNotify(quiet, 'trade', 6, msk('12:00'), TZ)).toBe(true);
    expect(shouldNotify(quiet, 'login', 6, msk('02:00'), TZ)).toBe(false);
    expect(shouldNotify(quiet, 'session', 5, msk('02:00'), TZ)).toBe(true);
    expect(shouldNotify(settings({ market: false }), 'market', 6, msk('12:00'), TZ)).toBe(false);
    expect(shouldNotify(settings({ sessionAlerts: false }), 'session', 6, msk('12:00'), TZ)).toBe(false);
  });
});
