import { useEffect, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { accountApi } from '../../api';
import { keys } from '../../lib/queries';

export const PERIOD_MS = 30_000;

/** Server clock minus this device's clock: a phone with a wrong clock must not show a wrong countdown. */
let offsetMs = 0;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  timer ??= setInterval(() => listeners.forEach((notify) => notify()), 250);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

export const serverNow = () => Date.now() + offsetMs;
export const windowOf = (ms: number) => Math.floor(ms / PERIOD_MS);
export const secondsLeftAt = (ms: number) => 30 - (Math.floor(ms / 1000) % 30);

export function useSecondsLeft(): number {
  return useSyncExternalStore(subscribe, () => secondsLeftAt(serverNow()));
}

function useWindow(): number {
  return useSyncExternalStore(subscribe, () => windowOf(serverNow()));
}

export type CodesState = { codes: Record<number, string>; stale: boolean };

/** Current codes for every account. `stale` means the period has moved on and new codes have not arrived yet. */
export function useCodes(): CodesState {
  const window = useWindow();
  const { data, dataUpdatedAt, refetch } = useQuery({
    queryKey: keys.codes,
    queryFn: async () => {
      const response = await accountApi.liveCodes();
      const generatedAt = new Date(response.generatedAt).getTime();
      offsetMs = generatedAt - Date.now();
      return {
        window: windowOf(generatedAt),
        codes: Object.fromEntries(response.items.map((item) => [item.accountId, item.code])) as Record<number, string>
      };
    },
    staleTime: 0,
    refetchInterval: 10_000
  });

  const expired = data !== undefined && data.window !== window;
  useEffect(() => {
    if (expired) {
      void refetch();
    }
  }, [expired, window, refetch]);

  // A normal refresh takes a moment; only flag codes that stay old for longer than that.
  const [late, setLate] = useState(false);
  useEffect(() => {
    setLate(false);
    if (!expired) {
      return;
    }
    const id = setTimeout(() => setLate(true), 2_000);
    return () => clearTimeout(id);
  }, [expired, dataUpdatedAt]);

  return { codes: data?.codes ?? {}, stale: expired && late };
}
