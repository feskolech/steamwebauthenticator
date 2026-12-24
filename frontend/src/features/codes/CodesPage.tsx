import { useTranslation } from 'react-i18next';
import { PageHeader } from '../../components/PageHeader';
import { useAccounts } from '../../lib/queries';
import { NoAccounts } from '../accounts/NoAccounts';
import { CodeCell, CodeRing } from './CodeCell';
import { useCodes } from './totpClock';

export function CodesPage() {
  const { t } = useTranslation();
  const { data: accounts } = useAccounts();
  const { codes, stale } = useCodes();
  return (
    <div className="p-4 md:p-7">
      <PageHeader title={t('nav.codes')} hint={t('codes.hint')} actions={<CodeRing />} />
      {accounts?.length === 0 && <NoAccounts />}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {accounts?.map((account) => (
          <CodeCell key={account.id} account={account} code={codes[account.id]} stale={stale} large />
        ))}
      </div>
    </div>
  );
}
