import { ChevronRight, FolderCog, Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { PageHeader } from '../../components/PageHeader';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Select } from '../../components/ui/Input';
import { errorText } from '../../lib/errors';
import { useAccounts, useOrganization } from '../../lib/queries';
import { useActions } from '../actions';
import { AddAccountDialog } from './AddAccountDialog';
import { HealthBadge, HealthDot, needsReconnect, statusOf, useHealthText } from './health';
import { NoAccounts } from './NoAccounts';
import { OrganizeDialog } from './OrganizeDialog';

export function AccountsPage() {
  const { t } = useTranslation();
  const healthText = useHealthText();
  const { openReconnect } = useActions();
  const [params, setParams] = useSearchParams();
  const { data: accounts, isPending, isError, error } = useAccounts();
  const { data: organization } = useOrganization();
  const [organizing, setOrganizing] = useState(false);
  const [folder, setFolder] = useState('all');
  const [tag, setTag] = useState('all');

  const folders = organization?.folders ?? [];
  const tags = organization?.tags ?? [];
  const shown = (accounts ?? []).filter(
    (account) =>
      (folder === 'all' || String(account.folderId ?? 'none') === folder) &&
      (tag === 'all' || (account.tags ?? []).some((item) => String(item.id) === tag))
  );
  const healthy = (accounts ?? []).filter((account) => statusOf(account) === 'ok').length;

  return (
    <div className="mx-auto max-w-5xl p-4 md:p-7">
      <PageHeader
        title={t('nav.accounts')}
        hint={accounts?.length ? t('accounts.summary', { healthy, total: accounts.length }) : undefined}
        actions={
          <>
            <Button variant="secondary" onClick={() => setOrganizing(true)}>
              <FolderCog size={16} />
              {t('accounts.organizationTitle')}
            </Button>
            <Button onClick={() => setParams({ add: '1' })}>
              <Plus size={16} />
              {t('accounts.add')}
            </Button>
          </>
        }
      />

      {accounts && accounts.length > 0 && (folders.length > 0 || tags.length > 0) && (
        <div className="mb-3 flex flex-wrap gap-2">
          {folders.length > 0 && (
            <Select className="!w-auto" aria-label={t('accounts.filterByFolder')} value={folder} onChange={(event) => setFolder(event.target.value)}>
              <option value="all">{t('accounts.allFolders')}</option>
              <option value="none">{t('accounts.unassignedFolder')}</option>
              {folders.map((item) => (
                <option key={item.id} value={String(item.id)}>
                  {item.name}
                </option>
              ))}
            </Select>
          )}
          {tags.length > 0 && (
            <Select className="!w-auto" aria-label={t('accounts.filterByTag')} value={tag} onChange={(event) => setTag(event.target.value)}>
              <option value="all">{t('accounts.allTags')}</option>
              {tags.map((item) => (
                <option key={item.id} value={String(item.id)}>
                  {item.name}
                </option>
              ))}
            </Select>
          )}
        </div>
      )}

      {isPending && <p className="py-8 text-center text-mute">{t('common.loading')}</p>}
      {isError && (
        <p role="alert" className="py-8 text-center text-bad">
          {errorText(error)}
        </p>
      )}
      {accounts?.length === 0 && <NoAccounts />}
      {accounts && accounts.length > 0 && shown.length === 0 && <p className="py-8 text-center text-mute">{t('accounts.filterEmpty')}</p>}

      {shown.length > 0 && (
        <ul className="overflow-hidden rounded-xl border border-line bg-panel">
          {shown.map((account) => (
            <li key={account.id} className="flex items-center gap-3 border-b border-line pr-4 last:border-b-0 hover:bg-panel2">
              <Link to={`/accounts/${account.id}`} className="flex min-h-[64px] min-w-0 flex-1 items-center gap-3 py-2.5 pl-4">
                <HealthDot account={account} />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold">{account.alias}</span>
                    {account.folderName && <Badge>{account.folderName}</Badge>}
                    {(account.tags ?? []).map((item) => (
                      <Badge key={item.id}>{item.name}</Badge>
                    ))}
                  </span>
                  <span className="block text-[13px] text-mute">{healthText(account)}</span>
                </span>
                <span className="hidden md:inline">
                  <HealthBadge account={account} />
                </span>
              </Link>
              {needsReconnect(account) ? (
                <Button size="sm" variant="secondary" onClick={() => openReconnect(account)}>
                  {t('health.reconnect')}
                </Button>
              ) : (
                <ChevronRight size={18} className="shrink-0 text-mute" aria-hidden="true" />
              )}
            </li>
          ))}
        </ul>
      )}

      {params.has('add') && <AddAccountDialog onClose={() => setParams({}, { replace: true })} />}
      {organizing && <OrganizeDialog onClose={() => setOrganizing(false)} />}
    </div>
  );
}
