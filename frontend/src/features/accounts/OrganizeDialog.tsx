import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { accountOrganizationApi } from '../../api';
import { Button, IconButton } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Input } from '../../components/ui/Input';
import { errorText } from '../../lib/errors';
import { keys, useOrganization } from '../../lib/queries';

export function OrganizeDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { data } = useOrganization();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (action: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await Promise.all([
        client.invalidateQueries({ queryKey: keys.organization }),
        client.invalidateQueries({ queryKey: keys.accounts })
      ]);
      return true;
    } catch (failure) {
      setError(errorText(failure, 'accounts.organizationSaveFailed'));
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={onClose} title={t('accounts.organizationTitle')}>
      <p className="mb-4 text-ink2">{t('accounts.organizationHint')}</p>
      <NameList
        title={t('accounts.folderLabel')}
        empty={t('accounts.noFolders')}
        placeholder={t('accounts.newFolderPlaceholder')}
        items={data?.folders ?? []}
        busy={busy}
        onAdd={(name) => run(() => accountOrganizationApi.createFolder(name))}
        onRemove={(id) => void run(() => accountOrganizationApi.deleteFolder(id))}
      />
      <NameList
        title={t('accounts.tagLabel')}
        empty={t('accounts.noTags')}
        placeholder={t('accounts.newTagPlaceholder')}
        items={data?.tags ?? []}
        busy={busy}
        onAdd={(name) => run(() => accountOrganizationApi.createTag(name))}
        onRemove={(id) => void run(() => accountOrganizationApi.deleteTag(id))}
      />
      {error && (
        <p role="alert" className="text-bad">
          {error}
        </p>
      )}
    </Dialog>
  );
}

type NameListProps = {
  title: string;
  empty: string;
  placeholder: string;
  items: Array<{ id: number; name: string }>;
  busy: boolean;
  onAdd: (name: string) => Promise<boolean>;
  onRemove: (id: number) => void;
};

function NameList({ title, empty, placeholder, items, busy, onAdd, onRemove }: NameListProps) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  return (
    <section className="mb-5">
      <h3 className="section-label mb-2">{title}</h3>
      {items.length === 0 && <p className="mb-2 text-[13px] text-mute">{empty}</p>}
      <ul>
        {items.map((item) => (
          <li key={item.id} className="flex items-center justify-between">
            {item.name}
            <IconButton label={t('common.deleteNamed', { name: item.name })} disabled={busy} onClick={() => onRemove(item.id)}>
              <Trash2 size={15} />
            </IconButton>
          </li>
        ))}
      </ul>
      <form
        className="mt-1 flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim()) {
            void onAdd(name.trim()).then((added) => added && setName(''));
          }
        }}
      >
        <Input aria-label={placeholder} placeholder={placeholder} value={name} onChange={(event) => setName(event.target.value)} />
        <Button type="submit" variant="secondary" disabled={busy || !name.trim()}>
          {t('common.add')}
        </Button>
      </form>
    </section>
  );
}
