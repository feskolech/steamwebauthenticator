import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import type { Account } from '../types';
import { ReconnectDialog } from './accounts/ReconnectDialog';
import { QrApproveDialog } from './qr/QrApproveDialog';

type Actions = { openQr: (accountId?: number) => void; openReconnect: (account: Account) => void };

const ActionsContext = createContext<Actions | null>(null);

/** Dialogs that open from several places (header, inbox, account page). */
export function ActionsProvider({ children }: { children: ReactNode }) {
  const [qr, setQr] = useState<{ accountId?: number } | null>(null);
  const [reconnect, setReconnect] = useState<Account | null>(null);
  const actions = useMemo<Actions>(
    () => ({ openQr: (accountId) => setQr({ accountId }), openReconnect: setReconnect }),
    []
  );
  return (
    <ActionsContext.Provider value={actions}>
      {children}
      {qr && <QrApproveDialog initialAccountId={qr.accountId} onClose={() => setQr(null)} />}
      {reconnect && <ReconnectDialog account={reconnect} onClose={() => setReconnect(null)} />}
    </ActionsContext.Provider>
  );
}

export function useActions(): Actions {
  const actions = useContext(ActionsContext);
  if (!actions) {
    throw new Error('useActions must be used inside ActionsProvider');
  }
  return actions;
}
