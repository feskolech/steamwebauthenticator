import clsx from 'clsx';
import { useAccounts } from '../../lib/queries';
import { CodeCell, CodeRing } from './CodeCell';
import { useCodes } from './totpClock';

export function CodesStrip({ className }: { className?: string }) {
  const { data: accounts = [] } = useAccounts();
  const { codes, stale } = useCodes();
  if (accounts.length === 0) {
    return <div className={className} />;
  }
  return (
    <div className={clsx('no-scrollbar flex min-w-0 items-center gap-2 overflow-x-auto p-0.5', className)}>
      <CodeRing />
      {accounts.map((account) => (
        <CodeCell key={account.id} account={account} code={codes[account.id]} stale={stale} />
      ))}
    </div>
  );
}
