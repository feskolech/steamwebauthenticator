import { env } from '../config/env';
import { execute, queryRows } from '../db/pool';
import { escapeHtml } from '../utils/html';
import { resolveTelegramLanguage, type TelegramLanguage } from './telegramCopy';
import { editTelegramMessage, sendTelegramMessage, type InlineKeyboard } from './telegramService';
import {
  getTelegramSettingsSafe,
  shouldNotify,
  type NotificationKind
} from './telegramSettingsService';
import { isMarketListing, isOneSided, readDetails, type TradeDetails, type TradeItem } from './tradeDetailsService';

export type CardItem = {
  cacheId: number;
  alias: string;
  kind: string;
  headline: string;
  summary: string | null;
  details: TradeDetails | null;
};
export type CardState = 'pending' | 'confirmed' | 'rejected' | 'expired';
export type ResolvedBy = 'web' | 'telegram' | 'auto' | 'api';

const MAX_ITEMS = 10;

const COPY = {
  ru: {
    trade: '💱 Обмен', login: '🔐 Вход', market: '🏷 Маркет', other: '❔ Запрос',
    give: 'Отдаёте', receive: 'Получаете', nothing: 'ничего', more: (n: number) => `и ещё ${n}`,
    oneSided: '⚠️ Вы ничего не получаете взамен',
    loginWarning: 'Разрешайте, только если входите сами.',
    device: 'Устройство', place: 'Место',
    confirmed: '✅ Подтверждено', rejected: '❌ Отклонено', expired: '⌛ Запрос истёк или уже решён в Steam',
    at: (time: string) => ` в ${time}`,
    by: { web: 'сайт', telegram: 'Telegram', auto: 'автоматически', api: 'API' },
    approve: '✅ Подтвердить', allow: '✅ Это я, разрешить', reject: '❌ Отклонить'
  },
  en: {
    trade: '💱 Trade', login: '🔐 Sign-in', market: '🏷 Market', other: '❔ Request',
    give: 'You give', receive: 'You get', nothing: 'nothing', more: (n: number) => `and ${n} more`,
    oneSided: '⚠️ You get nothing in return',
    loginWarning: 'Allow only if you are signing in yourself.',
    device: 'Device', place: 'Location',
    confirmed: '✅ Approved', rejected: '❌ Rejected', expired: '⌛ Expired or already handled in Steam',
    at: (time: string) => ` at ${time}`,
    by: { web: 'site', telegram: 'Telegram', auto: 'automatically', api: 'API' },
    approve: '✅ Approve', allow: '✅ It’s me, allow', reject: '❌ Reject'
  }
} as const;

const BROWSERS: Array<[RegExp, string]> = [
  [/Edg\//, 'Edge'], [/OPR\//, 'Opera'], [/YaBrowser\//, 'Yandex Browser'],
  [/Firefox\//, 'Firefox'], [/Chrome\//, 'Chrome'], [/Safari\//, 'Safari']
];
const SYSTEMS: Array<[RegExp, string]> = [
  [/Windows/, 'Windows'], [/iPhone|iPad/, 'iOS'], [/Android/, 'Android'], [/Mac OS X/, 'macOS'], [/Linux/, 'Linux']
];

function shortDevice(raw: string): string {
  if (!raw.startsWith('Mozilla/')) {
    return raw;
  }
  const find = (table: Array<[RegExp, string]>) => table.find(([pattern]) => pattern.test(raw))?.[1];
  return [find(BROWSERS), find(SYSTEMS)].filter(Boolean).join(' · ') || raw;
}

export function cardKind(item: Pick<CardItem, 'kind' | 'headline'>): 'trade' | 'login' | 'market' | 'other' {
  if (item.kind === 'login') {
    return 'login';
  }
  return isMarketListing(item.kind, item.headline) ? 'market' : item.kind === 'trade' ? 'trade' : 'other';
}

function itemList(lang: TelegramLanguage, items: TradeItem[]): string {
  if (items.length === 0) {
    return COPY[lang].nothing;
  }
  const names = items.slice(0, MAX_ITEMS).map((item) => escapeHtml(item.name) + (item.amount > 1 ? ` ×${item.amount}` : ''));
  if (items.length > MAX_ITEMS) {
    names.push(COPY[lang].more(items.length - MAX_ITEMS));
  }
  return names.join(', ');
}

function body(lang: TelegramLanguage, item: CardItem): string[] {
  const copy = COPY[lang];
  if (item.kind === 'login') {
    const field = (name: string) => new RegExp(`${name}:\\s*([^|]+)`).exec(item.summary ?? '')?.[1].trim();
    const device = shortDevice(item.headline.replace(/^Steam sign-in request( from )?/i, '').trim());
    const place = field('Location')?.replace(/,?\s*-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?\s*$/, '');
    return [
      device && `${copy.device}: ${escapeHtml(device)}`,
      field('IP') && `IP: ${escapeHtml(field('IP')!)}`,
      place && `${copy.place}: ${escapeHtml(place)}`
    ].filter((line): line is string => Boolean(line));
  }
  const lines = [escapeHtml(item.headline)];
  if (item.details) {
    lines.push(`${copy.give}: ${itemList(lang, item.details.give)}`, `${copy.receive}: ${itemList(lang, item.details.receive)}`);
  } else if (item.summary) {
    lines.push(escapeHtml(item.summary.slice(0, 1500)));
  }
  return lines;
}

/** The one place that lays out a request: notifications, the bot's inbox and finished cards all use it. */
export function renderConfirmationCard(
  language: string | null | undefined,
  item: CardItem,
  state: CardState = 'pending',
  resolved?: { by: ResolvedBy | null; at: Date }
): string {
  const lang = resolveTelegramLanguage(language);
  const copy = COPY[lang];
  const lines = [`<b>${copy[cardKind(item)]} · ${escapeHtml(item.alias)}</b>`, ...body(lang, item)];

  if (state === 'pending') {
    if (isOneSided(item)) {
      lines.push('', copy.oneSided);
    } else if (item.kind === 'login') {
      lines.push('', copy.loginWarning);
    }
  } else if (state === 'expired') {
    lines.push('', copy.expired);
  } else {
    const time = resolved
      ? copy.at(
          new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: env.APP_TIMEZONE }).format(resolved.at)
        )
      : '';
    lines.push('', `${copy[state]}${time}${resolved?.by ? ` · ${copy.by[resolved.by]}` : ''}`);
  }
  return lines.join('\n');
}

