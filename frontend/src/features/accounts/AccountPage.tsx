import clsx from 'clsx';
import { ChevronLeft, Download, KeyRound, RefreshCw, ScanLine, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { accountApi, accountOrganizationApi } from '../../api';
import { SensitiveCancelled, useSensitive } from '../../components/security/SensitiveAuth';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Dialog } from '../../components/ui/Dialog';
import { Input, Select } from '../../components/ui/Input';
import { Switch } from '../../components/ui/Switch';
import { errorText } from '../../lib/errors';
import { inboxKey, keys, useAccounts, useInboxQuery, useOrganization } from '../../lib/queries';
import { useDateTime } from '../../lib/time';
import type { Account } from '../../types';
import { useActions } from '../actions';
import { CodeCell, CodeRing } from '../codes/CodeCell';
import { useCodes } from '../codes/totpClock';
import { HealthBadge, needsReconnect, statusOf, useHealthText } from './health';

export function AccountPage() {
  const { t } = useTranslation();
  const id = Number(useParams<{ id: string }>().id);
  const { data: accounts, isPending } = useAccounts();
  const account = accounts?.find((item) => item.id === id);

  if (!account) {
    return (
      <div className="p-10 text-center">
        <p className="mb-3 text-ink2">{isPending ? t('common.loading') : t('accounts.notFound')}</p>
        {!isPending && (
          <Link to="/accounts" className="font-semibold underline">
            {t('nav.accounts')}
          </Link>
        )}
      </div>
    );
  }
  return <AccountView key={account.id} account={account} />;
}

function Section({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <Card className={className}>
      <h2 className="section-label mb-3">{title}</h2>
      {children}
    </Card>
  );
}

