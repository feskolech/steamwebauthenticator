jest.mock('../src/utils/redis', () => ({ getRedis: jest.fn() }));

import { getRedis } from '../src/utils/redis';
import { SessionBusyError, withAccountLock } from '../src/utils/accountLock';

function fakeRedis() {
  const store = new Map<string, string>();
  return {
    store,
    set: jest.fn(async (key: string, value: string, _px: string, _ttl: number, _nx: string) => {
      if (store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    }),
    eval: jest.fn(async (_script: string, _n: number, key: string, token: string) => {
      if (store.get(key) === token) {
        store.delete(key);
        return 1;
      }
      return 0;
    })
  };
}

afterEach(() => {
  jest.useRealTimers();
  jest.resetAllMocks();
});

describe('withAccountLock', () => {
  it('second caller waits and then runs', async () => {
    const redis = fakeRedis();
    (getRedis as jest.Mock).mockReturnValue(redis);
    const order: string[] = [];
    let releaseFirst!: () => void;
    const first = withAccountLock(1, async () => {
      order.push('first:start');
      await new Promise<void>((resolve) => { releaseFirst = resolve; });
      order.push('first:end');
      return 'a';
    });
    await new Promise((r) => setImmediate(r));
    const second = withAccountLock(1, async () => {
      order.push('second');
      return 'b';
    });
    await new Promise((r) => setTimeout(r, 150));
    expect(order).toEqual(['first:start']);
    releaseFirst();
    await expect(first).resolves.toBe('a');
    await expect(second).resolves.toBe('b');
    expect(order).toEqual(['first:start', 'first:end', 'second']);
    expect(redis.store.size).toBe(0);
    expect(redis.eval.mock.calls[0][0]).toContain("redis.call('get',KEYS[1])==ARGV[1]");
  });

  it('throws SessionBusyError after waitMs', async () => {
    jest.useFakeTimers();
    const redis = fakeRedis();
    redis.store.set('held', 'x');
    redis.set.mockResolvedValue(null);
    (getRedis as jest.Mock).mockReturnValue(redis);
    const fn = jest.fn(async () => 'never');
    const promise = withAccountLock(2, fn, { waitMs: 500 });
    const assertion = expect(promise).rejects.toBeInstanceOf(SessionBusyError);
    await jest.advanceTimersByTimeAsync(700);
    await assertion;
    expect(fn).not.toHaveBeenCalled();
    expect(redis.set.mock.calls.length).toBeGreaterThan(2);
  });

  it('runs fn directly without redis', async () => {
    (getRedis as jest.Mock).mockReturnValue(null);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(withAccountLock(3, async () => 42)).resolves.toBe(42);
    await expect(withAccountLock(3, async () => 43)).resolves.toBe(43);
    expect(warn.mock.calls.length).toBeLessThanOrEqual(1);
    warn.mockRestore();
  });

  it('releases the lock when fn throws', async () => {
    const redis = fakeRedis();
    (getRedis as jest.Mock).mockReturnValue(redis);
    await expect(withAccountLock(4, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(redis.store.size).toBe(0);
  });
});
