import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

export function NoAccounts() {
  const { t } = useTranslation();
  return (
    <div className="mx-auto max-w-sm py-14 text-center">
      <h2 className="text-lg font-semibold">{t('accounts.emptyTitle')}</h2>
      <p className="mt-1 text-ink2">{t('accounts.emptyHint')}</p>
      <Link
        to="/accounts?add=1"
        className="mt-5 inline-flex h-10 items-center rounded-lg bg-ink px-4 font-semibold text-on-ink"
      >
        {t('accounts.add')}
      </Link>
    </div>
  );
}
