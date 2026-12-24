import clsx from 'clsx';
import { Check, ChevronLeft, Info, TriangleAlert, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { Facts } from '../../components/ui/Facts';
import { useDateTime } from '../../lib/time';
import type { InboxItem } from '../../types';
import { KIND_ICON } from './ConfirmationList';
import { givesForNothing, kindOf, parseLogin } from './parse';
import { ItemPicture, TradeItems } from './TradeItems';

type Props = {
  item: InboxItem;
  position: string;
  onDecide: (accept: boolean) => void;
  onBack: () => void;
};

export function ConfirmationDetail({ item, position, onDecide, onBack }: Props) {
  const { t } = useTranslation();
  const dateTime = useDateTime();
  const kind = kindOf(item);
  const Icon = KIND_ICON[kind];
  const login = kind === 'login' ? parseLogin(item) : null;
  const risky = givesForNothing(item);
  const unknown = t('inbox.unknown');

  return (
    <article className="flex min-h-full flex-col">
      <div className="flex items-center justify-between px-2 pt-2 md:hidden">
        <Button variant="ghost" className="!px-2" onClick={onBack}>
          <ChevronLeft size={20} />
          {t('nav.inbox')}
        </Button>
        <span className="pr-3 font-mono text-xs text-mute">{position}</span>
      </div>

      <div className="w-full max-w-3xl flex-1 px-5 py-3 md:px-7 md:py-6">
        <p className="flex items-center gap-2 text-[13px] text-mute">
          <Icon size={15} />
          {item.accountAlias} · {t(`inbox.kind.${kind}`)}
        </p>
        {kind === 'trade' && item.icon && (
          <img
            src={item.icon}
            alt=""
            referrerPolicy="no-referrer"
            onError={(event) => {
              event.currentTarget.style.display = 'none';
            }}
            className="float-right ml-3 mt-1 h-12 w-12 rounded-lg object-cover"
          />
        )}
        <h1 className="mt-1.5 break-words text-[22px] font-semibold leading-tight tracking-tight md:text-2xl">
          {login ? t('inbox.loginHeading', { alias: item.accountAlias }) : item.headline}
        </h1>
        <p className="mt-1 text-ink2">{t(`inbox.lede.${kind}`)}</p>

        <div className="mt-5">
          {login ? (
            <Facts
              rows={[
                [t('inbox.device'), login.device || unknown],
                [t('inbox.platform'), t(`inbox.platforms.${login.platform ?? '0'}`, { defaultValue: unknown })],
                [t('inbox.ip'), login.ip ?? unknown],
                [t('inbox.place'), login.place ?? unknown],
                [t('inbox.time'), dateTime(item.created_at)]
              ]}
            />
          ) : item.details ? (
            <>
              <TradeItems details={item.details} />
              <p className="mt-3 text-[13px] text-mute">{dateTime(item.created_at)}</p>
            </>
          ) : (
            <div className="overflow-hidden rounded-xl border border-line bg-panel">
              {/* Shown whole: skin names contain " | " themselves, so splitting on it would cut them in half. */}
              {(item.summary || kind === 'market') && (
                <div className="flex items-center gap-4 border-b border-line px-4 py-3">
                  {kind === 'market' && <ItemPicture src={item.icon} className="h-20 w-24" />}
                  <p className="min-w-0 break-words text-base">{item.summary}</p>
                </div>
              )}
              <p className="px-4 py-3 text-[13px] text-mute">{dateTime(item.created_at)}</p>
            </div>
          )}
        </div>

        <p className={clsx('mt-4 flex gap-2 text-[13px]', risky ? 'text-bad' : 'text-ink2')}>
          {risky ? <TriangleAlert size={16} className="mt-0.5 shrink-0" /> : <Info size={16} className="mt-0.5 shrink-0 text-mute" />}
          {t(risky ? 'inbox.note.risky' : `inbox.note.${kind}`)}
        </p>
      </div>

      <div className="sticky bottom-0 grid grid-cols-[1fr_1.4fr] gap-2.5 border-t border-line bg-bg px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 md:flex md:items-center md:px-7 md:py-4">
        <Button variant="ok" className="max-md:order-2 max-md:h-12" onClick={() => onDecide(true)}>
          <Check size={17} />
          {t(kind === 'login' ? 'inbox.approveLogin' : 'common.confirm')}
        </Button>
        <Button variant="reject" className="max-md:h-12" onClick={() => onDecide(false)}>
          <X size={17} />
          {t('common.reject')}
        </Button>
        <span className="ml-auto hidden font-mono text-xs text-mute md:inline">{position}</span>
      </div>
    </article>
  );
}
