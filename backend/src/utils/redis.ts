import Redis from 'ioredis';
import { env } from '../config/env';

let client: Redis | null = null;
let errorLogged = false;

/** Shared ioredis client from RATE_LIMIT_REDIS_URL; null when Redis is not configured. */
export function getRedis(): Redis | null {
  if (!env.RATE_LIMIT_REDIS_URL.trim()) {
    return null;
  }
  if (!client) {
    client = new Redis(env.RATE_LIMIT_REDIS_URL, {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      lazyConnect: false
    });
    client.on('error', (error) => {
      if (!errorLogged) {
        errorLogged = true;
        console.error('Redis unavailable (rate limiter falls back to in-memory insurance limiter).', error);
      }
    });
  }
  return client;
}
