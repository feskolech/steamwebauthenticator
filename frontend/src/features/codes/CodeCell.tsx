import clsx from 'clsx';
import { Check, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { copyText } from '../../lib/clipboard';
import type { Account } from '../../types';
import { HealthDot } from '../accounts/health';
import { useSecondsLeft } from './totpClock';

const CIRCUMFERENCE = 2 * Math.PI * 11;

export function CodeRing({ className }: { className?: string }) {
  const { t } = useTranslation();
  const seconds = useSecondsLeft();
  return (
    <span
      role="img"
      aria-label={t('codes.secondsLeft', { seconds })}
      className={clsx('relative h-[26px] w-[26px] shrink-0', className)}
    >
      <svg viewBox="0 0 26 26" className="h-full w-full -rotate-90 fill-none stroke-[2.5]">
        <circle cx="13" cy="13" r="11" className="stroke-line2" />
        <circle
          cx="13"
          cy="13"
          r="11"
          className={clsx('transition-[stroke-dashoffset] duration-1000 ease-linear', seconds <= 5 ? 'stroke-warn' : 'stroke-ink2')}
          strokeDasharray={CIRCUMFERENCE}
          strokeDashoffset={CIRCUMFERENCE * (1 - seconds / 30)}
        />
      </svg>
      <b className="absolute inset-0 grid place-items-center font-mono text-[10px] font-medium text-ink2">{seconds}</b>
    </span>
  );
}

type Props = { account: Account; code: string | undefined; stale: boolean; large?: boolean };

/** Alias and code; the whole cell copies. */
export function CodeCell({ account, code, stale, large = false }: Props) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) {
      return;
    }
    const id = setTimeout(() => setCopied(false), 1_300);
    return () => clearTimeout(id);
  }, [copied]);

  const Icon = copied ? Check : Copy;
  const label = stale ? t('codes.staleLabel', { alias: account.alias }) : t('codes.copy', { alias: account.alias });

  return (
    <button
      type="button"
      disabled={!code || stale}
      aria-label={label}
      title={label}
      onClick={() => {
        if (code) {
          void copyText(code).then(setCopied);
        }
      }}
      className={clsx(
        'group shrink-0 border bg-panel text-left transition hover:border-line2',
        copied ? 'border-ok' : 'border-line',
        large
          ? 'w-full rounded-xl p-4 md:p-5'
          : 'flex h-11 flex-col justify-center rounded-lg px-3 md:h-9 md:flex-row md:items-center md:gap-2 md:bg-panel2 md:px-2.5'
      )}
    >
      <span className={clsx('flex items-center gap-1.5 text-mute', large ? 'text-[13px]' : 'text-[11px] md:text-xs')}>
        <HealthDot account={account} />
        <span className="max-w-[10rem] truncate">{account.alias}</span>
      </span>
      <span
        aria-live={copied ? 'polite' : 'off'}
        className={clsx(
          'font-mono font-semibold',
          copied ? 'text-ok' : stale ? 'text-mute line-through' : 'text-ink',
          large ? 'mt-2 block text-4xl tracking-[0.14em]' : 'text-[15px] leading-5 tracking-[0.12em]'
        )}
      >
        {code ?? '·····'}
      </span>
      {large ? (
        <span className="mt-2 flex items-center gap-1.5 text-xs text-mute">
          <Icon size={14} />
          {copied ? t('codes.copied') : stale ? t('codes.stale') : t('codes.tapToCopy')}
        </span>
      ) : (
        <Icon size={14} className={clsx('hidden md:block', copied ? 'text-ok' : 'text-mute')} />
      )}
    </button>
  );
}
