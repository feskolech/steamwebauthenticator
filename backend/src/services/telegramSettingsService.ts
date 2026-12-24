import { env } from '../config/env';
import { execute, queryRows } from '../db/pool';

export const QUIET_PRESETS = ['off', '23-08', '01-08'] as const;
export type QuietPreset = (typeof QUIET_PRESETS)[number];

export type TelegramSettings = {
  trades: boolean;
  logins: boolean;
  market: boolean;
  sessionAlerts: boolean;
  quietPreset: QuietPreset;
  mutedAccountIds: number[];
};

export type NotificationKind = 'trade' | 'login' | 'market' | 'session';

type SettingsRow = {
  trades: number;
  logins: number;
  market: number;
  session_alerts: number;
  quiet_preset: QuietPreset;
};

const DEFAULTS: Omit<TelegramSettings, 'mutedAccountIds'> = {
  trades: true,
  logins: true,
  market: true,
  sessionAlerts: true,
  quietPreset: 'off'
};

export async function getTelegramSettings(userId: number): Promise<TelegramSettings> {
  const [rows, mutes] = await Promise.all([
    queryRows<SettingsRow[]>(
      `SELECT trades, logins, market, session_alerts, quiet_preset
       FROM telegram_notification_settings WHERE user_id = ? LIMIT 1`,
      [userId]
    ),
    queryRows<{ account_id: number }[]>('SELECT account_id FROM telegram_account_mutes WHERE user_id = ?', [userId])
  ]);
  const row = rows?.[0];
  return {
    ...(row
      ? {
          trades: Boolean(row.trades),
          logins: Boolean(row.logins),
          market: Boolean(row.market),
          sessionAlerts: Boolean(row.session_alerts),
          quietPreset: row.quiet_preset
        }
      : DEFAULTS),
    mutedAccountIds: (mutes ?? []).map((mute) => Number(mute.account_id))
  };
}

export async function updateTelegramSettings(
  userId: number,
  patch: Partial<Omit<TelegramSettings, 'mutedAccountIds'>>
): Promise<TelegramSettings> {
  const next = { ...(await getTelegramSettings(userId)), ...patch };
  await execute(
    `INSERT INTO telegram_notification_settings (user_id, trades, logins, market, session_alerts, quiet_preset)
     VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE trades = VALUES(trades), logins = VALUES(logins), market = VALUES(market),
       session_alerts = VALUES(session_alerts), quiet_preset = VALUES(quiet_preset)`,
    [userId, next.trades, next.logins, next.market, next.sessionAlerts, next.quietPreset]
  );
  return next;
}

export async function setAccountMuted(userId: number, accountId: number, muted: boolean): Promise<void> {
  await execute(
    muted
      ? 'INSERT IGNORE INTO telegram_account_mutes (user_id, account_id) VALUES (?, ?)'
      : 'DELETE FROM telegram_account_mutes WHERE user_id = ? AND account_id = ?',
    [userId, accountId]
  );
}

function hourIn(timeZone: string, at: Date): number {
  return Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone }).format(at));
}

export function isQuiet(preset: QuietPreset, at: Date, timeZone = env.APP_TIMEZONE): boolean {
  if (preset === 'off') {
    return false;
  }
  const [from, to] = preset.split('-').map(Number);
  const hour = hourIn(timeZone, at);
  return from < to ? hour >= from && hour < to : hour >= from || hour < to;
}

/** A broken session needs its owner, so those alerts ignore mutes and quiet hours; only their own switch counts. */
export function shouldNotify(
  settings: TelegramSettings,
  kind: NotificationKind,
  accountId: number,
  at: Date = new Date(),
  timeZone = env.APP_TIMEZONE
): boolean {
  if (kind === 'session') {
    return settings.sessionAlerts;
  }
  const enabled = { trade: settings.trades, login: settings.logins, market: settings.market }[kind];
  return enabled && !settings.mutedAccountIds.includes(accountId) && !isQuiet(settings.quietPreset, at, timeZone);
}

/** Like getTelegramSettings, but a database hiccup must never swallow a notification. */
export async function getTelegramSettingsSafe(userId: number): Promise<TelegramSettings> {
  try {
    return await getTelegramSettings(userId);
  } catch {
    return { ...DEFAULTS, mutedAccountIds: [] };
  }
}
