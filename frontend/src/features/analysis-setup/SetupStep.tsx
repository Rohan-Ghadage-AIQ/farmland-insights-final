import * as Collapsible from '@radix-ui/react-collapsible';
import type { ReactNode } from 'react';
import {
  AlertIcon,
  Badge,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  cn,
  type BadgeTone,
} from '@/components/ui';

/**
 * Where a step stands:
 *  - `todo`: nothing chosen yet;
 *  - `done`: the person chose something valid;
 *  - `default`: a sensible starting value nobody has changed (never shown as "done");
 *  - `attention`: something is wrong and the run is blocked.
 */
export type SetupStepState = 'todo' | 'done' | 'default' | 'attention';

const STATE_WORDS: Record<SetupStepState, string> = {
  todo: 'To do',
  done: 'Done',
  default: 'Default',
  attention: 'Needs attention',
};

const STATE_TONE: Record<SetupStepState, BadgeTone> = {
  todo: 'neutral',
  done: 'success',
  default: 'neutral',
  attention: 'danger',
};

const MARKER: Record<SetupStepState, string> = {
  todo: 'border border-border-strong text-fg-muted',
  done: 'bg-accent text-accent-fg',
  default: 'border border-border-strong bg-surface-muted text-fg-muted',
  attention: 'border border-danger bg-danger-bg text-danger',
};

export interface SetupStepProps {
  /** Shown in the marker while the step is to do. Omit for an unnumbered (optional) step. */
  readonly number?: number;
  readonly title: string;
  readonly state: SetupStepState;
  /** One line shown while the step is collapsed: the chosen value, or what to do. */
  readonly summary?: ReactNode;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Blocks opening and closing, for example while an analysis is running. */
  readonly locked?: boolean;
  readonly children: ReactNode;
}

function Marker({ state, number }: { readonly state: SetupStepState; readonly number?: number }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex size-6 shrink-0 items-center justify-center rounded-full text-sm font-medium',
        MARKER[state],
      )}
    >
      {state === 'done' ? (
        <CheckIcon size={14} />
      ) : state === 'attention' ? (
        <AlertIcon size={14} />
      ) : state === 'default' || number === undefined ? (
        <span className="size-1.5 rounded-full bg-current" />
      ) : (
        number
      )}
    </span>
  );
}

/**
 * One step of the setup list. The header always says, in words, where the step stands and what
 * was chosen, so the list can be read without opening anything; colour is only a second signal.
 */
export function SetupStep({
  number,
  title,
  state,
  summary,
  open,
  onOpenChange,
  locked = false,
  children,
}: SetupStepProps) {
  const showSummary = !open && summary !== undefined && summary !== null && summary !== '';
  return (
    <li className="rounded-panel border border-border bg-surface">
      <Collapsible.Root
        open={open}
        onOpenChange={(next) => {
          if (!locked) onOpenChange(next);
        }}
      >
        <Collapsible.Trigger
          aria-disabled={locked ? true : undefined}
          className={cn(
            'flex min-h-12 w-full items-center gap-3 rounded-panel p-3 text-left',
            locked ? 'cursor-not-allowed opacity-60' : 'hover:bg-surface-muted',
          )}
        >
          <Marker state={state} {...(number === undefined ? {} : { number })} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-base font-medium text-fg">
              {number === undefined ? null : (
                <span className="sr-only">{`Step ${String(number)}: `}</span>
              )}
              {title}
            </span>
            {showSummary ? (
              <span
                className={cn(
                  'text-sm [overflow-wrap:anywhere]',
                  state === 'attention' ? 'text-danger' : 'text-fg-muted',
                )}
              >
                {summary}
              </span>
            ) : null}
          </span>
          <Badge tone={STATE_TONE[state]} className="shrink-0">
            {STATE_WORDS[state]}
          </Badge>
          {open ? (
            <ChevronDownIcon className="shrink-0 text-fg-muted" />
          ) : (
            <ChevronRightIcon className="shrink-0 text-fg-muted" />
          )}
        </Collapsible.Trigger>
        <Collapsible.Content className="px-3 pb-3">{children}</Collapsible.Content>
      </Collapsible.Root>
    </li>
  );
}
