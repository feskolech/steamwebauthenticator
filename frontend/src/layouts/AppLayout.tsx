import clsx from 'clsx';
import { Inbox, KeyRound, LogOut, Plus, ScanLine, ScrollText, Settings2, ShieldCheck, Users, WifiOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, Outlet, useLocation, useSearchParams } from 'react-router-dom';
import { SensitiveAuthProvider } from '../components/security/SensitiveAuth';
import { Button } from '../components/ui/Button';
import { useAuth } from '../contexts/AuthContext';
import { HealthDot, statusOf } from '../features/accounts/health';
import { ActionsProvider, useActions } from '../features/actions';
import { CodesStrip } from '../features/codes/CodesStrip';
import { useHotkeys } from '../lib/hotkeys';
import { useLiveEvents } from '../lib/liveEvents';
import { useOnline } from '../lib/media';
import { useAccounts, useInboxQuery } from '../lib/queries';

const MAIN = [
  { to: '/inbox', icon: Inbox, label: 'nav.inbox' },
  { to: '/codes', icon: KeyRound, label: 'nav.codes' },
  { to: '/accounts', icon: Users, label: 'nav.accounts' },
  { to: '/logs', icon: ScrollText, label: 'nav.logs' }
] as const;

const navClass = ({ isActive }: { isActive: boolean }) =>
  clsx(
    'flex h-9 items-center gap-2.5 rounded-md px-2.5 font-medium transition-colors',
    isActive ? 'bg-panel2 text-ink' : 'text-ink2 hover:bg-panel'
  );

export function AppLayout() {
  return (
    <SensitiveAuthProvider>
      <ActionsProvider>
        <Shell />
      </ActionsProvider>
    </SensitiveAuthProvider>
  );
}

