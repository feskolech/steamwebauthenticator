import { randomUUID } from 'crypto';
import { env } from '../config/env';
import { getRedis } from './redis';

export class SessionBusyError extends Error {
  constructor(accountId: number) {
    super(`Account ${accountId} is busy. Please try again.`);
    this.name = 'SessionBusyError';
  }
}

const DEFAULT_TTL_MS = 60_000;
const DEFAULT_WAIT_MS = 15_000;
const POLL_MS = 100;
const RELEASE_SCRIPT =
  "if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) end return 0";

let noRedisWarned = false;

function warnUnlocked(reason: string): void {
  if (!noRedisWarned) {
    noRedisWarned = true;
    console.warn(`Account lock disabled (${reason}); relying on optimistic session versioning only.`);
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Distributed per-account mutex (Redis SET NX PX). Runs fn directly when Redis is not available. */
export async function withAccountLock<T>(
  accountId: number,
  fn: () => Promise<T>,
  opts: { ttlMs?: number; waitMs?: number } = {}
): Promise<T> {
  const redis = getRedis();
  if (!redis) {
    warnUnlocked('no Redis configured');
    return fn();
  }

  const ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
  const waitMs = opts.waitMs ?? DEFAULT_WAIT_MS;
  const key = `${env.RATE_LIMIT_REDIS_PREFIX}:lock:account:${accountId}`;
  const token = randomUUID();
  const deadline = Date.now() + waitMs;

  for (;;) {
    let acquired: string | null;
    try {
      acquired = await redis.set(key, token, 'PX', ttlMs, 'NX');
    } catch (error) {
      warnUnlocked(`Redis error: ${error instanceof Error ? error.message : String(error)}`);
      return fn();
    }
    if (acquired === 'OK') {
      break;
    }
    if (Date.now() >= deadline) {
      throw new SessionBusyError(accountId);
    }
    await sleep(POLL_MS);
  }

  try {
    return await fn();
  } finally {
    try {
      await redis.eval(RELEASE_SCRIPT, 1, key, token);
    } catch (error) {
      // The lock expires on its own after ttlMs.
      console.warn(`Failed to release account lock ${accountId}:`, error);
    }
  }
}
