import clsx from 'clsx';
import { X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from './Button';

type Props = {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  headerExtra?: ReactNode;
  /** Blocks Esc, the close button and backdrop clicks while a request is running. */
  busy?: boolean;
};

/** Native modal <dialog>: focus trap, Esc and an inert page come from the browser. Bottom sheet on phones. */
export function Dialog({ open, onClose, title, children, footer, headerExtra, busy = false }: Props) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (open && dialog && !dialog.open) {
      dialog.showModal();
    }
  }, [open]);

  if (!open) {
    return null;
  }

  const close = () => {
    if (!busy) {
      onClose();
    }
  };

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onMouseDown={(event) => {
        if (event.target === ref.current) {
          close();
        }
      }}
      className={clsx(
        'm-0 mt-auto max-h-[92dvh] w-full max-w-none overflow-y-auto rounded-t-2xl border border-line2 bg-panel p-0 text-ink shadow-2xl',
        'md:m-auto md:w-[520px] md:rounded-2xl'
      )}
    >
      <div>
        <div className="flex items-center gap-2 border-b border-line py-2.5 pl-5 pr-3">
          <h2 id={titleId} className="mr-auto text-base font-semibold">
            {title}
          </h2>
          {headerExtra}
          <IconButton label={t('common.close')} onClick={close} disabled={busy}>
            <X size={18} />
          </IconButton>
        </div>
        <div className="p-5">{children}</div>
        {footer && (
          <div className="flex justify-end gap-2 border-t border-line px-5 pb-[max(0.875rem,env(safe-area-inset-bottom))] pt-3.5 max-md:[&>button]:h-12 max-md:[&>button]:flex-1">
            {footer}
          </div>
        )}
      </div>
    </dialog>
  );
}
