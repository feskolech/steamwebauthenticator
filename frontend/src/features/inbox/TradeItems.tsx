import { ArrowDown, ArrowRight, Package } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TradeDetails, TradeItem } from '../../types';

/** Steam's own picture, or a neutral box when there is none or it does not load. */
export function ItemPicture({ src, className }: { src: string | null | undefined; className: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) {
    return (
      <span className={`grid shrink-0 place-items-center text-mute ${className}`}>
        <Package size={24} strokeWidth={1.5} aria-hidden="true" />
      </span>
    );
  }
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`shrink-0 object-contain ${className}`}
    />
  );
}

function Tile({ item }: { item: TradeItem }) {
  return (
    <li
      className="flex min-w-0 items-center gap-3 rounded-lg border border-l-4 border-line bg-panel p-2 pr-3"
      style={item.color ? { borderLeftColor: `#${item.color}` } : undefined}
    >
      <ItemPicture src={item.icon} className="h-14 w-16" />
      <span className="min-w-0 flex-1 break-words font-medium leading-snug">{item.name}</span>
      {item.amount > 1 && <span className="font-mono text-ink2">×{item.amount}</span>}
    </li>
  );
}

function Side({ title, items }: { title: string; items: TradeItem[] }) {
  const { t } = useTranslation();
  const total = items.reduce((sum, item) => sum + item.amount, 0);
  return (
    <section className="min-w-0">
      <h2 className="section-label mb-2 flex justify-between">
        {title}
        <span className="font-mono">{total}</span>
      </h2>
      {items.length > 0 ? (
        <ul className="space-y-2">
          {items.map((item) => (
            <Tile key={item.name} item={item} />
          ))}
        </ul>
      ) : (
        <p className="grid min-h-[74px] place-items-center rounded-lg border border-dashed border-line2 text-mute">{t('inbox.nothing')}</p>
      )}
    </section>
  );
}

export function TradeItems({ details }: { details: TradeDetails }) {
  const { t } = useTranslation();
  return (
    <div className="grid gap-3 lg:grid-cols-[1fr_24px_1fr]">
      <Side title={t('inbox.give')} items={details.give} />
      <span className="grid place-items-center text-mute lg:pt-6" aria-hidden="true">
        <ArrowRight size={20} className="hidden lg:block" />
        <ArrowDown size={20} className="lg:hidden" />
      </span>
      <Side title={t('inbox.receive')} items={details.receive} />
    </div>
  );
}
