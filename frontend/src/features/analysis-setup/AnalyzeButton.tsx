import { useId } from 'react';
import { Button, CheckIcon, InfoIcon } from '@/components/ui';

export interface AnalyzeButtonProps {
  readonly canSubmit: boolean;
  /** What is still needed, in plain words and in order. Ignored once `canSubmit` is true. */
  readonly missingReasons: readonly string[];
  readonly isRunning: boolean;
  readonly onSubmit: () => void;
}

/**
 * Spec 3.3: "There is exactly one primary button: Analyze." It stays focusable when it cannot run
 * yet, and the line under it says what is still needed (an `aria-live` region, so the list is read
 * out as it shrinks). No hover-only tooltip: the answer is always on screen.
 */
export function AnalyzeButton({
  canSubmit,
  missingReasons,
  isRunning,
  onSubmit,
}: AnalyzeButtonProps) {
  const hintId = useId();
  const disabled = !canSubmit || isRunning;
  const waiting = !canSubmit && !isRunning && missingReasons.length > 0;

  return (
    <div className="flex flex-col gap-2">
      <Button
        variant="primary"
        disabled={disabled}
        aria-describedby={hintId}
        onClick={onSubmit}
        className="w-full"
      >
        Analyze
      </Button>
      <div id={hintId} aria-live="polite" className="text-sm text-fg-muted">
        {waiting ? (
          <>
            <p className="flex items-center gap-1.5 font-medium text-fg">
              <InfoIcon size={14} className="shrink-0" />
              Still needed before you can analyze:
            </p>
            <ul className="m-0 mt-1 list-disc pl-9">
              {missingReasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          </>
        ) : null}
        {canSubmit && !isRunning ? (
          <p className="flex items-center gap-1.5">
            <CheckIcon size={14} className="shrink-0 text-success" />
            Everything is set. Press Analyze when you are ready.
          </p>
        ) : null}
        {isRunning ? <p>Analysis is running. You can cancel it on the map.</p> : null}
      </div>
    </div>
  );
}
