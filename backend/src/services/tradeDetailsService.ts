import axios from 'axios';
import { execute } from '../db/pool';
import { resolveAccessToken, type SteamConfirmation } from './steamService';
import type { SessionContext } from './steamSessionManager';

export type TradeItem = { name: string; color: string | null; amount: number; icon?: string | null };
export type TradeDetails = { give: TradeItem[]; receive: TradeItem[] };

type RawAsset = { classid?: unknown; instanceid?: unknown; amount?: unknown };
type RawDescription = RawAsset & { market_hash_name?: unknown; name?: unknown; name_color?: unknown; icon_url?: unknown };

const TIMEOUT_MS = 6000;
const ICON_BASE = 'https://community.cloudflare.steamstatic.com/economy/image';

function itemIcon(path: unknown): string | null {
  return typeof path === 'string' && /^[\w-]{1,400}$/.test(path) ? `${ICON_BASE}/${path}/128fx128f` : null;
}

/** Market listings are stored as `trade` too; only Steam's headline tells them apart. */
export function isMarketListing(kind: string, headline: string): boolean {
  return kind === 'trade' && /^\s*(sell|selling|market|прода|лот)/i.test(headline);
}

/** The owner gives something away and gets nothing back: such requests always need a second look. */
export function isOneSided(item: { kind: string; headline: string; summary: string | null; details: TradeDetails | null }): boolean {
  if (item.kind !== 'trade' || isMarketListing(item.kind, item.headline)) {
    return false;
  }
  if (item.details) {
    return item.details.give.length > 0 && item.details.receive.length === 0;
  }
  return /receive nothing|nothing in return|ничего не получ/i.test(item.summary ?? '');
}

export function parseTradeOffer(body: unknown): TradeDetails | null {
  const response = (body as { response?: { offer?: Record<string, unknown>; descriptions?: RawDescription[] } } | null)?.response;
  const offer = response?.offer;
  if (!offer) {
    return null;
  }
  const key = (asset: RawAsset) => `${String(asset.classid)}_${String(asset.instanceid ?? '0')}`;
  const byKey = new Map((response?.descriptions ?? []).map((description) => [key(description), description]));

  const side = (value: unknown): TradeItem[] | null => {
    if (value === undefined) {
      return [];
    }
    if (!Array.isArray(value)) {
      return null;
    }
    const items = new Map<string, TradeItem>();
    for (const asset of value as RawAsset[]) {
      const description = byKey.get(key(asset));
      const name = description?.market_hash_name || description?.name;
      if (typeof name !== 'string' || !name) {
        return null; // A half-readable offer is worse than Steam's own text.
      }
      const amount = Number(asset.amount) || 1;
      const known = items.get(name);
      if (known) {
        known.amount += amount;
      } else {
        const color = /^[0-9a-f]{6}$/i.test(String(description?.name_color)) ? String(description?.name_color) : null;
        items.set(name, { name, color, amount, icon: itemIcon(description?.icon_url) });
      }
    }
    return [...items.values()];
  };

  const give = side(offer.items_to_give);
  const receive = side(offer.items_to_receive);
  return give && receive && give.length + receive.length > 0 ? { give, receive } : null;
}

/** Items on both sides of a trade offer, or null when Steam does not tell. Never throws. */
export async function fetchTradeDetails(ctx: SessionContext, tradeOfferId: string | undefined): Promise<TradeDetails | null> {
  if (!tradeOfferId || !/^\d+$/.test(tradeOfferId)) {
    return null;
  }
  try {
    const response = await axios.get<unknown>('https://api.steampowered.com/IEconService/GetTradeOffer/v1/', {
      params: {
        access_token: resolveAccessToken(ctx.ma, ctx.session),
        tradeofferid: tradeOfferId,
        get_descriptions: 1,
        language: 'english'
      },
      timeout: TIMEOUT_MS
    });
    return parseTradeOffer(response?.data);
  } catch {
    // The error carries the access token in its URL: drop it, the card falls back to Steam's text.
    return null;
  }
}

export async function storeTradeDetails(
  ctx: SessionContext,
  confirmation: SteamConfirmation,
  cacheId: number
): Promise<TradeDetails | null> {
  if (confirmation.type !== 'trade' || isMarketListing('trade', confirmation.headline)) {
    return null;
  }
  const details = await fetchTradeDetails(ctx, confirmation.creatorId);
  if (details) {
    await execute('UPDATE confirmations_cache SET details_json = ? WHERE id = ?', [JSON.stringify(details), cacheId]);
  }
  return details;
}

/** mysql2 returns JSON columns parsed or as text depending on the driver settings. */
export function readDetails(value: unknown): TradeDetails | null {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(parsed?.give) && Array.isArray(parsed?.receive) ? (parsed as TradeDetails) : null;
  } catch {
    return null;
  }
}
