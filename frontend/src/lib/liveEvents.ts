import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import i18n from '../i18n';
import { keys } from './queries';

type LiveEvent = { event: string; payload?: { accountId?: number | string; accountAlias?: string; confirmationId?: string } };

const MAX_RETRY_MS = 30_000;

/** Keeps the inbox in step with the server over the websocket, reconnecting with back-off. */
export function useLiveEvents(): void {
  const client = useQueryClient();
  const navigate = useNavigate();

  useEffect(() => {
    let socket: WebSocket | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let attempt = 0;
    let closed = false;

    const connect = () => {
      const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      socket = new WebSocket(import.meta.env.VITE_WS_URL || `${scheme}//${window.location.host}/ws`);
      socket.onopen = () => {
        if (attempt > 0) {
          void client.invalidateQueries({ queryKey: keys.inbox });
        }
        attempt = 0;
      };
      socket.onmessage = (message) => {
        let live: LiveEvent;
        try {
          live = JSON.parse(String(message.data)) as LiveEvent;
        } catch {
          return;
        }
        if (live.event === 'connected' || live.event === 'pong') {
          return;
        }
        void client.invalidateQueries({ queryKey: keys.inbox });
        if (/:new$/.test(live.event)) {
          const { accountId, accountAlias, confirmationId } = live.payload ?? {};
          toast(i18n.t('inbox.newRequest', { alias: accountAlias ?? '' }), {
            id: `new-${confirmationId}`,
            action: {
              label: i18n.t('common.open'),
              onClick: () => navigate(`/inbox?item=${encodeURIComponent(`${accountId}:${confirmationId}`)}`)
            }
          });
        }
      };
      socket.onclose = () => {
        if (!closed) {
          timer = setTimeout(connect, Math.min(1_000 * 2 ** attempt, MAX_RETRY_MS));
          attempt += 1;
        }
      };
    };

    connect();
    return () => {
      closed = true;
      clearTimeout(timer);
      socket?.close();
    };
  }, [client, navigate]);
}
