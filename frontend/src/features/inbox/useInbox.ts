import { useCallback, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { steamApi } from '../../api';
import { errorText } from '../../lib/errors';
import { inboxKey, keys, useInboxQuery } from '../../lib/queries';
import type { InboxItem } from '../../types';

function send(item: InboxItem, accept: boolean) {
  const { accountId, confirmation_id: id, nonce } = item;
  if (item.kind === 'login') {
    return accept ? steamApi.confirmLogin(accountId, id, nonce) : steamApi.rejectLogin(accountId, id, nonce);
  }
  return accept ? steamApi.confirmTrade(accountId, id, nonce) : steamApi.rejectTrade(accountId, id, nonce);
}

/** Pending requests plus the decision action: an item leaves the list at once and comes back if Steam refuses. */
export function useInbox() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { data, isPending, isError, error } = useInboxQuery();
  const [decided, setDecided] = useState<readonly string[]>([]);
  const [handled, setHandled] = useState(0);

  const items = useMemo(() => (data ?? []).filter((item) => !decided.includes(inboxKey(item))), [data, decided]);

  const decide = useCallback(
    async (item: InboxItem, accept: boolean): Promise<boolean> => {
      const key = inboxKey(item);
      setDecided((current) => [...current, key]);
      try {
        await send(item, accept);
        setHandled((count) => count + 1);
        toast.success(t(accept ? 'inbox.approved' : 'inbox.rejected', { alias: item.accountAlias }));
        return true;
      } catch (failure) {
        setDecided((current) => current.filter((other) => other !== key));
        toast.error(t('inbox.failed', { alias: item.accountAlias, reason: errorText(failure) }));
        return false;
      } finally {
        void client.invalidateQueries({ queryKey: keys.inbox });
      }
    },
    [client, t]
  );

  return { items, decide, handled, isPending, isError, error };
}
