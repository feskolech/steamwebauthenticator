import { useEffect, useRef } from 'react';

/** Keys are physical codes (`KeyA`), so they also work with the Russian layout. */
export function useHotkeys(map: Record<string, () => void>): void {
  const latest = useRef(map);
  latest.current = map;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        event.repeat ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        target?.closest?.('input, textarea, select, [contenteditable]') ||
        document.querySelector('dialog[open]')
      ) {
        return;
      }
      const action = latest.current[event.code];
      if (action) {
        event.preventDefault();
        action();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
