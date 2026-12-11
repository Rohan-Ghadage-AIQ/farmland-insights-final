import { useEffect, useState } from 'react';
import { Button } from '@/components/ui';

export interface RunningOverlayProps {
  readonly startedAt: number;
  readonly onCancel: () => void;
}

const STATUS_MESSAGE = 'Analysing your field…';
const DETAIL_MESSAGE =
  'We are collecting satellite images and weather for your field, then scoring each part of it. This usually takes a minute or two, and longer for big fields. You can keep this page open.';
/** After this long, say plainly that it is still working (and not stuck). */
const SLOW_AFTER_MS = 60_000;
const SLOW_MESSAGE =
  'Still working. Big fields and long periods take longer. You can cancel and try a larger grid size or a shorter period.';

function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes)}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Spec 3.4: a non-blocking progress state over the map while `/analyze` is in flight. An
 * indeterminate bar (never a fake percentage), what is happening, elapsed time, and Cancel
 * (`AbortController`, via `useAnalysisFlow`'s `cancel`).
 *
 * The ticking elapsed time sits outside the `aria-live` region so it is not re-announced every
 * second; the status is announced once, and again only when the "still working" note appears.
 */
export function RunningOverlay({ startedAt, onCancel }: RunningOverlayProps) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, []);

  const elapsed = now - startedAt;

  return (
    <div className="flex w-80 max-w-full flex-col items-center gap-3 rounded-panel border border-border bg-surface p-4 text-center shadow-float">
      <div
        aria-hidden="true"
        className="h-1.5 w-56 max-w-full overflow-hidden rounded-full bg-surface-muted"
      >
        <div className="fi-indeterminate-bar h-full w-1/3 rounded-full bg-accent" />
      </div>
      <div role="status" aria-live="polite" className="flex flex-col gap-1">
        <p className="text-base font-medium text-fg">{STATUS_MESSAGE}</p>
        <p className="text-sm text-fg-muted">{DETAIL_MESSAGE}</p>
        {elapsed >= SLOW_AFTER_MS ? <p className="text-sm text-fg">{SLOW_MESSAGE}</p> : null}
      </div>
      <p aria-hidden="true" className="text-sm tabular-nums text-fg-muted">
        {formatElapsed(elapsed)}
      </p>
      <Button variant="secondary" size="sm" onClick={onCancel}>
        Cancel analysis
      </Button>
      <style>{`
        @keyframes fi-indeterminate-bar {
          0% { transform: translateX(-100%); }
          100% { transform: translateX(300%); }
        }
        .fi-indeterminate-bar { animation: fi-indeterminate-bar 1.2s ease-in-out infinite; }
        @media (prefers-reduced-motion: reduce) {
          .fi-indeterminate-bar { animation: none; transform: none; width: 100%; opacity: 0.6; }
        }
      `}</style>
    </div>
  );
}
