import type { ReactNode } from 'react';

export function Facts({ rows }: { rows: Array<[string, ReactNode]> }) {
  return (
    <dl className="overflow-hidden rounded-xl border border-line bg-panel">
      {rows.map(([name, value]) => (
        <div key={name} className="grid grid-cols-[110px_1fr] gap-2 border-b border-line px-4 py-2.5 last:border-b-0 md:grid-cols-[150px_1fr]">
          <dt className="text-[13px] text-mute">{name}</dt>
          <dd className="min-w-0 break-words font-medium">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
