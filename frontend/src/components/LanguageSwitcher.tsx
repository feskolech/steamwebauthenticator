import clsx from 'clsx';
import { useTranslation } from 'react-i18next';

type Props = {
  onChange?: (lang: 'en' | 'ru') => void;
};

export function LanguageSwitcher({ onChange }: Props) {
  const { i18n, t } = useTranslation();
  const current = i18n.language.startsWith('ru') ? 'ru' : 'en';

  return (
    <div role="group" aria-label={t('settings.language')} className="flex rounded-lg border border-line p-0.5">
      {(['en', 'ru'] as const).map((lang) => (
        <button
          key={lang}
          type="button"
          aria-pressed={current === lang}
          onClick={() => {
            if (lang !== current) {
              void i18n.changeLanguage(lang);
              onChange?.(lang);
            }
          }}
          className={clsx('h-8 rounded-md px-2.5 text-xs font-semibold', current === lang ? 'bg-raise text-ink' : 'text-mute hover:text-ink')}
        >
          {lang.toUpperCase()}
        </button>
      ))}
    </div>
  );
}
