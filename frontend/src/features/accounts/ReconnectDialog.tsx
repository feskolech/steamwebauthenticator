import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { accountApi } from '../../api';
import { SensitiveCancelled, useSensitive } from '../../components/security/SensitiveAuth';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Input } from '../../components/ui/Input';
import { errorText } from '../../lib/errors';
import { keys } from '../../lib/queries';
import type { Account } from '../../types';

export function ReconnectDialog({ account, onClose }: { account: Account; onClose: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const sensitive = useSensitive();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await sensitive(t('auth.sensitiveReconnectDescription'), () => accountApi.reconnect(account.id, { password }));
      toast.success(t('reconnect.success', { alias: account.alias }));
      void client.invalidateQueries({ queryKey: keys.accounts });
      onClose();
    } catch (failure) {
      if (!(failure instanceof SensitiveCancelled)) {
        setError(errorText(failure, 'accountDetail.reconnectFailed'));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      busy={busy}
      onClose={onClose}
      title={t('reconnect.title', { alias: account.alias })}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="reconnect-form" disabled={busy || !password}>
            {busy ? t('reconnect.busy') : t('health.reconnect')}
          </Button>
        </>
      }
    >
      <form
        id="reconnect-form"
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          if (password && !busy) {
            void submit();
          }
        }}
      >
        <p className="mb-4 text-ink2">{t('reconnect.hint')}</p>
        <label className="block">
          <span className="mb-1.5 block font-medium">{t('reconnect.password', { login: account.accountName })}</span>
          <Input
            autoFocus
            type="password"
            autoComplete="off"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        <p className="mt-2 text-[13px] text-mute">{t('reconnect.note')}</p>
        {error && (
          <p role="alert" className="mt-3 text-bad">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}
