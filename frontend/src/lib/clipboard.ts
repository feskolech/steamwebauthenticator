import { toast } from 'sonner';
import i18n from '../i18n';

export async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    toast.error(i18n.t('common.copyFailed'));
    return false;
  }
}