/** Runs a change and refreshes the account list; failures become a toast, a cancelled password prompt is silent. */
function useAccountAction() {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<unknown>, done?: string): Promise<boolean> => {
    setBusy(true);
    try {
      await action();
      await client.invalidateQueries({ queryKey: keys.accounts });
      if (done) {
        toast.success(done);
      }
      return true;
    } catch (failure) {
      if (!(failure instanceof SensitiveCancelled)) {
        toast.error(errorText(failure));
      }
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

function AccountView({ account }: { account: Account }) {
  const { t } = useTranslation();
  const dateTime = useDateTime();
  const { codes, stale } = useCodes();
  const { data: inbox = [] } = useInboxQuery();
  const pending = inbox.filter((item) => item.accountId === account.id);

  return (
    <div className="mx-auto max-w-5xl p-4 md:p-7">
      <Link to="/accounts" className="mb-2 inline-flex h-9 items-center gap-1 text-ink2 md:hidden">
        <ChevronLeft size={18} />
        {t('nav.accounts')}
      </Link>
      <header className="mb-5 flex flex-wrap items-center gap-3">
        <div className="mr-auto min-w-0">
          <h1 className="break-words text-[26px] font-semibold leading-tight tracking-tight md:text-2xl">{account.alias}</h1>
          <p className="text-[13px] text-mute">
            {[account.accountName, account.steamid, account.createdAt && t('accounts.addedOn', { date: dateTime(account.createdAt, { dateStyle: 'medium' }) })]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        {pending.length > 0 && (
          <Link to={`/inbox?item=${encodeURIComponent(inboxKey(pending[0]))}`}>
            <Badge variant="info">{t('accounts.pending', { count: pending.length })}</Badge>
          </Link>
        )}
        <HealthBadge account={account} />
      </header>

      <div className="grid items-start gap-3.5 lg:grid-cols-[1fr_300px]">
        <div className="space-y-3.5">
          <SessionCard account={account} />
          <AutoConfirmCard account={account} />
          <ManualSession account={account} />
        </div>
        <div className="space-y-3.5">
          <div className="relative">
            <CodeCell account={account} code={codes[account.id]} stale={stale} large />
            <CodeRing className="!absolute right-4 top-4" />
          </div>
          <OrganizationCard account={account} />
          <FilesCard account={account} />
        </div>
      </div>
    </div>
  );
}

function SessionCard({ account }: { account: Account }) {
  const { t } = useTranslation();
  const dateTime = useDateTime();
  const text = useHealthText();
  const { openQr, openReconnect } = useActions();
  const health = account.sessionHealth;
  const status = statusOf(account);
  const canQr = Boolean(health?.canApproveQr) && status !== 'broken';
  const facts: Array<[string, string]> = [
    [t('health.qr'), t(canQr ? 'health.qrYes' : 'health.qrNo')],
    ...(health?.refreshTokenExpiresAt && status !== 'broken'
      ? [[t('health.expires'), dateTime(health.refreshTokenExpiresAt, { dateStyle: 'medium' })] as [string, string]]
      : []),
    ...(health?.lastRefreshAt ? [[t('health.lastOk'), dateTime(health.lastRefreshAt)] as [string, string]] : []),
    ...(status !== 'ok' && health?.lastErrorAt ? [[t('health.lastError'), dateTime(health.lastErrorAt)] as [string, string]] : [])
  ];

  return (
    <Section
      title={t('health.title')}
      className={clsx(status === 'broken' && '!border-bad/55 !bg-bad/10', status === 'attention' && '!border-warn/45')}
    >
      <p className="text-base font-semibold">{text(account)}</p>
      <p className="mt-0.5 text-ink2">{t(`health.meaning.${status}`)}</p>
      <dl className="mt-4 grid gap-x-6 gap-y-3 sm:grid-cols-2">
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt className="text-xs text-mute">{name}</dt>
            <dd className="font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-4 flex flex-wrap gap-2">
        {needsReconnect(account) && (
          <Button variant={status === 'broken' ? 'danger' : 'primary'} onClick={() => openReconnect(account)}>
            <RefreshCw size={16} />
            {t('health.reconnect')}
          </Button>
        )}
        {canQr && (
          <Button variant="secondary" onClick={() => openQr(account.id)}>
            <ScanLine size={16} />
            {t('qr.open')}
          </Button>
        )}
      </div>
    </Section>
  );
}

function AutoConfirmCard({ account }: { account: Account }) {
  const { t } = useTranslation();
  const { busy, run } = useAccountAction();
  const [delay, setDelay] = useState(String(account.autoConfirmDelaySec));
  const mode = account.autoConfirmTrades ? account.autoConfirmTradeMode : 'off';

  const saveDelay = () => {
    const value = Math.min(60, Math.max(0, Math.round(Number(delay)) || 0));
    setDelay(String(value));
    if (value !== account.autoConfirmDelaySec) {
      void run(() => accountApi.update(account.id, { autoConfirmDelaySec: value }), t('settings.saved'));
    }
  };

  return (
    <Section title={t('accountDetail.autoConfirm')}>
      <div className="flex flex-col gap-2 border-b border-line pb-4 sm:flex-row sm:items-center sm:gap-4">
        <div className="flex-1">
          <div className="font-medium">{t('auto.trades')}</div>
          <div className="text-[13px] text-mute">{t(`auto.tradesHint.${mode}`)}</div>
        </div>
        <Select
          className="sm:!w-56"
          aria-label={t('auto.trades')}
          disabled={busy}
          value={mode}
          onChange={(event) => {
            const next = event.target.value;
            void run(
              () =>
                accountApi.update(account.id, {
                  autoConfirmTrades: next !== 'off',
                  autoConfirmTradeMode: next === 'incoming_only' ? 'incoming_only' : 'all'
                }),
              t('settings.saved')
            );
          }}
        >
          <option value="off">{t('auto.mode.off')}</option>
          <option value="incoming_only">{t('auto.mode.incoming_only')}</option>
          <option value="all">{t('auto.mode.all')}</option>
        </Select>
      </div>
      <div className="flex items-center gap-4 border-b border-line py-4">
        <div className="flex-1">
          <div className="font-medium">{t('auto.logins')}</div>
          <div className={clsx('text-[13px]', account.autoConfirmLogins ? 'text-warn' : 'text-mute')}>{t('auto.loginsHint')}</div>
        </div>
        <Switch
          label={t('auto.logins')}
          checked={account.autoConfirmLogins}
          disabled={busy}
          onChange={(next) => void run(() => accountApi.update(account.id, { autoConfirmLogins: next }), t('settings.saved'))}
        />
      </div>
      <label className="flex items-center gap-4 pt-4">
        <span className="flex-1">
          <span className="block font-medium">{t('auto.delay')}</span>
          <span className="block text-[13px] text-mute">{t('auto.delayHint')}</span>
        </span>
        <Input
          type="number"
          inputMode="numeric"
          min={0}
          max={60}
          className="!w-20 text-right"
          value={delay}
          onChange={(event) => setDelay(event.target.value)}
          onBlur={saveDelay}
          onKeyDown={(event) => event.key === 'Enter' && saveDelay()}
        />
      </label>
    </Section>
  );
}

function OrganizationCard({ account }: { account: Account }) {
  const { t } = useTranslation();
  const { busy, run } = useAccountAction();
  const { data } = useOrganization();
  const tagIds = (account.tags ?? []).map((tag) => tag.id);
  const update = (payload: { folderId?: number | null; tagIds?: number[] }) =>
    void run(() => accountOrganizationApi.updateAccount(account.id, payload));

  return (
    <Section title={t('accounts.organizationTitle')}>
      <Select
        aria-label={t('accountDetail.folderLabel')}
        disabled={busy}
        value={String(account.folderId ?? 'none')}
        onChange={(event) => update({ folderId: event.target.value === 'none' ? null : Number(event.target.value), tagIds })}
      >
        <option value="none">{t('accountDetail.noFolder')}</option>
        {(data?.folders ?? []).map((folder) => (
          <option key={folder.id} value={String(folder.id)}>
            {folder.name}
          </option>
        ))}
      </Select>
      <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label={t('accountDetail.tagsLabel')}>
        {(data?.tags ?? []).map((tag) => {
          const active = tagIds.includes(tag.id);
          return (
            <button
              key={tag.id}
              type="button"
              aria-pressed={active}
              disabled={busy}
              onClick={() => update({ folderId: account.folderId ?? null, tagIds: active ? tagIds.filter((id) => id !== tag.id) : [...tagIds, tag.id] })}
              className={clsx('h-8 rounded-full border px-3 text-[13px]', active ? 'border-ink2 bg-panel2 text-ink' : 'border-line text-mute hover:text-ink')}
            >
              {tag.name}
            </button>
          );
        })}
        {data?.tags.length === 0 && <p className="text-[13px] text-mute">{t('accountDetail.noTags')}</p>}
      </div>
    </Section>
  );
}

function FilesCard({ account }: { account: Account }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const sensitive = useSensitive();
  const { busy, run } = useAccountAction();
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [typed, setTyped] = useState('');

  const closeDelete = () => {
    setDeleting(false);
    setTyped('');
  };

  return (
    <Section title={t('accounts.files')}>
      <div className="space-y-2">
        <Button
          variant="secondary"
          className="w-full"
          disabled={busy}
          onClick={() => void run(() => sensitive(t('auth.sensitiveExportDescription'), () => accountApi.export(account.id, account.alias)))}
        >
          <Download size={16} />
          {t('accounts.exportButton')}
        </Button>
        <p className="text-xs text-mute">{t('accounts.exportHint')}</p>
        {account.hasRecoveryCode &&
          (recoveryCode ? (
            <div className="rounded-lg border border-warn/40 bg-warn/10 p-3">
              <div className="text-xs text-ink2">{t('accountDetail.recoveryCodeTitle')}</div>
              <code className="select-all font-mono text-base font-semibold">{recoveryCode}</code>
            </div>
          ) : (
            <Button
              variant="secondary"
              className="w-full"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const response = await sensitive(t('auth.sensitiveRecoveryDescription'), () => accountApi.getRecoveryCode(account.id));
                  setRecoveryCode(response.recoveryCode);
                })
              }
            >
              <KeyRound size={16} />
              {t('accountDetail.showRecoveryCode')}
            </Button>
          ))}
        <Button variant="reject" className="w-full" disabled={busy} onClick={() => setDeleting(true)}>
          <Trash2 size={16} />
          {t('accounts.deleteButton')}
        </Button>
      </div>

      <Dialog
        open={deleting}
        busy={busy}
        onClose={closeDelete}
        title={t('accounts.deleteTitle', { alias: account.alias })}
        footer={
          <>
            <Button variant="ghost" disabled={busy} onClick={closeDelete}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="danger"
              disabled={busy || typed.trim() !== account.alias}
              onClick={() =>
                void run(
                  () => sensitive(t('auth.sensitiveDeleteDescription'), () => accountApi.delete(account.id)),
                  t('accounts.deleted', { alias: account.alias })
                ).then((ok) => ok && navigate('/accounts'))
              }
            >
              {t('accounts.deleteForever')}
            </Button>
          </>
        }
      >
        <p className="mb-4 text-ink2">{t('accounts.deleteHint')}</p>
        <label className="block">
          <span className="mb-1.5 block font-medium">{t('accounts.deleteType', { alias: account.alias })}</span>
          <Input autoFocus autoComplete="off" value={typed} onChange={(event) => setTyped(event.target.value)} />
        </label>
      </Dialog>
    </Section>
  );
}

