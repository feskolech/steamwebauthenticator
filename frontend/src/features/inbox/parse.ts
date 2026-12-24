import type { InboxItem, TradeItem } from '../../types';

export type InboxKind = 'trade' | 'login' | 'market' | 'other';

/** The backend stores market listings as `trade`; only Steam's headline tells them apart. */
export function kindOf(item: Pick<InboxItem, 'kind' | 'headline'>): InboxKind {
  if (item.kind === 'login') {
    return 'login';
  }
  if (/^\s*(sell|selling|market|прода|лот)/i.test(item.headline)) {
    return 'market';
  }
  return item.kind === 'trade' ? 'trade' : 'other';
}

export type LoginInfo = { device: string; ip: string | null; place: string | null; platform: string | null };

const BROWSERS: Array<[RegExp, string]> = [
  [/Edg\//, 'Edge'],
  [/OPR\//, 'Opera'],
  [/YaBrowser\//, 'Yandex Browser'],
  [/Firefox\//, 'Firefox'],
  [/Chrome\//, 'Chrome'],
  [/Safari\//, 'Safari']
];
const SYSTEMS: Array<[RegExp, string]> = [
  [/Windows/, 'Windows'],
  [/iPhone|iPad/, 'iOS'],
  [/Android/, 'Android'],
  [/Mac OS X/, 'macOS'],
  [/Linux/, 'Linux']
];

/** Turns a browser user agent into "Edge · Windows"; other device names stay as they are. */
export function shortDevice(raw: string): string {
  if (!/^Mozilla\//.test(raw)) {
    return raw;
  }
  const find = (table: Array<[RegExp, string]>) => table.find(([pattern]) => pattern.test(raw))?.[1];
  return [find(BROWSERS), find(SYSTEMS)].filter(Boolean).join(' · ') || raw;
}

/** "IP: 1.2.3.4 | Location: City, Region, 49.43,32.06 | Platform: 2" → fields. */
export function parseLogin(item: Pick<InboxItem, 'headline' | 'summary'>): LoginInfo {
  const field = (name: string) => new RegExp(`${name}:\\s*([^|]+)`).exec(item.summary)?.[1].trim() ?? null;
  const place = field('Location')?.replace(/,?\s*-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?\s*$/, '') || null;
  return {
    device: shortDevice(item.headline.replace(/^Steam sign-in request( from )?/i, '').trim()),
    ip: field('IP'),
    place,
    platform: field('Platform')
  };
}

/** "AK-47, Gloves ×2" for one side of a trade. */
export const itemNames = (items: TradeItem[]): string =>
  items.map((item) => item.name + (item.amount > 1 ? ` ×${item.amount}` : '')).join(', ');

export const givesForNothing = (item: Pick<InboxItem, 'kind' | 'headline' | 'summary' | 'oneSided'>): boolean =>
  item.oneSided ?? (kindOf(item) === 'trade' && /receive nothing|nothing in return|ничего не получ/i.test(item.summary));
