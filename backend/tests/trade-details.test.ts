jest.mock('axios');
jest.mock('../src/db/pool', () => ({ queryRows: jest.fn(), execute: jest.fn() }));

import axios from 'axios';
import { execute } from '../src/db/pool';
import { steamImageUrl } from '../src/services/steamService';
import { fetchTradeDetails, isOneSided, parseTradeOffer, storeTradeDetails } from '../src/services/tradeDetailsService';

const ctx = { ma: { account_name: 'a', shared_secret: 's', identity_secret: 'i' }, session: { oauthToken: 'TOKEN' } } as never;
const offer = {
  response: {
    offer: {
      tradeofferid: '77',
      items_to_give: [
        { classid: '1', instanceid: '0', amount: '1' },
        { classid: '1', instanceid: '0', amount: '1' }
      ],
      items_to_receive: [{ classid: '2', instanceid: '5', amount: '1' }]
    },
    descriptions: [
      { classid: '1', instanceid: '0', market_hash_name: 'AK-47 | Redline (Field-Tested)', name_color: 'D2D2D2', icon_url: 'abc-DEF_1' },
      { classid: '2', instanceid: '5', market_hash_name: 'AWP | Asiimov (Field-Tested)', name_color: 'red;}', icon_url: '../../evil?x=' }
    ]
  }
};
const parsed = {
  give: [{ name: 'AK-47 | Redline (Field-Tested)', color: 'D2D2D2', amount: 2, icon: 'https://community.cloudflare.steamstatic.com/economy/image/abc-DEF_1/128fx128f' }],
  receive: [{ name: 'AWP | Asiimov (Field-Tested)', color: null, amount: 1, icon: null }]
};
const get = axios.get as jest.Mock;

beforeEach(() => jest.clearAllMocks());

describe('trade details', () => {
  it('reads both sides and merges equal items', () => {
    expect(parseTradeOffer(offer)).toEqual(parsed);
  });

  it('falls back to null on errors and unknown shapes', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    get.mockRejectedValueOnce(new Error('500'));
    await expect(fetchTradeDetails(ctx, '77')).resolves.toBeNull();
    get.mockResolvedValueOnce({ data: { response: {} } });
    await expect(fetchTradeDetails(ctx, '77')).resolves.toBeNull();
    await expect(fetchTradeDetails(ctx, undefined)).resolves.toBeNull();
    expect(parseTradeOffer({ response: { offer: { items_to_give: [{ classid: '9' }] } } })).toBeNull();
    expect(error).not.toHaveBeenCalled(); // the error would carry the access token
    error.mockRestore();
  });

  it('passes on pictures from Steam hosts only', () => {
    const good = 'https://community.cloudflare.steamstatic.com/economy/image/abc/96fx96f';
    expect(steamImageUrl(good)).toBe(good);
    for (const bad of [
      'http://community.steamstatic.com/a.png',
      'https://steamstatic.com.evil.example/a.png',
      'https://evilsteamstatic.com/a.png',
      'javascript:alert(1)',
      '',
      null
    ]) {
      expect(steamImageUrl(bad)).toBeUndefined();
    }
  });

  it('stores trades but does not ask Steam about market listings', async () => {
    get.mockResolvedValue({ data: offer });
    const base = { id: '1', nonce: 'n', type: 'trade' as const, creatorId: '77', summary: '' };
    await storeTradeDetails(ctx, { ...base, headline: 'Selling for $6.60 USD' }, 5);
    expect(get).not.toHaveBeenCalled();
    await expect(storeTradeDetails(ctx, { ...base, headline: 'DimonPro' }, 5)).resolves.toEqual(parsed);
    expect(execute).toHaveBeenCalledWith(expect.stringContaining('details_json'), [JSON.stringify(parsed), 5]);
  });

  it('spots a trade that gives and gets nothing, trusting the items over the text', () => {
    const base = { kind: 'trade', headline: 'DimonPro', summary: 'You will receive nothing', details: null };
    expect(isOneSided(base)).toBe(true);
    expect(isOneSided({ ...base, details: parsed })).toBe(false);
    expect(isOneSided({ ...base, summary: 'x', details: { ...parsed, receive: [] } })).toBe(true);
    expect(isOneSided({ ...base, summary: 'x', details: { ...parsed, give: [] } })).toBe(false);
    expect(isOneSided({ ...base, headline: 'Selling for $1' })).toBe(false);
  });
});
