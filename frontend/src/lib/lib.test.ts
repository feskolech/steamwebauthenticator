import { describe, expect, it } from 'vitest';
import { logSubject } from '../features/activity/ActivityPage';
import { givesForNothing, kindOf, parseLogin } from '../features/inbox/parse';
import i18n from '../i18n';
import en from '../i18n/en.json';
import ru from '../i18n/ru.json';
import type { LogItem } from '../types';
import { errorText } from './errors';
import { relativeTime } from './time';

const sources = import.meta.glob('../**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const baseKey = (key: string) => key.replace(/_(one|few|many|other)$/, '');

describe('translations', () => {
  it('Russian and English have the same keys', () => {
    const keys = (dict: object) => [...new Set(Object.keys(dict).map(baseKey))].sort();
    expect(keys(ru)).toEqual(keys(en));
  });

  it('every key used in the code exists', () => {
    const known = new Set(Object.keys(en).map(baseKey));
    const used = Object.entries(sources)
      .filter(([path]) => !path.includes('.test.'))
      .flatMap(([, code]) => [...code.matchAll(/\bt\(\s*'([\w.]+)'/g)].map((match) => match[1]));
    expect(used.length).toBeGreaterThan(100);
    expect(used.filter((key) => !known.has(key))).toEqual([]);
  });
});

describe('errorText', () => {
  it('translates known codes, keeps server messages and recognises a lost connection', async () => {
    await i18n.changeLanguage('en');
    expect(errorText({ response: { data: { code: 'STEAM_INVALID_PASSWORD', message: 'x' } } })).toBe('Steam rejected the password');
    expect(errorText({ response: { data: { message: 'Tag name is taken' } } })).toBe('Tag name is taken');
    expect(errorText({ isAxiosError: true })).toBe('Cannot reach the server');
    expect(errorText(new Error('boom'))).toBe('Something went wrong. Please try again.');
  });
});

describe('request parsing', () => {
  it('tells market listings from trades', () => {
    expect(kindOf({ kind: 'trade', headline: 'Selling for $6.60 USD' })).toBe('market');
    expect(kindOf({ kind: 'trade', headline: 'DimonPro' })).toBe('trade');
    expect(kindOf({ kind: 'login', headline: 'Selling' })).toBe('login');
  });

  it('shortens the browser and drops coordinates', () => {
    expect(
      parseLogin({
        headline:
          'Steam sign-in request from Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0',
        summary: 'IP: 1.2.3.4 | Location: Minsk, Minsk Region, 53.90,-27.56 | Platform: 2'
      })
    ).toEqual({ device: 'Edge · Windows', ip: '1.2.3.4', place: 'Minsk, Minsk Region', platform: '2' });
    expect(parseLogin({ headline: 'Steam sign-in request', summary: '' })).toEqual({ device: '', ip: null, place: null, platform: null });
  });

  it('flags one-sided trades', () => {
    expect(givesForNothing({ kind: 'trade', headline: 'X', summary: 'Knife | You will receive nothing' })).toBe(true);
    expect(givesForNothing({ kind: 'trade', headline: 'X', summary: 'Knife | Gloves' })).toBe(false);
    // The server knows the real items, so its answer wins over the text.
    expect(givesForNothing({ kind: 'trade', headline: 'X', summary: 'You will receive nothing', oneSided: false })).toBe(false);
    expect(givesForNothing({ kind: 'trade', headline: 'X', summary: '', oneSided: true })).toBe(true);
  });
});

it('formats relative time', () => {
  const now = Date.parse('2026-12-24T10:00:00Z');
  expect(relativeTime('2026-12-24T09:58:30Z', 'en', now)).toBe('1 min. ago');
  expect(relativeTime('2026-12-24T09:59:40Z', 'en', now)).toBe('now');
});

it('shows device and address for an approved QR sign-in in the log', () => {
  const item = { details: { device: 'PC-25', ip: '1.2.3.4', location: 'Vitebsk' } } as unknown as LogItem;
  expect(logSubject(item)).toBe('PC-25 · 1.2.3.4 · Vitebsk');
});
