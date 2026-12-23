import type { ReactNode } from 'react';
import { AccordionSection } from '../common';

/**
 * A block of the Detail tab of the DataLake page, as the sections of a dossier's detail: a folding section
 * (open by default; the choice kept for the session, within the page's AccordionMemory).
 */
export function SideSection({ id, title, icon, children, testId }: { id: string; title: string; icon?: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <div data-testid={testId}>
      <AccordionSection id={id} title={title} icon={icon} defaultOpen>
        {children}
      </AccordionSection>
    </div>
  );
}
