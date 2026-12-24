import clsx from 'clsx';
import { CheckCheck, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { steamApi } from '../../api';
import { Button, IconButton } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { errorText } from '../../lib/errors';
import { useHotkeys } from '../../lib/hotkeys';
import { useIsDesktop } from '../../lib/media';
import { inboxKey, keys, useAccounts } from '../../lib/queries';
import { HealthBanner, statusOf } from '../accounts/health';
import { NoAccounts } from '../accounts/NoAccounts';
import { useActions } from '../actions';
import { CodesStrip } from '../codes/CodesStrip';
import { ConfirmationDetail } from './ConfirmationDetail';
import { ConfirmationList } from './ConfirmationList';
import { EmptyInbox } from './EmptyInbox';
import { givesForNothing, kindOf } from './parse';
import { useInbox } from './useInbox';

const FILTERS = ['all', 'trade', 'login', 'market'] as const;

/** After the selection moves by itself, hotkeys pause so a quick second press cannot decide the next request. */
const HOTKEY_PAUSE_MS = 500;

export function InboxPage() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const desktop = useIsDesktop();
  const [params, setParams] = useSearchParams();
  const { data: accounts } = useAccounts();
  const { openReconnect } = useActions();
  const { items, decide, handled, isPending, isError, error } = useInbox();
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('all');
  const [accountId, setAccountId] = useState<number | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const movedAt = useRef(0);
  const lastIndex = useRef(0);

  const byAccount = useMemo(
    () => items.filter((item) => accountId === null || item.accountId === accountId),
    [items, accountId]
  );
  const visible = useMemo(
    () => byAccount.filter((item) => filter === 'all' || kindOf(item) === filter),
    [byAccount, filter]
  );
  const selectedKey = params.get('item');
  const index = visible.findIndex((item) => inboxKey(item) === selectedKey);
  const selected = index >= 0 ? visible[index] : null;

  const select = useCallback(
    (key: string | null, replace = true) => setParams(key ? { item: key } : {}, { replace }),
    [setParams]
  );

  // Desktop always shows something. The choice is stored in the URL, so a new request never shifts it.
  useEffect(() => {
    if (selected) {
      lastIndex.current = index;
      return;
    }
    if (isPending) {
      return;
    }
    const next = desktop ? visible[Math.min(lastIndex.current, visible.length - 1)] : undefined;
    if (next) {
      movedAt.current = Date.now();
      select(inboxKey(next));
    } else if (selectedKey) {
      select(null);
    }
  }, [desktop, index, isPending, select, selected, selectedKey, visible]);

  const move = (step: number) => {
    const next = visible[index + step];
    if (next) {
      select(inboxKey(next));
    }
  };
  const decideSelected = (accept: boolean) => {
    if (selected && Date.now() - movedAt.current > HOTKEY_PAUSE_MS) {
      void decide(selected, accept);
    }
  };
  useHotkeys({
    KeyJ: () => move(1),
    KeyK: () => move(-1),
    KeyA: () => decideSelected(true),
    KeyR: () => decideSelected(false)
  });

  const sync = async () => {
    setSyncing(true);
    const alive = (accounts ?? []).filter((account) => statusOf(account) !== 'broken');
    const results = await Promise.allSettled(
      alive.map(async (account) => {
        await steamApi.trades(account.id);
        await steamApi.logins(account.id);
      })
    );
    const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failed) {
      toast.error(errorText(failed.reason));
    }
    await client.invalidateQueries({ queryKey: keys.inbox });
    setSyncing(false);
  };

  // "Approve all" never covers sign-ins or one-sided trades: those need a look each.
  const bulk = byAccount.filter((item) => kindOf(item) !== 'login' && !givesForNothing(item));
  const bulkAlias = accounts?.find((account) => account.id === accountId)?.alias;

  const approveAll = async () => {
    setBulkBusy(true);
    for (const item of bulk) {
      if (!(await decide(item, true))) {
        break;
      }
    }
    setBulkBusy(false);
    setBulkOpen(false);
  };

  if (accounts?.length === 0) {
    return <NoAccounts />;
  }

  const unhealthy = (accounts ?? []).filter((account) => ['attention', 'broken'].includes(statusOf(account)));
  const withItems = (accounts ?? []).filter(
    (account) => account.id === accountId || items.some((item) => item.accountId === account.id)
  );
  const showDetail = selected !== null;

  return (
    <div className="h-full md:grid md:grid-cols-[minmax(320px,384px)_1fr]">
      <section
        aria-label={t('nav.inbox')}
        className={clsx('min-h-0 flex-col md:flex md:border-r md:border-line', showDetail ? 'hidden' : 'flex')}
      >
        <div className="border-b border-line px-4 pb-3 md:pt-3.5">
          <div className="flex items-center gap-2">
            <h1 className="text-[26px] font-semibold leading-tight tracking-tight md:text-xl">{t('nav.inbox')}</h1>
            <span className="font-mono text-mute">{items.length}</span>
            <IconButton label={t('inbox.sync')} className="ml-auto" onClick={() => void sync()} disabled={syncing}>
              <RefreshCw size={16} className={clsx(syncing && 'animate-spin')} />
            </IconButton>
          </div>
          <CodesStrip className="-mx-4 mb-3 mt-1 !px-4 md:hidden" />
          <div className="flex gap-0.5 rounded-lg border border-line bg-panel p-0.5 md:mt-2" role="group" aria-label={t('inbox.filter')}>
            {FILTERS.map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={filter === value}
                onClick={() => setFilter(value)}
                className={clsx(
                  'flex h-9 flex-1 items-center justify-center gap-1 rounded-md text-xs font-medium md:h-7',
                  filter === value ? 'bg-raise text-ink' : 'text-mute hover:text-ink'
                )}
              >
                {t(`inbox.filters.${value}`)}
                <span className="font-mono text-[11px]">
                  {byAccount.filter((item) => value === 'all' || kindOf(item) === value).length}
                </span>
              </button>
            ))}
          </div>
          {(withItems.length > 1 || accountId !== null) && (
            <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label={t('nav.accounts')}>
              {[null, ...withItems].map((account) => {
                const active = accountId === (account?.id ?? null);
                return (
                  <button
                    key={account?.id ?? 'all'}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setAccountId(account?.id ?? null)}
                    className={clsx(
                      'h-8 max-w-[12rem] truncate rounded-full border px-3 text-xs md:h-6 md:px-2.5',
                      active ? 'border-ink2 bg-panel2 text-ink' : 'border-line text-mute hover:text-ink'
                    )}
                  >
                    {account?.alias ?? t('inbox.allAccounts')}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {bulkAlias && bulk.length > 1 && (
          <div className="flex items-center justify-between border-b border-line bg-panel px-4 py-1.5 text-xs text-ink2">
            <span>{t('inbox.bulkCount', { count: bulk.length })}</span>
            <Button variant="ghost" size="sm" className="!text-ok" onClick={() => setBulkOpen(true)}>
              <CheckCheck size={15} />
              {t('inbox.approveAll')}
            </Button>
          </div>
        )}

        <div className="min-h-0 flex-1 md:overflow-y-auto">
          {unhealthy.length > 0 && (
            <div className="space-y-2 px-3 pt-3">
              {unhealthy.map((account) => (
                <HealthBanner key={account.id} account={account} onFix={openReconnect} />
              ))}
            </div>
          )}
          {isPending ? (
            <p className="p-8 text-center text-mute">{t('common.loading')}</p>
          ) : isError ? (
            <p role="alert" className="p-8 text-center text-bad">
              {errorText(error)}
            </p>
          ) : visible.length > 0 ? (
            <ConfirmationList items={visible} selected={selectedKey} onSelect={(key) => select(key, desktop)} />
          ) : items.length > 0 ? (
            <p className="p-8 text-center text-mute">{t('inbox.filterEmpty')}</p>
          ) : desktop ? (
            <p className="p-8 text-center text-mute">{t('inbox.listEmpty')}</p>
          ) : (
            <EmptyInbox handled={handled} accounts={accounts ?? []} />
          )}
        </div>

        <div className="hidden gap-3 border-t border-line px-4 py-2 text-[11px] text-mute md:flex">
          {['J', 'K', 'A', 'R'].map((key) => (
            <span key={key}>
              <kbd className="mr-1 rounded border border-line2 bg-panel px-1 font-mono">{key}</kbd>
              {t(`inbox.keys.${key}`)}
            </span>
          ))}
        </div>
      </section>

      <section
        aria-label={t('inbox.details')}
        className={clsx('min-h-0 md:block md:overflow-y-auto', showDetail ? 'h-full' : 'hidden')}
      >
        {selected ? (
          <ConfirmationDetail
            key={inboxKey(selected)}
            item={selected}
            position={t('inbox.position', { index: index + 1, total: visible.length })}
            onBack={() => select(null)}
            onDecide={(accept) => void decide(selected, accept)}
          />
        ) : (
          desktop && !isPending && !isError && items.length === 0 && <EmptyInbox handled={handled} accounts={accounts ?? []} />
        )}
      </section>

      <Dialog
        open={bulkOpen}
        busy={bulkBusy}
        onClose={() => setBulkOpen(false)}
        title={t('inbox.bulkTitle', { alias: bulkAlias })}
        footer={
          <>
            <Button variant="ghost" disabled={bulkBusy} onClick={() => setBulkOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button variant="ok" disabled={bulkBusy || bulk.length === 0} onClick={() => void approveAll()}>
              {bulkBusy ? t('auth.pleaseWait') : t('inbox.approveCount', { count: bulk.length })}
            </Button>
          </>
        }
      >
        <p className="mb-3 text-ink2">{t('inbox.bulkHint')}</p>
        <ul className="divide-y divide-line rounded-lg border border-line">
          {bulk.map((item) => (
            <li key={inboxKey(item)} className="px-3 py-2">
              <div className="font-medium">{item.headline}</div>
              <div className="text-[13px] text-ink2">{item.summary}</div>
            </li>
          ))}
        </ul>
      </Dialog>
    </div>
  );
}
