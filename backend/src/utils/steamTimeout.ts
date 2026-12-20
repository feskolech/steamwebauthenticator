export const STEAM_REQUEST_TIMEOUT_MS = 20_000;

/**
 * Rejects with "Steam request timed out" (classified as transient) when a Steam call does not settle in
 * time. steam-session's refresh/cookie calls have no timeout of their own and could hold the account lock.
 */
export function withSteamTimeout<T>(promise: Promise<T>, timeoutMs: number = STEAM_REQUEST_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Steam request timed out')), timeoutMs);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}
