import clsx from 'clsx';
import { FileUp, Smartphone } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { accountApi } from '../../api';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Input } from '../../components/ui/Input';
import { copyText } from '../../lib/clipboard';
import { errorText } from '../../lib/errors';
import { keys } from '../../lib/queries';

type Mode = 'file' | 'enroll';

export function AddAccountDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<Mode>('file');
  const [busy, setBusy] = useState(false);
  const modes = [
    { value: 'file' as const, icon: FileUp, title: t('accounts.import'), hint: t('accounts.importHint') },
    { value: 'enroll' as const, icon: Smartphone, title: t('accounts.enrollTitle'), hint: t('accounts.enrollDescription') }
  ];
  return (
    <Dialog open busy={busy} onClose={onClose} title={t('accounts.addTitle')}>
      <div className="mb-5 grid gap-2 md:grid-cols-2">
        {modes.map(({ value, icon: Icon, title, hint }) => (
          <button
            key={value}
            type="button"
            aria-pressed={mode === value}
            disabled={busy}
            onClick={() => setMode(value)}
            className={clsx('rounded-xl border p-3 text-left', mode === value ? 'border-ink bg-panel2' : 'border-line hover:border-line2')}
          >
            <Icon size={18} className="mb-1.5 text-ink2" />
            <span className="block font-semibold">{title}</span>
            <span className="block text-xs text-mute">{hint}</span>
          </button>
        ))}
      </div>
      {mode === 'file' ? <ImportForm onBusy={setBusy} onClose={onClose} /> : <EnrollWizard onBusy={setBusy} onClose={onClose} />}
    </Dialog>
  );
}

type FormProps = { onBusy: (busy: boolean) => void; onClose: () => void };

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="mb-3 block">
      <span className="mb-1.5 block font-medium">{label}</span>
      {children}
    </label>
  );
}

function ErrorLine({ error }: { error: string | null }) {
  return error ? (
    <p role="alert" className="mb-3 text-bad">
      {error}
    </p>
  ) : null;
}

/** Shared request state: one running request, one error line. */
function useRequest(onBusy: (busy: boolean) => void) {
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: () => Promise<void>, fallbackKey: string) => {
    setRunning(true);
    onBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(errorText(failure, fallbackKey));
    } finally {
      setRunning(false);
      onBusy(false);
    }
  };
  return { running, error, run };
}

function ImportForm({ onBusy, onClose }: FormProps) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { running, error, run } = useRequest(onBusy);
  const [file, setFile] = useState<File | null>(null);
  const [alias, setAlias] = useState('');

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (file) {
          void run(async () => {
            await accountApi.import(file, alias.trim() || undefined);
            await client.invalidateQueries({ queryKey: keys.accounts });
            void client.invalidateQueries({ queryKey: keys.codes });
            toast.success(t('accounts.added'));
            onClose();
          }, 'accounts.importFailed');
        }
      }}
    >
      <Field label={t('accounts.fileLabel')}>
        <input
          type="file"
          accept=".maFile,.mafile,.json"
          className="block w-full text-sm text-ink2 file:mr-3 file:h-10 file:rounded-lg file:border-0 file:bg-panel2 file:px-4 file:font-semibold file:text-ink"
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
        />
      </Field>
      <Field label={t('accounts.aliasOptional')}>
        <Input value={alias} autoComplete="off" onChange={(event) => setAlias(event.target.value)} />
      </Field>
      <ErrorLine error={error} />
      <Button type="submit" className="w-full" disabled={running || !file}>
        {running ? t('accounts.importing') : t('accounts.importButton')}
      </Button>
    </form>
  );
}

type Guard = { type: 'email' | 'totp'; domain: string | null };

