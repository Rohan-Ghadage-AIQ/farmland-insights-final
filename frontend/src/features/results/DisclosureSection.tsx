import * as Collapsible from '@radix-ui/react-collapsible';
import { useId, useState, type ReactNode } from 'react';
import { ChevronDownIcon, cn } from '@/components/ui';

export interface DisclosureSectionProps {
  readonly title: string;
  /** Heading level of the title; pick the one that fits the outline around it. */
  readonly headingLevel?: 3 | 4 | 5;
  readonly defaultOpen?: boolean;
  /** Short status shown beside the title even while closed (a count, a rating). */
  readonly meta?: ReactNode;
  /** Keep the content in the page (hidden) while closed, for content that holds its own state. */
  readonly keepMounted?: boolean;
  readonly children: ReactNode;
  readonly className?: string;
}

/**
 * A titled section that can be folded away. The heading is the button, so a screen reader hears
 * "Radar soil moisture, button, collapsed", and the section keeps the same heading wherever it is
 * used. Closed content is not in the page at all, so it costs nothing to scan past.
 */
export function DisclosureSection({
  title,
  headingLevel = 4,
  defaultOpen = false,
  meta,
  keepMounted = false,
  children,
  className,
}: DisclosureSectionProps) {
  const titleId = useId();
  const [open, setOpen] = useState(defaultOpen);
  const Heading = `h${String(headingLevel)}` as 'h3' | 'h4' | 'h5';
  return (
    <section
      aria-labelledby={titleId}
      className={cn('rounded-panel border border-border bg-surface', className)}
    >
      <Collapsible.Root open={open} onOpenChange={setOpen}>
        <Heading className="m-0 text-base font-semibold text-fg">
          <Collapsible.Trigger className="group flex min-h-9 w-full items-center gap-2 rounded-panel px-3 py-1.5 text-left font-semibold">
            <ChevronDownIcon
              className="shrink-0 -rotate-90 text-fg-muted transition-transform duration-150 group-data-[state=open]:rotate-0"
              aria-hidden="true"
            />
            <span id={titleId} className="min-w-0 flex-1">
              {title}
            </span>
            {meta === undefined ? null : (
              <span className="flex shrink-0 items-center gap-1 text-sm font-normal text-fg-muted">
                {meta}
              </span>
            )}
          </Collapsible.Trigger>
        </Heading>
        <Collapsible.Content
          // Kept-mounted content is not hidden by Radix, so hide it here while closed.
          {...(keepMounted ? { forceMount: true, hidden: !open } : {})}
        >
          <div className="flex flex-col gap-3 border-t border-border px-3 pt-3 pb-3">
            {children}
          </div>
        </Collapsible.Content>
      </Collapsible.Root>
    </section>
  );
}