const SESSION_FIELDS = ['steamLoginSecure', 'sessionid', 'oauthToken', 'refreshToken'] as const;

/** Rarely needed escape hatch: paste session cookies by hand. */
function ManualSession({ account }: { account: Account }) {
  const { t } = useTranslation();
  const sensitive = useSensitive();
  const { busy, run } = useAccountAction();
  const [values, setValues] = useState<Partial<Record<(typeof SESSION_FIELDS)[number], string>>>({});
  const filled = Object.values(values).some((value) => value?.trim());

  return (
    <details className="rounded-xl border border-line px-4 md:px-5">
      <summary className="cursor-pointer py-3 text-[13px] text-mute hover:text-ink">{t('accounts.manualSession')}</summary>
      <form
        autoComplete="off"
        className="space-y-3 pb-5"
        onSubmit={(event) => {
          event.preventDefault();
          void run(
            () => sensitive(t('auth.sensitiveSessionDescription'), () => accountApi.setSession(account.id, values)),
            t('accountDetail.sessionSaved')
          ).then((ok) => ok && setValues({}));
        }}
      >
        <p className="text-[13px] text-ink2">{t('accounts.manualSessionHint')}</p>
        {SESSION_FIELDS.map((name) => (
          <label key={name} className="block">
            <span className="mb-1 block font-mono text-xs text-ink2">{name}</span>
            <Input
              type="password"
              autoComplete="off"
              className="font-mono"
              value={values[name] ?? ''}
              onChange={(event) => setValues((current) => ({ ...current, [name]: event.target.value }))}
            />
          </label>
        ))}
        <Button type="submit" variant="secondary" disabled={busy || !filled}>
          {t('accountDetail.saveSession')}
        </Button>
      </form>
    </details>
  );
}
