import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { SensitiveAuthProvider } from '../components/security/SensitiveAuth';
import { ActionsProvider } from '../features/actions';
import type { Account, ConfirmationQueueItem } from '../types';

export function renderApp(ui: ReactNode, route = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <SensitiveAuthProvider>
          <ActionsProvider>{ui}</ActionsProvider>
        </SensitiveAuthProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

export const account = (over: Partial<Account> = {}): Account => ({
  id: 1,
  alias: 'main',
  accountName: 'main_login',
  steamid: '76561198000000001',
  autoConfirmTrades: false,
  autoConfirmTradeMode: 'all',
  autoConfirmLogins: false,
  autoConfirmDelaySec: 0,
  lastCode: null,
  lastActive: null,
  sessionHealth: { status: 'ok', canApproveQr: true },
  ...over
});

export const request = (id: string, over: Partial<ConfirmationQueueItem> = {}): ConfirmationQueueItem => ({
  confirmation_id: id,
  nonce: `n${id}`,
  kind: 'trade',
  headline: `Trade ${id}`,
  summary: 'AK-47 | Redline',
  status: 'pending',
  created_at: `2026-12-24T08:00:0${id}.000Z`,
  updated_at: '2026-12-24T08:00:00.000Z',
  ...over
});

export const apiError = (code: string, status = 400) =>
  Object.assign(new Error(code), { isAxiosError: true, response: { status, data: { code, message: code } } });
