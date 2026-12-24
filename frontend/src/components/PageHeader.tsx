import type { ReactNode } from 'react';

export function PageHeader({ title, hint, actions }: { title: string; hint?: string; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-3">
      <div className="mr-auto min-w-0">
        <h1 className="text-[26px] font-semibold leading-tight tracking-tight md:text-[22px]">{title}</h1>
        {hint && <p className="text-[13px] text-mute">{hint}</p>}
      </div>
      {actions}
    </div>
  );
}
