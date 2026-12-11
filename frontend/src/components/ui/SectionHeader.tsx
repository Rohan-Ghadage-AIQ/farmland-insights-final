import type { ReactNode } from 'react';
import { cn } from './cn';

export interface SectionHeaderProps {
  readonly title: string;
  /** One short, plain-language sentence under the title. */
  readonly description?: ReactNode;
  /** A small control on the right (for example a "Clear" button). */
  readonly action?: ReactNode;
  /** Match the surrounding outline so heading order stays valid. Default 2. */
  readonly level?: 2 | 3 | 4;
  readonly id?: string;
  readonly className?: string;
}

/** Heading for a block of a panel: title, optional hint and an optional action at the end. */
export function SectionHeader({
  title,
  description,
  action,
  level = 2,
  id,
  className,
}: SectionHeaderProps) {
  const Heading = `h${String(level)}` as 'h2' | 'h3' | 'h4';
  return (
    <div className={cn('flex items-start justify-between gap-3', className)}>
      <div className="flex min-w-0 flex-col gap-0.5">
        <Heading id={id} className="text-md font-semibold text-fg">
          {title}
        </Heading>
        {description ? <p className="text-sm text-fg-muted">{description}</p> : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}
