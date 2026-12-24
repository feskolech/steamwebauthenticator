import clsx from 'clsx';
import { OctagonAlert, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Badge, type BadgeVariant } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import type { Account, SessionHealth } from '../../types';

type Status = SessionHealth['status'];

const DOT: Record<Status, string> = { ok: 'bg-ok', refreshing: 'bg-info', attention: 'bg-warn', broken: 'bg-bad' };
const BADGE: Record<Status, BadgeVariant> = { ok: 'success', refreshing: 'info', attention: 'warning', broken: 'danger' };

export const statusOf = (account: Account): Status => account.sessionHealth?.status ?? 'ok';

/** Steam being down fixes itself; every other problem is solved by reconnecting. */
export const needsReconnect = (account: Account): boolean =>
  ['attention', 'broken'].includes(statusOf(account)) && account.sessionHealth?.reason !== 'steam_unavailable';

export function useHealthText() {
  const { t } = useTranslation();
  return (account: Account): string => {
    const health = account.sessionHealth;
    return health?.reason ? t(`health.reason.${health.reason}`) : t(`health.detail.${statusOf(account)}`);
  };
}

export function HealthDot({ account }: { account: Account }) {
  const { t } = useTranslation();
  const status = statusOf(account);
  return (
    <span role="img" aria-label={t(`health.${status}`)} className={clsx('h-[7px] w-[7px] shrink-0 rounded-full', DOT[status])} />
  );
}

export function HealthBadge({ account }: { account: Account }) {
  const { t } = useTranslation();
  const status = statusOf(account);
  return <Badge variant={BADGE[status]}>{t(`health.${status}`)}</Badge>;
}

export function HealthBanner({ account, onFix }: { account: Account; onFix: (account: Account) => void }) {
  const { t } = useTranslation();
  const text = useHealthText();
  const broken = statusOf(account) === 'broken';
  const Icon = broken ? OctagonAlert : TriangleAlert;
  return (
    <div
      className={clsx(
        'flex items-center gap-3 rounded-lg border px-3 py-2.5 text-[13px]',
        broken ? 'border-bad/45 bg-bad/10' : 'border-warn/40 bg-warn/10'
      )}
    >
      <Icon size={18} className={clsx('shrink-0', broken ? 'text-bad' : 'text-warn')} />
      <div className="min-w-0 flex-1">
        <div className="truncate font-semibold">{account.alias}</div>
        <div className="text-ink2">{text(account)}</div>
      </div>
      {needsReconnect(account) && (
        <Button size="sm" variant={broken ? 'danger' : 'secondary'} onClick={() => onFix(account)}>
          {t('health.reconnect')}
        </Button>
      )}
    </div>
  );
}
