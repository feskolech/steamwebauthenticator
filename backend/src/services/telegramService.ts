import axios from 'axios';
import { env } from '../config/env';

export type InlineKeyboard = Array<Array<{ text: string; callbackData: string }>>;

type TelegramSendOptions = {
  parseMode?: 'Markdown' | 'HTML';
  inlineKeyboard?: InlineKeyboard;
  /** Called with the Telegram message id once the message is delivered. */
  onSent?: (messageId: number) => void;
  /** Delay before the message is enqueued. */
  delayMs?: number;
};

type QueueItem = {
  method: 'sendMessage' | 'editMessageText';
  onSent?: (messageId: number) => void;
  payload: Record<string, unknown>;
};

const SEND_SPACING_MS = 35;
const MAX_5XX_RETRIES = 3;
/** Total attempts per message while Telegram answers 429 (rate limited). */
const MAX_429_ATTEMPTS = 5;
const REQUEST_TIMEOUT_MS = 10000;

const queue: QueueItem[] = [];
let worker: Promise<void> | null = null;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

type TelegramError = {
  response?: { status?: number; data?: { description?: string; parameters?: { retry_after?: number } } };
  code?: string;
};

function describeError(error: unknown): string {
  const e = error as TelegramError;
  const status = e?.response?.status;
  const description = e?.response?.data?.description;
  // Never log the error object or its URL: the request URL contains the bot token.
  return [status ? `status=${status}` : '', description ?? '', !status && e?.code ? `code=${e.code}` : '']
    .filter(Boolean)
    .join(' ') || 'unknown error';
}

async function deliver(item: QueueItem): Promise<void> {
  let retries5xx = 0;
  let rateLimited = 0;
  for (;;) {
    try {
      const response = await axios.post(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${item.method}`, item.payload, {
        timeout: REQUEST_TIMEOUT_MS
      });
      const messageId = Number(response?.data?.result?.message_id);
      if (item.onSent && messageId > 0) {
        item.onSent(messageId);
      }
      return;
    } catch (error) {
      const e = error as TelegramError;
      const status = e?.response?.status;

      if (status === 429 && ++rateLimited < MAX_429_ATTEMPTS) {
        const retryAfter = Number(e.response?.data?.parameters?.retry_after);
        await sleep((Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 1) * 1000);
        continue;
      }

      const retryable = status === undefined || status >= 500;
      if (retryable && retries5xx < MAX_5XX_RETRIES) {
        retries5xx += 1;
        await sleep(1000 * retries5xx);
        continue;
      }

      // The owner deleted the card, or it already looks like this: nothing to fix.
      if (item.method === 'editMessageText' && status === 400) {
        return;
      }

      console.error('Telegram send error:', describeError(error));
      return;
    }
  }
}

async function runWorker(): Promise<void> {
  while (queue.length > 0) {
    const item = queue.shift() as QueueItem;
    await deliver(item);
    await sleep(SEND_SPACING_MS);
  }
  worker = null;
}

function enqueue(item: QueueItem): void {
  queue.push(item);
  if (!worker) {
    worker = runWorker();
  }
}

export async function flushTelegramQueueForTests(): Promise<void> {
  while (worker) {
    await worker;
  }
}

export async function sendTelegramMessage(
  telegramUserId: string | number,
  text: string | (() => string),
  options?: TelegramSendOptions
): Promise<void> {
  if (!env.TELEGRAM_BOT_TOKEN) {
    return;
  }

  const build = (): QueueItem => {
    const payload: Record<string, unknown> = {
      chat_id: telegramUserId,
      text: typeof text === 'function' ? text() : text,
      parse_mode: options?.parseMode ?? 'HTML'
    };

    if (options?.inlineKeyboard && options.inlineKeyboard.length > 0) {
      payload.reply_markup = {
        inline_keyboard: options.inlineKeyboard.map((row) =>
          row.map((button) => ({
            text: button.text,
            callback_data: button.callbackData
          }))
        )
      };
    }
    return { method: 'sendMessage', onSent: options?.onSent, payload };
  };

  if (options?.delayMs && options.delayMs > 0) {
    const timer = setTimeout(() => {
      // Runs outside any caller's try/catch: a throwing text thunk must not become an uncaught exception.
      try {
        enqueue(build());
      } catch (error) {
        console.error(
          'Telegram delayed message dropped:',
          error instanceof Error ? error.message.replace(/bot\d+:[\w-]+/g, 'bot<redacted>') : 'unknown error'
        );
      }
    }, options.delayMs);
    timer.unref?.();
    return;
  }

  enqueue(build());
}

/** Replaces a sent message and removes its buttons. */
export function editTelegramMessage(chatId: string | number, messageId: string | number, text: string): void {
  if (!env.TELEGRAM_BOT_TOKEN) {
    return;
  }
  enqueue({ method: 'editMessageText', payload: { chat_id: chatId, message_id: Number(messageId), text, parse_mode: 'HTML' } });
}
