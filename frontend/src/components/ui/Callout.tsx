import type { ReactNode } from 'react';
import { cn } from './cn';
import { AlertIcon, CheckIcon, InfoIcon } from './icons';

export type CalloutTone = 'info' | 'success' | 'warning' | 'danger';

export interface CalloutProps {
  readonly tone?: CalloutTone;
  readonly title?: string;
  readonly children?: ReactNode;
  /**
   * Announce the callout to screen readers when it appears. Leave off for notes that are simply
   * part of the page; use it for results of an action.
   */
  readonly live?: boolean;
  readonly className?: string;
}

const TONES: Record<CalloutTone, string> = {
  info: 'border-border bg-accent-subtle text-fg',
  success: 'border-success bg-success-bg text-fg',
  warning: 'border-warning bg-warning-bg text-fg',
  danger: 'border-danger bg-danger-bg text-fg',
};

const ICON_TONES: Record<CalloutTone, string> = {
  info: 'text-accent',
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
};

function CalloutIcon({ tone }: { readonly tone: CalloutTone }) {
  if (tone === 'success') return <CheckIcon size={18} />;
  if (tone === 'info') return <InfoIcon size={18} />;
  return <AlertIcon size={18} />;
}

/**
 * A short note that stands out from the text around it: a tip, a caution or a result. Colour is
 * backed by an icon and words, never the only signal.
 */
export function Callout({ tone = 'info', title, children, live = false, className }: CalloutProps) {
  return (
    <div
      data-tone={tone}
      {...(live ? { role: tone === 'danger' ? 'alert' : 'status' } : {})}
      className={cn(
        'flex items-start gap-3 rounded-panel border p-3 text-sm',
        TONES[tone],
        className,
      )}
    >
      <span className={cn('mt-0.5 shrink-0', ICON_TONES[tone])}>
        <CalloutIcon tone={tone} />
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        {title ? <p className="font-semibold">{title}</p> : null}
        {children ? <div>{children}</div> : null}
      </div>
    </div>
  );
}
