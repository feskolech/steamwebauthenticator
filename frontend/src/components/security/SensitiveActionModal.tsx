import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Input } from '../ui/Input';

type SensitiveActionModalProps = {
  open: boolean;
  title: string;
  description: string;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: (password: string) => void;
};

export function SensitiveActionModal({ open, title, description, busy, error, onClose, onConfirm }: SensitiveActionModalProps) {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');

  useEffect(() => {
    if (!open) {
      setPassword('');
    }
  }, [open]);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      busy={busy}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="sensitive-form" disabled={busy || !password}>
            {busy ? t('auth.pleaseWait') : t('auth.confirmPassword')}
          </Button>
        </>
      }
    >
      <form
        id="sensitive-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (password && !busy) {
            onConfirm(password);
          }
        }}
      >
        <p className="mb-3 text-ink2">{description}</p>
        <Input
          autoFocus
          type="password"
          autoComplete="current-password"
          aria-label={t('auth.currentPassword')}
          placeholder={t('auth.currentPassword')}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
        {error && (
          <p role="alert" className="mt-2 text-bad">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}