function Shell() {
  const { t } = useTranslation();
  const { openQr } = useActions();
  const { user, logout } = useAuth();
  const { data: accounts = [] } = useAccounts();
  const { data: inbox = [] } = useInboxQuery();
  const online = useOnline();
  const location = useLocation();
  const [params] = useSearchParams();
  useLiveEvents();
  useHotkeys({ KeyQ: () => openQr() });

  // On phones an open request takes the whole screen, with its own decision bar at the bottom.
  const phoneDetail = location.pathname === '/inbox' && params.has('item');

  return (
    <div className="flex h-dvh flex-col">
      {!online && (
        <div role="status" className="flex items-center justify-center gap-2 bg-warn px-4 py-1.5 text-[13px] font-medium text-on-status">
          <WifiOff size={15} />
          {t('common.offline')}
        </div>
      )}
      <header className="hidden h-[52px] shrink-0 items-center gap-3.5 border-b border-line bg-panel pl-4 pr-3.5 md:flex">
        <Link to="/inbox" className="flex w-[172px] shrink-0 items-center gap-2 text-[15px] font-semibold tracking-tight">
          <ShieldCheck size={20} />
          {t('appShort')}
        </Link>
        <CodesStrip className="flex-1" />
        <Button size="sm" className="!h-9" onClick={() => openQr()}>
          <ScanLine size={16} />
          {t('qr.open')}
          <kbd className="rounded border border-current px-1 font-mono text-[11px]">{'Q'}</kbd>
        </Button>
      </header>

      <div className="flex min-h-0 flex-1">
        <nav aria-label={t('nav.main')} className="hidden w-[196px] shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-line p-2.5 md:flex">
          {MAIN.map(({ to, icon: Icon, label }) => (
            <NavLink key={to} to={to} end={to === '/accounts'} className={navClass}>
              <Icon size={16} />
              {t(label)}
              {to === '/inbox' && inbox.length > 0 && (
                <span className="ml-auto min-w-5 rounded-full bg-ink px-1.5 text-center font-mono text-[11px] leading-[18px] text-on-ink">
                  {inbox.length}
                </span>
              )}
            </NavLink>
          ))}

          <div className="section-label px-2.5 pb-1.5 pt-4">{t('nav.accounts')}</div>
          {accounts.map((account) => {
            const pending = inbox.filter((item) => item.accountId === account.id).length;
            return (
              <NavLink
                key={account.id}
                to={`/accounts/${account.id}`}
                className={({ isActive }) =>
                  clsx(
                    'flex h-8 shrink-0 items-center gap-2.5 rounded-md px-2.5 text-[13px] transition-colors hover:bg-panel',
                    isActive && 'bg-panel2',
                    statusOf(account) === 'broken' ? 'text-bad' : 'text-ink2'
                  )
                }
              >
                <HealthDot account={account} />
                <span className="truncate">{account.alias}</span>
                {pending > 0 && <span className="ml-auto font-mono text-[11px] text-mute">{pending}</span>}
              </NavLink>
            );
          })}
          <Link to="/accounts?add=1" className="flex h-8 shrink-0 items-center gap-2 rounded-md px-2 text-[13px] text-mute hover:bg-panel hover:text-ink">
            <Plus size={15} />
            {t('accounts.add')}
          </Link>

          <div className="mt-auto space-y-0.5 border-t border-line pt-2.5">
            <Link to="/settings" className="flex items-center gap-2 px-2.5 py-1.5 text-xs text-mute hover:text-ink">
              <span className={clsx('h-[7px] w-[7px] rounded-full', user?.telegramLinked ? 'bg-ok' : 'bg-line2')} />
              {t(user?.telegramLinked ? 'nav.telegramOn' : 'nav.telegramOff')}
            </Link>
            <NavLink to="/settings" className={navClass}>
              <Settings2 size={16} />
              {t('nav.settings')}
            </NavLink>
            {user?.role === 'admin' && (
              <NavLink to="/admin" className={navClass}>
                <ShieldCheck size={16} />
                {t('nav.admin')}
              </NavLink>
            )}
            <button type="button" onClick={() => void logout()} className={clsx(navClass({ isActive: false }), 'w-full')}>
              <LogOut size={16} />
              {t('auth.signOut')}
            </button>
          </div>
        </nav>

        <main className="relative min-w-0 flex-1 overflow-y-auto">
          {!phoneDetail && (
            <div className="flex items-center justify-between px-4 pt-[max(0.25rem,env(safe-area-inset-top))] md:hidden">
              <span className="flex items-center gap-1.5 text-[13px] font-semibold text-ink2">
                <ShieldCheck size={16} />
                {t('appShort')}
              </span>
              <NavLink
                to="/settings"
                aria-label={t('nav.settings')}
                className={({ isActive }) => clsx('-mr-2 grid h-10 w-10 place-items-center rounded-lg', isActive ? 'text-ink' : 'text-mute')}
              >
                <Settings2 size={20} />
              </NavLink>
            </div>
          )}
          <Outlet />
        </main>
      </div>

      {!phoneDetail && (
        <nav
          aria-label={t('nav.main')}
          className="grid shrink-0 grid-cols-5 border-t border-line bg-panel pb-[env(safe-area-inset-bottom)] md:hidden"
        >
          <Tab {...MAIN[0]} count={inbox.length} />
          <Tab {...MAIN[1]} />
          <button type="button" aria-label={t('qr.open')} onClick={() => openQr()} className="grid place-items-center">
            <span className="grid h-11 w-11 place-items-center rounded-xl bg-ink text-on-ink">
              <ScanLine size={22} />
            </span>
          </button>
          <Tab {...MAIN[2]} />
          <Tab {...MAIN[3]} />
        </nav>
      )}
    </div>
  );
}

function Tab({ to, icon: Icon, label, count = 0 }: (typeof MAIN)[number] & { count?: number }) {
  const { t } = useTranslation();
  return (
    <NavLink
      to={to}
      className={({ isActive }) =>
        clsx('relative flex h-[60px] flex-col items-center justify-center gap-1 text-[11px]', isActive ? 'text-ink' : 'text-mute')
      }
    >
      <Icon size={21} />
      {t(label)}
      {count > 0 && (
        <span className="absolute left-1/2 top-1.5 ml-1.5 min-w-4 rounded-full bg-ink px-1 text-center font-mono text-[10px] font-semibold leading-4 text-on-ink">
          {count}
        </span>
      )}
    </NavLink>
  );
}
