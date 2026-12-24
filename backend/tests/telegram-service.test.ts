jest.mock('axios');
jest.mock('../src/config/env', () => ({ env: { TELEGRAM_BOT_TOKEN: 'SECRET_TOKEN' } }));

let post: jest.Mock;
let sendTelegramMessage: typeof import('../src/services/telegramService').sendTelegramMessage;
let flushTelegramQueueForTests: typeof import('../src/services/telegramService').flushTelegramQueueForTests;

describe('telegram send queue', () => {
  beforeEach(() => {
    // Fresh module per test: the queue worker is module-level state.
    jest.resetModules();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    post = require('axios').post as jest.Mock;
    post.mockReset();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    ({ sendTelegramMessage, flushTelegramQueueForTests } = require('../src/services/telegramService'));
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  async function drain(ms: number) {
    for (let i = 0; i < 50; i++) {
      await jest.advanceTimersByTimeAsync(Math.ceil(ms / 50) + 1);
    }
  }

  it('never blocks the caller beyond enqueue', async () => {
    jest.useRealTimers();
    post.mockReturnValue(new Promise(() => {}));
    const started = Date.now();
    await sendTelegramMessage(1, 'hi');
    expect(Date.now() - started).toBeLessThan(50);
  });

  it('posts with timeout and HTML parse mode', async () => {
    post.mockResolvedValue({});
    await sendTelegramMessage(1, 'hi');
    await drain(200);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][1]).toMatchObject({ chat_id: 1, text: 'hi', parse_mode: 'HTML' });
    expect(post.mock.calls[0][2]).toMatchObject({ timeout: 10000 });
  });

  it('retries 429 after retry_after', async () => {
    post
      .mockRejectedValueOnce({ response: { status: 429, data: { parameters: { retry_after: 1 } } } })
      .mockResolvedValueOnce({});
    await sendTelegramMessage(1, 'hi');
    await jest.advanceTimersByTimeAsync(100);
    expect(post).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1000);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('retries 5xx at most 3 times', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    post.mockRejectedValue({ response: { status: 502, data: {} } });
    await sendTelegramMessage(1, 'hi');
    await drain(60000);
    expect(post).toHaveBeenCalledTimes(4);
  });

  it('logs description, not url', async () => {
    const err = jest.spyOn(console, 'error').mockImplementation(() => {});
    post.mockRejectedValue({
      message: 'failed https://api.telegram.org/botSECRET_TOKEN/sendMessage',
      config: { url: 'https://api.telegram.org/botSECRET_TOKEN/sendMessage' },
      response: { status: 400, data: { description: 'Bad Request: chat not found' } }
    });
    await sendTelegramMessage(1, 'hi');
    await drain(1000);
    expect(err).toHaveBeenCalled();
    const logged = JSON.stringify(err.mock.calls);
    expect(logged).not.toContain('/bot');
    expect(logged).not.toContain('SECRET_TOKEN');
    expect(logged).toContain('chat not found');
  });

  it('flushTelegramQueueForTests resolves after sends complete', async () => {
    jest.useRealTimers();
    post.mockResolvedValue({});
    await sendTelegramMessage(1, 'a');
    await sendTelegramMessage(1, 'b');
    await flushTelegramQueueForTests();
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('gives up on a message after 5 attempts of 429', async () => {
    const err = jest.spyOn(console, 'error').mockImplementation(() => {});
    post.mockRejectedValue({ response: { status: 429, data: { parameters: { retry_after: 1 } } } });
    await sendTelegramMessage(1, 'hi');
    await drain(30000);
    expect(post).toHaveBeenCalledTimes(5);
    expect(err).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(err.mock.calls)).not.toContain('SECRET_TOKEN');

    // The queue keeps working for the next message.
    post.mockReset();
    post.mockResolvedValue({});
    await sendTelegramMessage(1, 'next');
    await drain(200);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('a throwing delayed thunk is logged and does not crash the timer', async () => {
    const err = jest.spyOn(console, 'error').mockImplementation(() => {});
    post.mockResolvedValue({});
    await sendTelegramMessage(
      1,
      () => {
        throw new Error('copy failed');
      },
      { delayMs: 1000 }
    );
    await expect(jest.advanceTimersByTimeAsync(1500)).resolves.not.toThrow();
    expect(post).not.toHaveBeenCalled();
    expect(err).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(err.mock.calls);
    expect(logged).toContain('copy failed');
    expect(logged).not.toContain('SECRET_TOKEN');

    await sendTelegramMessage(1, 'after');
    await drain(200);
    expect(post).toHaveBeenCalledTimes(1);
  });
});
