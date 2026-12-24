import clsx from 'clsx';
import { ArrowLeftRight, CircleHelp, LogIn, Store } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { inboxKey } from '../../lib/queries';
import { useTimeAgo } from '../../lib/time';
import type { InboxItem } from '../../types';
import { givesForNothing, itemNames, kindOf, parseLogin, type InboxKind } from './parse';

export const KIND_ICON = { trade: ArrowLeftRight, login: LogIn, market: Store, other: CircleHelp };
const KIND_COLOR: Record<InboxKind, string> = { trade: 'text-info', login: 'text-warn', market: 'text-ok', other: 'text-ink2' };

type Props = { items: InboxItem[]; selected: string | null; onSelect: (key: string) => void };

export function ConfirmationList({ items, selected, onSelect }: Props) {
  return (
    <ul className="py-1">
      {items.map((item) => (
        <Row key={inboxKey(item)} item={item} selected={inboxKey(item) === selected} onSelect={onSelect} />
      ))}
    </ul>
  );
}

function Row({ item, selected, onSelect }: { item: InboxItem; selected: boolean; onSelect: (key: string) => void }) {
  const { t } = useTranslation();
  const ago = useTimeAgo();
  const ref = useRef<HTMLButtonElement>(null);
  const kind = kindOf(item);
  const Icon = KIND_ICON[kind];
  const login = kind === 'login' ? parseLogin(item) : null;

  useEffect(() => {
    if (selected) {
      ref.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [selected]);

  return (
    <li>
      <button
        ref={ref}
        type="button"
        aria-current={selected || undefined}
        onClick={() => onSelect(inboxKey(item))}
        className={clsx(
          'grid w-full grid-cols-[32px_1fr_auto] gap-2.5 border-l-2 border-transparent px-4 py-3 text-left transition-colors',
          selected ? 'md:border-ink md:bg-panel2' : 'hover:bg-panel'
        )}
      >
        <span className={clsx('grid h-8 w-8 place-items-center rounded-lg bg-panel2', KIND_COLOR[kind])}>
          <Icon size={16} />
        </span>
        <span className="min-w-0">
          <span className="block truncate text-xs text-mute">
            {item.accountAlias} · {t(`inbox.kind.${kind}`)}
          </span>
          <span className="block truncate font-semibold">{login ? t('inbox.loginTitle') : item.headline}</span>
          <span className="block truncate text-[13px] text-ink2">
            {login
              ? [login.device, login.place].filter(Boolean).join(' · ')
              : item.details
                ? `${itemNames(item.details.give) || t('inbox.nothing')} → ${itemNames(item.details.receive) || t('inbox.nothing')}`
                : item.summary}
          </span>
          {givesForNothing(item) && <span className="mt-1 block text-xs font-medium text-bad">{t('inbox.givesNothing')}</span>}
        </span>
        <time dateTime={item.created_at} className="text-xs text-mute">
          {ago(item.created_at)}
        </time>
      </button>
    </li>
  );
}
