import { QueryClient, useQuery } from '@tanstack/react-query';
import { accountApi, accountOrganizationApi, steamApi } from '../api';
import type { Account, InboxItem } from '../types';

export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, staleTime: 5_000 } }
});

export const keys = {
  accounts: ['accounts'] as const,
  inbox: ['inbox'] as const,
  organization: ['organization'] as const,
  codes: ['codes'] as const
};

export function useAccounts() {
  return useQuery({
    queryKey: keys.accounts,
    queryFn: async () => (await accountApi.list()).items,
    refetchInterval: 60_000
  });
}

export function useOrganization() {
  return useQuery({ queryKey: keys.organization, queryFn: () => accountOrganizationApi.get() });
}

export const inboxKey = (item: { accountId: number; confirmation_id: string }) =>
  `${item.accountId}:${item.confirmation_id}`;

async function loadInbox(accounts: Account[]): Promise<InboxItem[]> {
  const results = await Promise.allSettled(accounts.map((account) => steamApi.queue(account.id)));
  if (results.length > 0 && results.every((result) => result.status === 'rejected')) {
    throw (results[0] as PromiseRejectedResult).reason;
  }
  return results
    .flatMap((result, index) =>
      result.status === 'fulfilled'
        ? result.value.items
            .filter((item) => item.status === 'pending')
            .map((item) => ({ ...item, accountId: accounts[index].id, accountAlias: accounts[index].alias }))
        : []
    )
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
}

/** Everything waiting for a decision. The websocket refreshes it at once; the interval is only a safety net. */
export function useInboxQuery() {
  const { data: accounts } = useAccounts();
  return useQuery({
    queryKey: [...keys.inbox, (accounts ?? []).map((account) => account.id).join()],
    queryFn: () => loadInbox(accounts ?? []),
    enabled: accounts !== undefined,
    refetchInterval: 10_000,
    placeholderData: (previous) => previous
  });
}
