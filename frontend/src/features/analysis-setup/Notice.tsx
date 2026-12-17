import type { ReactNode } from 'react';
import { AlertIcon, cn } from '@/components/ui';

export interface NoticeProps {
  readonly children: ReactNode;
  /** A follow-up action, such as "Use 100 m". */
  readonly action?: ReactNode;
  readonly className?: string;
}

/**
 * A "heads-up" about something that is allowed but will be slow. The warning icon and the words
 * carry the meaning; the amber colour is only extra. Not a live region: the content is already on
 * screen when the person is looking at the control that caused it.
 */
export function Notice({ children, action, className }: NoticeProps) {
  return (
    <div
      className={cn(
        'flex items-start gap-2 rounded-panel border border-warning bg-warning-bg p-3 text-sm text-warning',
        className,
      )}
    >
      <AlertIcon className="mt-0.5 shrink-0" />
      <div className="flex min-w-0 flex-col items-start gap-2">
        <p>{children}</p>
        {action}
      </div>
    </div>
  );
}
