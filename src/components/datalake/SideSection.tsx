import type { ReactNode } from 'react';

/** A block of the side column of the DataLake page: a short title and its content. */
export function SideSection({ title, children, testId }: { title: string; children: ReactNode; testId?: string }) {
  return (
    <section className="px-3 py-2 border-b border-border-default" data-testid={testId}>
      <h2 className="text-xs font-semibold text-text-primary mb-1.5">{title}</h2>
      {children}
    </section>
  );
}
