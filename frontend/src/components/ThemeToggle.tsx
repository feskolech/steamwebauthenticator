import { MoonStar, Sun } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../hooks/useTheme';
import { IconButton } from './ui/Button';

type Props = {
  onChange?: (theme: 'light' | 'dark') => void;
};

export function ThemeToggle({ onChange }: Props) {
  const { t } = useTranslation();
  const { theme, setTheme } = useTheme();

  return (
    <IconButton
      label={`${t('settings.theme')}: ${theme === 'dark' ? t('settings.dark') : t('settings.light')}`}
      onClick={() => {
        const next = theme === 'dark' ? 'light' : 'dark';
        setTheme(next);
        onChange?.(next);
      }}
    >
      {theme === 'dark' ? <Sun size={18} /> : <MoonStar size={18} />}
    </IconButton>
  );
}