export function cardKeyboard(language: string | null | undefined, item: Pick<CardItem, 'cacheId' | 'kind'>): InlineKeyboard {
  const copy = COPY[resolveTelegramLanguage(language)];
  return [
    [
      { text: item.kind === 'login' ? copy.allow : copy.approve, callbackData: `i:${item.cacheId}:a` },
      { text: copy.reject, callbackData: `i:${item.cacheId}:r` }
    ]
  ];
}

export type CardOwner = { userId: number; accountId: number; telegramUserId: string; language: string | null };

/** Sends a request card if its owner wants it, and remembers the message so it can be finished later. */
export async function sendConfirmationCard(
  owner: CardOwner,
  item: CardItem,
  extra: { text?: string; delayedText?: { build: () => string; delayMs: number } } = {}
): Promise<boolean> {
  const kind = cardKind(item);
  const topic: NotificationKind = kind === 'other' ? 'trade' : kind;
  if (!shouldNotify(await getTelegramSettingsSafe(owner.userId), topic, owner.accountId)) {
    return false;
  }
  const text = renderConfirmationCard(owner.language, item) + (extra.text ? `\n\n${extra.text}` : '');
  await sendTelegramMessage(owner.telegramUserId, text, {
    inlineKeyboard: cardKeyboard(owner.language, item),
    onSent: (messageId) => {
      execute('INSERT INTO telegram_messages (chat_id, message_id, confirmation_cache_id) VALUES (?, ?, ?)', [
        owner.telegramUserId,
        messageId,
        item.cacheId
      ]).catch((error: unknown) => {
        console.error('Failed to remember a Telegram card:', error instanceof Error ? error.message : 'unknown error');
      });
    }
  });
  if (extra.delayedText) {
    void sendTelegramMessage(owner.telegramUserId, extra.delayedText.build, { delayMs: extra.delayedText.delayMs });
  }
  return true;
}

type OpenCardRow = {
  id: number;
  chat_id: string | number;
  message_id: string | number;
  cache_id: number;
  kind: string;
  headline: string;
  summary: string | null;
  details_json: unknown;
  status: 'confirmed' | 'rejected' | 'expired';
  resolved_by: ResolvedBy | null;
  updated_at: Date | string;
  alias: string;
  language: string | null;
};

/**
 * Removes the buttons from every card whose request is settled, wherever that happened. It compares stored cards
 * with the current rows, so a card missed by a restart or a race is finished on the next call. Never throws.
 */
export async function finishResolvedCards(): Promise<void> {
  try {
    const rows = await queryRows<OpenCardRow[]>(
      `SELECT m.id, m.chat_id, m.message_id, c.id AS cache_id, c.kind, c.headline, c.summary, c.details_json,
              c.status, c.resolved_by, c.updated_at, a.alias, u.language
       FROM telegram_messages m
       JOIN confirmations_cache c ON c.id = m.confirmation_cache_id
       JOIN user_accounts a ON a.id = c.account_id
       JOIN users u ON u.id = a.user_id
       WHERE m.finished_at IS NULL AND c.status IN ('confirmed', 'rejected', 'expired')
       LIMIT 50`
    );
    for (const row of rows ?? []) {
      const claimed = await execute(
        'UPDATE telegram_messages SET finished_at = UTC_TIMESTAMP() WHERE id = ? AND finished_at IS NULL',
        [row.id]
      );
      if (claimed.affectedRows === 0) {
        continue;
      }
      const item: CardItem = {
        cacheId: Number(row.cache_id),
        alias: row.alias,
        kind: row.kind,
        headline: row.headline,
        summary: row.summary,
        details: readDetails(row.details_json)
      };
      editTelegramMessage(
        row.chat_id,
        row.message_id,
        renderConfirmationCard(row.language, item, row.status, { by: row.resolved_by, at: new Date(row.updated_at) })
      );
    }
  } catch (error) {
    console.error('Failed to finish Telegram cards:', error instanceof Error ? error.message : 'unknown error');
  }
}
