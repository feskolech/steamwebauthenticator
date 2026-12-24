import clsx from 'clsx';
import type { ButtonHTMLAttributes } from 'react';

type Variant = 'primary' | 'ok' | 'secondary' | 'danger' | 'reject' | 'ghost';

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  size?: 'sm' | 'md' | 'lg';
};

const VARIANT: Record<Variant, string> = {
  primary: 'bg-ink text-on-ink hover:opacity-90',
  ok: 'bg-ok text-on-status hover:opacity-90',
  secondary: 'border border-line2 text-ink hover:bg-panel2',
  danger: 'bg-bad text-on-status hover:opacity-90',
  reject: 'border border-line2 text-ink2 hover:border-bad hover:text-bad',
  ghost: 'text-ink2 hover:bg-panel2 hover:text-ink'
};

const SIZE = {
  sm: 'h-8 px-3 text-[13px] rounded-md',
  md: 'h-10 px-4 text-sm rounded-lg',
  lg: 'h-12 px-5 text-[15px] rounded-xl'
};

export function Button({ variant = 'primary', size = 'md', type = 'button', className, ...props }: ButtonProps) {
  return (
    <button
      type={type}
      className={clsx(
        'inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap font-semibold transition active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100',
        SIZE[size],
        VARIANT[variant],
        className
      )}
      {...props}
    />
  );
}

/** Icon-only button: the label is required, screen readers have nothing else to read. */
export function IconButton({ label, className, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={clsx(
        'grid h-10 w-10 shrink-0 place-items-center rounded-lg text-mute transition hover:bg-panel2 hover:text-ink md:h-9 md:w-9',
        className
      )}
      {...props}
    />
  );
}
