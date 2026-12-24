import clsx from 'clsx';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { logApi } from '../../api';
import { PageHeader } from '../../components/PageHeader';
import { errorText } from '../../lib/errors';
import { useDateTime } from '../../lib/time';
import type { LogItem } from '../../types';
import { shortDevice } from '../inbox/parse';

const SCOPES = ['all', 'steam', 'auth', 'security'] as const;
type Scope = (typeof SCOPES)[number];

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

/** The part of the raw details a person can use: what it was about, or where it came from. */
export function logSubject(item: LogItem): string | null {
  const { headline, summary, device, ip, location } = item.details;
  if (text(headline)) {
    const place = /Location:\s*([^|]+)/.exec(text(summary) ?? '')?.[1].trim();
    const title = String(headline).replace(/^Steam sign-in request from /, '');
    return [shortDevice(title), place ?? text(summary)].filter(Boolean).join(' · ');
  }
  return [text(device) && shortDevice(String(device)), text(ip), text(location)].filter(Boolean).join(' · ') || null;
}

function tone(eventKey: string): string {
  if (/rejected|expired|deleted/i.test(eventKey)) {
    return 'bg-bad';
  }
  return /confirmed|completed|updated|approved|enabled/i.test(eventKey) ? 'bg-ok' : 'bg-line2';
}

export function ActivityPage() {
  const { t } = useTranslation();
  const dateTime = useDateTime();
  const [params, setParams] = useSearchParams();
  const raw = params.get('scope') as Scope;
  const scope: Scope = SCOPES.includes(raw) ? raw : 'all';
  const { data, isPending, isError, error } = useQuery({
    queryKey: ['logs', scope],
    queryFn: async () => (await logApi.list(undefined, scope)).items
  });

  const days: Array<{ day: string; items: LogItem[] }> = [];
  for (const item of data ?? []) {
    const day = dateTime(item.createdAt, { dateStyle: 'full' });
    const last = days[days.length - 1];
    if (last?.day === day) {
      last.items.push(item);
    } else {
      days.push({ day, items: [item] });
    }
  }

  return (
    <div className="mx-auto max-w-4xl p-4 md:p-7">
      <PageHeader title={t('nav.logs')} hint={t('logs.hint')} />
      <div className="no-scrollbar mb-5 flex gap-1.5 overflow-x-auto" role="group" aria-label={t('logs.filterButton')}>
        {SCOPES.map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={scope === value}
            onClick={() => setParams({ scope: value }, { replace: true })}
            className={clsx(
              'h-9 shrink-0 rounded-full border px-3.5 text-[13px] md:h-8',
              scope === value ? 'border-ink2 bg-panel2 text-ink' : 'border-line text-mute hover:text-ink'
            )}
          >
            {t(`logs.scope.${value}`)}
          </button>
        ))}
      </div>

      {isPending && <p className="py-8 text-center text-mute">{t('common.loading')}</p>}
      {isError && (
        <p role="alert" className="py-8 text-center text-bad">
          {errorText(error)}
        </p>
      )}
      {data?.length === 0 && <p className="py-8 text-center text-mute">{t('logs.noLogs')}</p>}

      {days.map(({ day, items }) => (
        <section key={day} className="mb-6">
          <h2 className="mb-2 text-[13px] font-semibold text-ink2">{day}</h2>
          <ul className="overflow-hidden rounded-xl border border-line bg-panel">
            {items.map((item) => (
              <LogRow key={item.id} item={item} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function LogRow({ item }: { item: LogItem }) {
  const { t } = useTranslation();
  const dateTime = useDateTime();
  const subject = logSubject(item);
  return (
    <li className="border-b border-line last:border-b-0">
      <details>
        <summary className="flex cursor-pointer list-none gap-3 px-4 py-2.5 hover:bg-panel2">
          <time dateTime={item.createdAt} className="w-11 shrink-0 font-mono text-xs leading-5 text-mute">
            {dateTime(item.createdAt, { hour: '2-digit', minute: '2-digit' })}
          </time>
          <span className={clsx('mt-[7px] h-[7px] w-[7px] shrink-0 rounded-full', tone(item.eventKey))} />
          <span className="min-w-0 flex-1">
            <span className="block">{t(`logs.events.${item.eventKey}`, { ...item.context, defaultValue: item.eventKey })}</span>
            {(item.accountAlias || subject) && (
              <span className="block truncate text-[13px] text-mute">{[item.accountAlias, subject].filter(Boolean).join(' · ')}</span>
            )}
          </span>
        </summary>
        <pre className="overflow-x-auto border-t border-line bg-bg p-3 font-mono text-xs text-ink2">{JSON.stringify(item.details, null, 2)}</pre>
      </details>
    </li>
  );
}
