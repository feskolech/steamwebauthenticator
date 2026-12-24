import { escapeHtml } from '../utils/html';

export type TelegramLanguage = 'en' | 'ru';

const copy = {
  en: {
    loginCode2fa: (code: string) => `SteamGuard Web login code: <code>${escapeHtml(code)}</code>. This code expires in 10 minutes.`,
    steamGuardCode: 'Steam Guard code',
    expiresIn: (seconds: number) => `expires in ${seconds}s`,
    nextCodeIn: (seconds: number) => `Next code will be sent in ${seconds}s.`,
    nextSteamCode: (alias: string, code: string) => `Next Steam Guard code for <b>${escapeHtml(alias)}</b>: <code>${escapeHtml(code)}</code>`,
    sessionBroken: (alias: string, url: string) =>
      `⚠️ <b>${escapeHtml(alias)}</b>: Steam revoked the session. <a href="${escapeHtml(url)}">Reconnect</a>`,
    sessionRecovered: (alias: string) => `✅ <b>${escapeHtml(alias)}</b> is back online`
  },
  ru: {
    loginCode2fa: (code: string) => `Код входа SteamGuard Web: <code>${escapeHtml(code)}</code>. Он истекает через 10 минут.`,
    steamGuardCode: 'Код Steam Guard',
    expiresIn: (seconds: number) => `истекает через ${seconds}с`,
    nextCodeIn: (seconds: number) => `Следующий код будет отправлен через ${seconds}с.`,
    nextSteamCode: (alias: string, code: string) => `Следующий код Steam Guard для <b>${escapeHtml(alias)}</b>: <code>${escapeHtml(code)}</code>`,
    sessionBroken: (alias: string, url: string) =>
      `⚠️ <b>${escapeHtml(alias)}</b>: Steam отозвал сессию. <a href="${escapeHtml(url)}">Переподключить</a>`,
    sessionRecovered: (alias: string) => `✅ <b>${escapeHtml(alias)}</b> снова в строю`
  }
} as const;

export function resolveTelegramLanguage(value: string | null | undefined): TelegramLanguage {
  return value === 'ru' ? 'ru' : 'en';
}

export function telegramLogin2faCode(language: string | null | undefined, code: string): string {
  return copy[resolveTelegramLanguage(language)].loginCode2fa(code);
}

/** Extra lines for a sign-in card when the owner wants the current code in it. */
export function telegramCodeLine(language: string | null | undefined, code: string, validForSec: number): string {
  const lang = copy[resolveTelegramLanguage(language)];
  return `${lang.steamGuardCode}: <code>${escapeHtml(code)}</code> (${lang.expiresIn(validForSec)})`;
}

export function telegramNextCodeIn(language: string | null | undefined, seconds: number): string {
  return copy[resolveTelegramLanguage(language)].nextCodeIn(seconds);
}

export function telegramNextSteamCode(language: string | null | undefined, alias: string, code: string): string {
  return copy[resolveTelegramLanguage(language)].nextSteamCode(alias, code);
}

export function telegramSessionBroken(language: string | null | undefined, alias: string, accountUrl: string): string {
  return copy[resolveTelegramLanguage(language)].sessionBroken(alias, accountUrl);
}

export function telegramSessionRecovered(language: string | null | undefined, alias: string): string {
  return copy[resolveTelegramLanguage(language)].sessionRecovered(alias);
}
