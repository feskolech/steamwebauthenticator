import clsx from 'clsx';
import type { HTMLAttributes } from 'react';

export type BadgeVariant = 'default' | 'success' | 'warning' | 'danger' | 'info';

const VARIANT: Record<BadgeVariant, string> = {
  default: 'bg-panel2 text-ink2',
  success: 'bg-ok/10 text-ok',
  warning: 'bg-warn/10 text-warn',
  danger: 'bg-bad/10 text-bad',
  info: 'bg-info/10 text-info'
};

export function Badge({ className, variant = 'default', ...props }: HTMLAttributes<HTMLSpanElement> & { variant?: BadgeVariant }) {
  return (
    <span
      className={clsx('inline-flex min-h-[22px] items-center gap-1.5 rounded px-2 text-xs font-medium', VARIANT[variant], className)}
      {...props}
    />
  );
}
