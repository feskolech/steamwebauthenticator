import i18n from '../i18n';

type ErrorData = { code?: unknown; message?: unknown };

function dataOf(error: unknown): ErrorData | undefined {
  return (error as { response?: { data?: ErrorData } } | null)?.response?.data;
}

export function errorCode(error: unknown): string | undefined {
  const code = dataOf(error)?.code;
  return typeof code === 'string' ? code : undefined;
}

/** Text for the user: known backend codes are translated, otherwise the server's own message is shown. */
export function errorText(error: unknown, fallbackKey = 'errors.INTERNAL'): string {
  const code = errorCode(error);
  if (code && i18n.exists(`errors.${code}`)) {
    return i18n.t(`errors.${code}`);
  }
  const data = dataOf(error);
  if (typeof data?.message === 'string' && data.message) {
    return data.message;
  }
  const failed = error as { response?: unknown; isAxiosError?: boolean } | null;
  if (failed?.isAxiosError && !failed.response) {
    return i18n.t('errors.NETWORK');
  }
  return i18n.t(fallbackKey);
}
