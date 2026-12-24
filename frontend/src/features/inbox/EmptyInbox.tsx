import { ScanLine } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import type { Account } from '../../types';
import { statusOf } from '../accounts/health';
import { useActions } from '../actions';

export function EmptyInbox({ handled, accounts }: { handled: number; accounts: Account[] }) {
  const { t } = useTranslation();
  const { openQr } = useActions();
  const healthy = accounts.filter((account) => statusOf(account) === 'ok').length;
  return (
    <div className="flex flex-col items-center px-6 py-14 text-center md:h-full md:justify-center">
      <svg viewBox="0 0 132 132" className="mb-5 h-28 w-28 fill-none" aria-hidden="true">
        <circle cx="66" cy="66" r="60" className="stroke-line2" strokeWidth="1.5" />
        <circle cx="66" cy="66" r="60" className="draw-ring stroke-ok" strokeWidth="3" strokeLinecap="round" />
        <path d="M44 68l15 15 30-32" className="draw-check stroke-ok" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <h2 className="text-2xl font-semibold tracking-tight md:text-[28px]">{t('inbox.emptyTitle')}</h2>
      <p className="mt-1.5 max-w-sm text-ink2">{t('inbox.emptyHint')}</p>
      <dl className="mt-6 flex gap-8 text-xs text-mute">
        <div className="flex flex-col-reverse">
          <dt>{t('inbox.handled')}</dt>
          <dd className="font-mono text-xl font-semibold text-ink">{handled}</dd>
        </div>
        <div className="flex flex-col-reverse">
          <dt>{t('inbox.healthy')}</dt>
          <dd className="font-mono text-xl font-semibold text-ink">
            {healthy} / {accounts.length}
          </dd>
        </div>
      </dl>
      <Button variant="secondary" className="mt-6" onClick={() => openQr()}>
        <ScanLine size={16} />
        {t('qr.open')}
      </Button>
    </div>
  );
}
