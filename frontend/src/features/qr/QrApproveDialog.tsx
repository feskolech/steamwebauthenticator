import clsx from 'clsx';
import { Camera, Check, CircleCheck, ImageUp } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { steamApi } from '../../api';
import { SensitiveCancelled, useSensitive } from '../../components/security/SensitiveAuth';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Facts } from '../../components/ui/Facts';
import { Input } from '../../components/ui/Input';
import { errorCode, errorText } from '../../lib/errors';
import { useAccounts } from '../../lib/queries';
import type { Account } from '../../types';
import { HealthDot, statusOf } from '../accounts/health';
import { shortDevice } from '../inbox/parse';
import { decodeImage, normalizeQrUrl, QrError } from './decode';
import { QrScanner } from './QrScanner';

type Result = { alias: string; device: string | null; ip: string | null; location: string | null };

const canApprove = (account: Account) => Boolean(account.sessionHealth?.canApproveQr) && statusOf(account) !== 'broken';

export function QrApproveDialog({ initialAccountId, onClose }: { initialAccountId?: number; onClose: () => void }) {
  const { t } = useTranslation();
  const sensitive = useSensitive();
  const { data: accounts = [] } = useAccounts();
  const [url, setUrl] = useState<string | null>(null);
  const [link, setLink] = useState('');
  const [camera, setCamera] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [accountId, setAccountId] = useState<number | undefined>(initialAccountId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const usable = accounts.filter(canApprove);
  const chosen = usable.find((account) => account.id === accountId) ?? (usable.length === 1 ? usable[0] : undefined);
  const step = result ? 3 : url ? 2 : 1;

  const accept = useCallback((next: string) => {
    setUrl(next);
    setCamera(false);
    setError(null);
  }, []);

  const readImage = useCallback(
    async (file: Blob | null | undefined) => {
      if (!file) {
        return;
      }
      setError(null);
      try {
        accept(await decodeImage(file));
      } catch (failure) {
        setError(t(failure instanceof QrError ? failure.key : 'qr.error.image'));
      }
    },
    [accept, t]
  );

  // Ctrl+V with a screenshot in the clipboard.
  useEffect(() => {
    if (step !== 1) {
      return;
    }
    const onPaste = (event: ClipboardEvent) => {
      const image = Array.from(event.clipboardData?.files ?? []).find((file) => file.type.startsWith('image/'));
      if (image) {
        event.preventDefault();
        void readImage(image);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [readImage, step]);

  const restart = () => {
    setUrl(null);
    setLink('');
    setResult(null);
    setError(null);
  };

  const approve = async () => {
    if (!url || !chosen) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await sensitive(t('auth.sensitiveQrLoginDescription'), () => steamApi.approveQrLogin(chosen.id, url));
      setResult({ alias: chosen.alias, device: response.device, ip: response.ip, location: response.location });
    } catch (failure) {
      if (!(failure instanceof SensitiveCancelled)) {
        if (['QR_EXPIRED', 'QR_INVALID'].includes(errorCode(failure) ?? '')) {
          setUrl(null);
          setLink('');
        }
        setError(errorText(failure));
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
      title={t('qr.title')}
      headerExtra={
        <span role="img" aria-label={t('qr.step', { step })} className="flex gap-1.5">
          {[1, 2, 3].map((value) => (
            <i key={value} className={clsx('h-1 w-5 rounded-sm', value <= step ? 'bg-ink' : 'bg-line2')} />
          ))}
        </span>
      }
      footer={
        step === 1 ? undefined : step === 2 ? (
          <>
            <Button variant="ghost" disabled={busy} onClick={restart}>
              {t('common.back')}
            </Button>
            <Button variant="ok" disabled={busy || !chosen} onClick={() => void approve()}>
              <Check size={17} />
              {busy ? t('auth.pleaseWait') : t('qr.approve')}
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={restart}>
              {t('qr.again')}
            </Button>
            <Button onClick={onClose}>{t('common.done')}</Button>
          </>
        )
      }
    >
      {step === 1 && (
        <div
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            void readImage(event.dataTransfer.files[0]);
          }}
        >
          <p className="mb-4 text-ink2">{t('qr.hint')}</p>
          <div className="grid gap-2.5 md:grid-cols-2">
            <SourceButton
              icon={<Camera size={20} />}
              title={t('qr.camera')}
              hint={t('qr.cameraHint')}
              onClick={() => {
                setError(null);
                setCamera(true);
              }}
            />
            <SourceButton
              icon={<ImageUp size={20} />}
              title={t('qr.image')}
              hint={t('qr.imageHint')}
              highlighted={dragging}
              onClick={() => fileInput.current?.click()}
            />
          </div>
          <input
            ref={fileInput}
            type="file"
            accept="image/*"
            className="hidden"
            aria-label={t('qr.image')}
            onChange={(event) => {
              void readImage(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
          {camera && (
            <QrScanner
              onFound={accept}
              onError={() => {
                setCamera(false);
                setError(t('qr.error.camera'));
              }}
            />
          )}
          <form
            className="mt-3 flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const next = normalizeQrUrl(link);
              if (next) {
                accept(next);
              } else {
                setError(t('qr.error.notSteam'));
              }
            }}
          >
            <Input
              className="font-mono"
              inputMode="url"
              autoComplete="off"
              aria-label={t('qr.link')}
              placeholder="https://s.team/q/…"
              value={link}
              onChange={(event) => setLink(event.target.value)}
            />
            <Button type="submit" variant="secondary" disabled={!link.trim()}>
              {t('common.next')}
            </Button>
          </form>
        </div>
      )}

      {step === 2 && (
        <fieldset disabled={busy}>
          <legend className="mb-2 text-ink2">{t('qr.choose')}</legend>
          <div className="space-y-1.5">
            {accounts.map((account) => {
              const allowed = canApprove(account);
              const checked = chosen?.id === account.id;
              return (
                <label
                  key={account.id}
                  className={clsx(
                    'flex min-h-[48px] items-center gap-3 rounded-lg border px-3 py-2',
                    checked ? 'border-ok bg-ok/10' : 'border-line',
                    allowed ? 'cursor-pointer hover:border-line2' : 'cursor-not-allowed text-mute'
                  )}
                >
                  <input
                    type="radio"
                    name="qr-account"
                    className="h-4 w-4 accent-ok"
                    disabled={!allowed}
                    checked={checked}
                    onChange={() => setAccountId(account.id)}
                  />
                  <HealthDot account={account} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{account.alias}</span>
                    {!allowed && <span className="block text-xs">{t('qr.unavailable')}</span>}
                  </span>
                </label>
              );
            })}
          </div>
          <p className="mt-3 text-[13px] text-mute">{t('qr.warning')}</p>
        </fieldset>
      )}

      {result && (
        <div>
          <div className="mb-5 text-center">
            <CircleCheck size={48} className="mx-auto mb-2 text-ok" strokeWidth={1.5} />
            <h3 className="text-lg font-semibold">{t('qr.doneTitle')}</h3>
            <p className="text-ink2">{t('qr.doneHint', { alias: result.alias })}</p>
          </div>
          <Facts
            rows={[
              [t('inbox.device'), result.device ? shortDevice(result.device) : t('inbox.unknown')],
              [t('inbox.ip'), result.ip ?? t('inbox.unknown')],
              [t('inbox.place'), result.location ?? t('inbox.unknown')]
            ]}
          />
        </div>
      )}

      {error && (
        <p role="alert" className="mt-3 text-bad">
          {error}
        </p>
      )}
    </Dialog>
  );
}

type SourceProps = { icon: ReactNode; title: string; hint: string; highlighted?: boolean; onClick: () => void };

function SourceButton({ icon, title, hint, highlighted, onClick }: SourceProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={clsx(
        'flex items-center gap-3 rounded-xl border bg-panel2 p-3.5 text-left transition hover:border-ink2',
        highlighted ? 'border-info' : 'border-line'
      )}
    >
      <span className="text-ink2">{icon}</span>
      <span>
        <span className="block font-semibold">{title}</span>
        <span className="block text-xs text-mute">{hint}</span>
      </span>
    </button>
  );
}
