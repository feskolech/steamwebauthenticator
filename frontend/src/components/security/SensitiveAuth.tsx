import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { authApi } from '../../api';
import { errorCode, errorText } from '../../lib/errors';
import { SensitiveActionModal } from './SensitiveActionModal';

export class SensitiveCancelled extends Error {}

type Run = <T>(description: string, action: () => Promise<T>) => Promise<T>;
type Pending = { description: string; resolve: () => void; reject: (error: Error) => void };

const SensitiveContext = createContext<Run | null>(null);

/**
 * Runs an action and asks for the site password only when the backend wants it. The confirmation lasts
 * 10 minutes on the server, so repeated actions do not ask again. Rejects with SensitiveCancelled on cancel.
 */
export function SensitiveAuthProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback<Run>(async (description, action) => {
    try {
      return await action();
    } catch (failure) {
      if (errorCode(failure) !== 'SENSITIVE_AUTH_REQUIRED') {
        throw failure;
      }
    }
    await new Promise<void>((resolve, reject) => {
      setError(null);
      setPending({ description, resolve, reject });
    });
    return action();
  }, []);

  const confirm = async (password: string) => {
    setBusy(true);
    setError(null);
    try {
      await authApi.reauthenticate(password);
      pending?.resolve();
      setPending(null);
    } catch (failure) {
      setError(errorText(failure, 'auth.reauthFailed'));
    } finally {
      setBusy(false);
    }
  };

  const value = useMemo(() => run, [run]);

  return (
    <SensitiveContext.Provider value={value}>
      {children}
      <SensitiveActionModal
        open={pending !== null}
        title={t('auth.sensitiveActionTitle')}
        description={pending?.description ?? ''}
        busy={busy}
        error={error}
        onClose={() => {
          pending?.reject(new SensitiveCancelled());
          setPending(null);
        }}
        onConfirm={(password) => void confirm(password)}
      />
    </SensitiveContext.Provider>
  );
}

export function useSensitive(): Run {
  const run = useContext(SensitiveContext);
  if (!run) {
    throw new Error('useSensitive must be used inside SensitiveAuthProvider');
  }
  return run;
}
