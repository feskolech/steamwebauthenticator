import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { accountApi, accountOrganizationApi, authApi, steamApi } from '../api';
import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';
import { Card } from '../components/ui/Card';
import { Input } from '../components/ui/Input';
import { SensitiveActionModal } from '../components/security/SensitiveActionModal';
import type { Account, AccountFolder, AccountTag, ConfirmationQueueItem } from '../types';

async function decodeQrImage(file: File): Promise<string> {
  const imageUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const nextImage = new Image();
      nextImage.onload = () => resolve(nextImage);
      nextImage.onerror = () => reject(new Error('Unable to open the image'));
      nextImage.src = imageUrl;
    });
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) {
      throw new Error('Image decoding is unavailable in this browser');
    }
    context.drawImage(image, 0, 0);
    // Load the decoder only when the user uploads an image, not with the main dashboard bundle.
    const { default: jsQR } = await import('jsqr');
    const result = jsQR(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height, {
      inversionAttempts: 'attemptBoth'
    });
    if (!result?.data) {
      throw new Error('No QR code was found in this image');
    }
    return result.data;
  } finally {
    URL.revokeObjectURL(imageUrl);
  }
}

export function AccountDetailPage() {
  const { t } = useTranslation();
  const params = useParams<{ id: string }>();
  const accountId = Number(params.id);

  const [account, setAccount] = useState<Account | null>(null);
  const [queue, setQueue] = useState<ConfirmationQueueItem[]>([]);
  const [folders, setFolders] = useState<AccountFolder[]>([]);
  const [tags, setTags] = useState<AccountTag[]>([]);
  const [selectedFolderId, setSelectedFolderId] = useState<string>('none');
  const [selectedTagIds, setSelectedTagIds] = useState<number[]>([]);
  const [steamLoginSecure, setSteamLoginSecure] = useState('');
  const [sessionid, setSessionid] = useState('');
  const [oauthToken, setOauthToken] = useState('');
  const [refreshToken, setRefreshToken] = useState('');
  const [steamPassword, setSteamPassword] = useState('');
  const [guardCode, setGuardCode] = useState('');
  const [reconnectBusy, setReconnectBusy] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [sensitiveModalOpen, setSensitiveModalOpen] = useState(false);
  const [sensitiveModalBusy, setSensitiveModalBusy] = useState(false);
  const [sensitiveModalError, setSensitiveModalError] = useState<string | null>(null);
  const [sensitiveAction, setSensitiveAction] = useState<'session' | 'recovery' | 'qr-login' | null>(null);
  const [organizationBusy, setOrganizationBusy] = useState(false);
  const [qrUrl, setQrUrl] = useState('');
  const [qrBusy, setQrBusy] = useState(false);

  const load = useCallback(async () => {
    const [accountRes, queueRes, organizationRes] = await Promise.all([
      accountApi.get(accountId),
      steamApi.queue(accountId),
      accountOrganizationApi.get()
    ]);
    setAccount(accountRes);
    setQueue(queueRes.items);
    setFolders(organizationRes.folders);
    setTags(organizationRes.tags);
    setSelectedFolderId(accountRes.folderId ? String(accountRes.folderId) : 'none');
    setSelectedTagIds((accountRes.tags ?? []).map((tag) => tag.id));
  }, [accountId]);

  useEffect(() => {
    if (!accountId) {
      return;
    }
    void load();
  }, [accountId, load]);

  if (!account) {
    return <div>{t('common.loading')}</div>;
  }

  const confirmSensitiveAction = async (password: string) => {
    if (!sensitiveAction) {
      return;
    }

    setSensitiveModalBusy(true);
    setSensitiveModalError(null);
    try {
      await authApi.reauthenticate(password);

      if (sensitiveAction === 'recovery') {
        const response = await accountApi.getRecoveryCode(accountId);
        setRecoveryCode(response.recoveryCode);
      }

      if (sensitiveAction === 'session') {
        await accountApi.setSession(accountId, { steamLoginSecure, sessionid, oauthToken, refreshToken });
        setMessage(t('accountDetail.sessionSaved'));
      }

      if (sensitiveAction === 'qr-login') {
        setQrBusy(true);
        const result = await steamApi.approveQrLogin(accountId, qrUrl);
        const target = [result.device, result.ip, result.location].filter(Boolean).join(' | ');
        setQrUrl('');
        setMessage(t('accountDetail.qrLoginApproved', { target: target || t('accountDetail.qrLoginUnknownDevice') }));
      }

      setSensitiveModalOpen(false);
      setSensitiveAction(null);
    } catch (error: any) {
      const nextMessage = error?.response?.data?.message || error?.message || t('auth.reauthFailed');
      setSensitiveModalError(nextMessage);
      if (sensitiveAction === 'session') {
        setMessage(nextMessage);
      }
    } finally {
      if (sensitiveAction === 'qr-login') {
        setQrBusy(false);
      }
      setSensitiveModalBusy(false);
    }
  };

  const saveOrganization = async () => {
    setOrganizationBusy(true);
    setMessage(null);
    try {
      await accountOrganizationApi.updateAccount(accountId, {
        folderId: selectedFolderId === 'none' ? null : Number(selectedFolderId),
        tagIds: selectedTagIds
      });
      await load();
      setMessage(t('accountDetail.organizationSaved'));
    } catch (error: any) {
      setMessage(error?.response?.data?.message || error?.message || t('accountDetail.organizationSaveFailed'));
    } finally {
      setOrganizationBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold">{account.alias}</h1>
            <div className="text-sm text-base-500">{account.steamid ?? t('accountDetail.noSteamId')}</div>
            <div className="mt-2 flex flex-wrap gap-1">
              {account.folderName && <Badge variant="success">{account.folderName}</Badge>}
              {(account.tags ?? []).map((tag) => (
                <Badge key={tag.id}>{tag.name}</Badge>
              ))}
            </div>
          </div>
          <div className="flex gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                void (async () => {
                  await steamApi.trades(accountId);
                  await steamApi.logins(accountId);
                  await load();
                })();
              }}
            >
              {t('accountDetail.refreshConfirms')}
            </Button>
            <label className="text-sm">
              <span className="sr-only">{t('accountDetail.autoConfirmTrades')}</span>
              <select
                className="input-base min-w-52"
                value={account.autoConfirmTrades ? account.autoConfirmTradeMode : 'off'}
                onChange={(event) => {
                  const mode = event.target.value as 'off' | 'all' | 'incoming_only';
                  void (async () => {
                    await accountApi.update(accountId, {
                      autoConfirmTrades: mode !== 'off',
                      autoConfirmTradeMode: mode === 'incoming_only' ? 'incoming_only' : 'all'
                    });
                    await load();
                  })();
                }}
              >
                <option value="off">{t('accountDetail.tradeAutoConfirmOff')}</option>
                <option value="all">{t('accountDetail.tradeAutoConfirmAll')}</option>
                <option value="incoming_only">{t('accountDetail.tradeAutoConfirmIncomingOnly')}</option>
              </select>
            </label>
            <Button
              onClick={() => {
                void (async () => {
                  await accountApi.update(accountId, {
                    autoConfirmLogins: !account.autoConfirmLogins
                  });
                  await load();
                })();
              }}
            >
              {t('accountDetail.autoConfirmLogins')}: {account.autoConfirmLogins ? t('common.on') : t('common.off')}
            </Button>
          </div>
        </div>
        <div className="mt-2 text-sm text-base-500">
          {t('accountDetail.autoConfirmTradesHint', { delay: account.autoConfirmDelaySec })}
        </div>
        <div className="mt-1 text-sm text-base-500">
          {t('accountDetail.autoConfirmLoginsHint', { delay: account.autoConfirmDelaySec })}
        </div>

        <div className="mt-4 grid gap-2 md:grid-cols-[140px_1fr_auto]">
          <Input
            type="number"
            min={0}
            max={60}
            defaultValue={account.autoConfirmDelaySec}
            onBlur={(event) => {
              const value = Number(event.target.value);
              void accountApi.update(accountId, { autoConfirmDelaySec: value });
            }}
          />
          <div className="self-center text-sm text-base-500">{t('accountDetail.autoConfirmDelay')}</div>
          <Button variant="secondary" onClick={() => void load()}>
            {t('accountDetail.reload')}
          </Button>
        </div>

        {account.hasRecoveryCode && (
          <div className="mt-3 rounded-xl border border-warning/40 bg-warning/10 p-3 text-sm">
            <div className="mb-2 font-semibold">{t('accountDetail.recoveryCodeTitle')}</div>
            {!recoveryCode && (
              <Button
                variant="secondary"
                onClick={() => {
                  setSensitiveAction('recovery');
                  setSensitiveModalError(null);
                  setSensitiveModalOpen(true);
                }}
              >
                {t('accountDetail.showRecoveryCode')}
              </Button>
            )}
            {recoveryCode && <code className="font-mono text-xs">{recoveryCode}</code>}
          </div>
        )}
      </Card>

      <Card>
        <h2 className="mb-3 text-base font-semibold">{t('accountDetail.organizationTitle')}</h2>
        <div className="grid gap-3 md:grid-cols-2">
          <label className="text-sm">
            <div className="mb-1">{t('accountDetail.folderLabel')}</div>
            <select
              className="input-base"
              value={selectedFolderId}
              onChange={(event) => setSelectedFolderId(event.target.value)}
            >
              <option value="none">{t('accountDetail.noFolder')}</option>
              {folders.map((folder) => (
                <option key={folder.id} value={String(folder.id)}>
                  {folder.name}
                </option>
              ))}
            </select>
          </label>

          <div className="text-sm">
            <div className="mb-1">{t('accountDetail.tagsLabel')}</div>
            <div className="flex flex-wrap gap-2">
              {tags.map((tag) => {
                const selected = selectedTagIds.includes(tag.id);
                return (
                  <Button
                    key={tag.id}
                    variant={selected ? 'primary' : 'secondary'}
                    onClick={() => {
                      setSelectedTagIds((current) =>
                        current.includes(tag.id)
                          ? current.filter((id) => id !== tag.id)
                          : [...current, tag.id].sort((left, right) => left - right)
                      );
                    }}
                  >
                    {tag.name}
                  </Button>
                );
              })}
              {tags.length === 0 && <div className="text-base-500">{t('accountDetail.noTags')}</div>}
            </div>
          </div>
        </div>

        <div className="mt-3">
          <Button disabled={organizationBusy} onClick={() => void saveOrganization()}>
            {organizationBusy ? t('auth.pleaseWait') : t('accountDetail.saveOrganization')}
          </Button>
        </div>
      </Card>

      <Card>
        <h2 className="mb-2 text-base font-semibold">{t('accountDetail.qrLoginTitle')}</h2>
        <p className="mb-3 text-sm text-base-500">{t('accountDetail.qrLoginDescription')}</p>
        <div className="space-y-2">
          <Input
            value={qrUrl}
            placeholder={t('accountDetail.qrLoginUrl')}
            onChange={(event) => setQrUrl(event.target.value)}
          />
          <label className="block text-sm text-base-500">
            {t('accountDetail.qrLoginImage')}
            <Input
              className="mt-1"
              type="file"
              accept="image/*"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) {
                  return;
                }
                void (async () => {
                  setQrBusy(true);
                  try {
                    setQrUrl(await decodeQrImage(file));
                    setMessage(t('accountDetail.qrLoginDecoded'));
                  } catch (error: any) {
                    setMessage(error?.message || t('accountDetail.qrLoginDecodeFailed'));
                  } finally {
                    setQrBusy(false);
                    event.target.value = '';
                  }
                })();
              }}
            />
          </label>
          <Button
            disabled={qrBusy || !qrUrl.trim()}
            onClick={() => {
              setSensitiveAction('qr-login');
              setSensitiveModalError(null);
              setSensitiveModalOpen(true);
            }}
          >
            {qrBusy ? t('auth.pleaseWait') : t('accountDetail.qrLoginApprove')}
          </Button>
        </div>
      </Card>

      <Card>
        <h2 className="mb-3 text-base font-semibold">{t('accountDetail.steamSessionTitle')}</h2>
        <div className="space-y-2">
          <Input
            placeholder={t('accountDetail.steamLoginSecure')}
            value={steamLoginSecure}
            onChange={(event) => setSteamLoginSecure(event.target.value)}
          />
          <Input
            placeholder={t('accountDetail.sessionId')}
            value={sessionid}
            onChange={(event) => setSessionid(event.target.value)}
          />
          <Input
            placeholder={t('accountDetail.oauthToken')}
            value={oauthToken}
            onChange={(event) => setOauthToken(event.target.value)}
          />
          <Input
            placeholder={t('accountDetail.refreshToken')}
            value={refreshToken}
            onChange={(event) => setRefreshToken(event.target.value)}
          />
          <Button
            onClick={() => {
              setSensitiveAction('session');
              setSensitiveModalError(null);
              setSensitiveModalOpen(true);
            }}
          >
            {t('accountDetail.saveSession')}
          </Button>
          {message && <div className="text-sm text-base-500">{message}</div>}
        </div>
      </Card>

      <Card>
        <h2 className="mb-3 text-base font-semibold">{t('accountDetail.reconnectTitle')}</h2>
        <div className="mb-3 text-sm text-base-500">
          {t('accountDetail.reconnectDescription', { accountName: account.accountName })}
        </div>
        <div className="space-y-2">
          <Input
            type="password"
            placeholder={t('accountDetail.reconnectPassword')}
            value={steamPassword}
            onChange={(event) => setSteamPassword(event.target.value)}
          />
          <Input
            placeholder={t('accountDetail.reconnectGuardCode')}
            value={guardCode}
            onChange={(event) => setGuardCode(event.target.value)}
          />
          <Button
            disabled={reconnectBusy || !steamPassword.trim()}
            onClick={() => {
              void (async () => {
                setReconnectBusy(true);
                try {
                  const response = await accountApi.reconnect(accountId, {
                    password: steamPassword,
                    guardCode: guardCode.trim() || undefined
                  });
                  setSteamPassword('');
                  setGuardCode('');
                  setMessage(t('accountDetail.reconnectSuccess', { steamid: response.steamid }));
                  await load();
                } catch (error: any) {
                  setMessage(error?.response?.data?.message || error?.message || t('accountDetail.reconnectFailed'));
                } finally {
                  setReconnectBusy(false);
                }
              })();
            }}
          >
            {reconnectBusy ? t('auth.pleaseWait') : t('accountDetail.reconnectButton')}
          </Button>
        </div>
      </Card>

      <Card>
        <h2 className="mb-3 text-base font-semibold">{t('accountDetail.queueTitle')}</h2>
        <div className="space-y-2">
          {queue.map((item) => (
            <div key={item.confirmation_id} className="rounded-xl border border-base-200 p-3 dark:border-base-700">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold">{item.headline}</div>
                  <div className="text-xs text-base-500">{item.summary}</div>
                </div>
                <div className="flex gap-2">
                  <Button
                    className="h-8"
                    onClick={() => {
                      void (async () => {
                        if (item.kind === 'login') {
                          await steamApi.confirmLogin(accountId, item.confirmation_id, item.nonce);
                        } else {
                          await steamApi.confirmTrade(accountId, item.confirmation_id, item.nonce);
                        }
                        await load();
                      })();
                    }}
                  >
                    {t('common.confirm')}
                  </Button>
                  <Button
                    className="h-8"
                    variant="danger"
                    onClick={() => {
                      void (async () => {
                        if (item.kind === 'login') {
                          await steamApi.rejectLogin(accountId, item.confirmation_id, item.nonce);
                        } else {
                          await steamApi.rejectTrade(accountId, item.confirmation_id, item.nonce);
                        }
                        await load();
                      })();
                    }}
                  >
                    {t('common.reject')}
                  </Button>
                </div>
              </div>
            </div>
          ))}
          {queue.length === 0 && <div className="text-sm text-base-500">{t('accountDetail.noPending')}</div>}
        </div>
      </Card>

      <SensitiveActionModal
        open={sensitiveModalOpen}
        title={t('auth.sensitiveActionTitle')}
        description={
          sensitiveAction === 'recovery'
            ? t('auth.sensitiveRecoveryDescription')
            : sensitiveAction === 'qr-login'
              ? t('auth.sensitiveQrLoginDescription')
            : t('auth.sensitiveSessionDescription')
        }
        busy={sensitiveModalBusy}
        error={sensitiveModalError}
        onClose={() => {
          setSensitiveModalOpen(false);
          setSensitiveModalError(null);
          setSensitiveAction(null);
        }}
        onConfirm={(password) => {
          void confirmSensitiveAction(password);
        }}
      />
    </div>
  );
}
