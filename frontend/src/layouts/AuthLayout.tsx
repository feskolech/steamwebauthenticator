import { ShieldCheck } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { LanguageSwitcher } from '../components/LanguageSwitcher';
import { ThemeToggle } from '../components/ThemeToggle';

export function AuthLayout({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-dvh flex-col items-center px-4 py-6 md:justify-center">
      <div className="w-full max-w-md">
        <div className="mb-6 flex items-center justify-between gap-3">
          <span className="flex items-center gap-2 text-lg font-semibold tracking-tight">
            <ShieldCheck size={24} />
            {t('appName')}
          </span>
          <div className="flex items-center gap-1">
            <LanguageSwitcher />
            <ThemeToggle />
          </div>
        </div>
        <div className="rounded-2xl border border-line bg-panel p-5 md:p-7">{children}</div>
      </div>
    </div>
  );
}