function EnrollWizard({ onBusy, onClose }: FormProps) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const navigate = useNavigate();
  const { running, error, run } = useRequest(onBusy);
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [alias, setAlias] = useState('');
  const [guard, setGuard] = useState<Guard | null>(null);
  const [guardCode, setGuardCode] = useState('');
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [activationCode, setActivationCode] = useState('');
  const [done, setDone] = useState<{ id: number; recoveryCode: string | null } | null>(null);

  const start = () =>
    run(async () => {
      try {
        const response = await accountApi.enrollStart({ accountName: login.trim(), password, guardCode: guardCode.trim() || undefined });
        setPendingId(response.pendingId);
        setPassword('');
      } catch (failure) {
        const data = (failure as { response?: { data?: { code?: string; guardType?: string; guardDomain?: string | null } } }).response?.data;
        if (data?.code !== 'STEAM_GUARD_REQUIRED' || guard) {
          throw failure;
        }
        setGuard({ type: data.guardType === 'totp' ? 'totp' : 'email', domain: data.guardDomain ?? null });
      }
    }, 'accounts.enrollStartFailed');

  const finish = () =>
    run(async () => {
      const response = await accountApi.enrollFinish({
        pendingId: pendingId!,
        activationCode: activationCode.trim(),
        alias: alias.trim() || undefined
      });
      setDone({ id: response.id, recoveryCode: response.recoveryCode });
      void client.invalidateQueries({ queryKey: keys.accounts });
      void client.invalidateQueries({ queryKey: keys.codes });
    }, 'accounts.enrollFinishFailed');

  if (done) {
    return (
      <div>
        <h3 className="mb-1 font-semibold">{t('accounts.added')}</h3>
        {done.recoveryCode && (
          <div className="my-3 rounded-lg border border-warn/40 bg-warn/10 p-3">
            <p className="mb-2">{t('accounts.recoveryCodeLabel')}</p>
            <div className="flex items-center gap-2">
              <code className="mr-auto select-all font-mono text-lg font-semibold">{done.recoveryCode}</code>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void copyText(done.recoveryCode!).then((ok) => ok && toast.success(t('codes.copied')))}
              >
                {t('common.copy')}
              </Button>
            </div>
          </div>
        )}
        <Button className="w-full" onClick={() => navigate(`/accounts/${done.id}`)}>
          {t('accounts.openAccount')}
        </Button>
        <Button variant="ghost" className="mt-2 w-full" onClick={onClose}>
          {t('common.close')}
        </Button>
      </div>
    );
  }

  return (
    <form
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        void (pendingId ? finish() : start());
      }}
    >
      {pendingId ? (
        <Field label={t('accounts.activationCode')}>
          <Input autoFocus autoComplete="one-time-code" value={activationCode} onChange={(event) => setActivationCode(event.target.value)} />
        </Field>
      ) : (
        <>
          <Field label={t('accounts.steamLogin')}>
            <Input autoComplete="off" autoCapitalize="none" disabled={Boolean(guard)} value={login} onChange={(event) => setLogin(event.target.value)} />
          </Field>
          <Field label={t('accounts.steamPassword')}>
            <Input type="password" autoComplete="off" disabled={Boolean(guard)} value={password} onChange={(event) => setPassword(event.target.value)} />
          </Field>
          <Field label={t('accounts.aliasOptional')}>
            <Input autoComplete="off" value={alias} onChange={(event) => setAlias(event.target.value)} />
          </Field>
          {guard && (
            <Field
              label={
                guard.type === 'email'
                  ? t('accounts.guardModalEmailHint', { domain: guard.domain ?? 'email' })
                  : t('accounts.guardModalTotpHint')
              }
            >
              <Input autoFocus autoComplete="one-time-code" autoCapitalize="characters" value={guardCode} onChange={(event) => setGuardCode(event.target.value)} />
            </Field>
          )}
        </>
      )}
      <ErrorLine error={error} />
      <Button
        type="submit"
        className="w-full"
        disabled={running || (pendingId ? !activationCode.trim() : !login.trim() || !password || (guard !== null && !guardCode.trim()))}
      >
        {running ? t('auth.pleaseWait') : pendingId ? t('accounts.finishEnroll') : t('common.next')}
      </Button>
    </form>
  );
}
