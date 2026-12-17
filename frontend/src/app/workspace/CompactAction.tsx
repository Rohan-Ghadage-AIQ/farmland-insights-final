import { Button } from '@/components/ui';
import { useShell } from '../layout';
import { useWorkspace } from './WorkspaceContext';

/**
 * The persistent primary action on phones and tablets, shown above the Field / Map / Results bar.
 * It always offers the one next step: Analyze (with the first thing still missing written out, as
 * a tooltip cannot be hovered on a touch screen), Cancel while running, or "View results".
 */
export function CompactAction() {
  const { flow } = useWorkspace();
  const { activePanel, showPanel } = useShell();
  const { state, canSubmit, missingReasons } = flow;

  if (state.status === 'running') {
    return (
      <div className="flex items-center gap-3">
        <p role="status" className="min-w-0 flex-1 text-sm text-fg-muted">
          Analyzing your field. This can take a minute.
        </p>
        <Button variant="secondary" onClick={flow.cancel}>
          Cancel
        </Button>
      </div>
    );
  }

  const hasFreshResult = state.status === 'success' && !state.isStale;
  if (hasFreshResult) {
    return (
      <Button
        className="w-full"
        onClick={() => {
          showPanel(activePanel === 'results' ? 'map' : 'results');
        }}
      >
        {activePanel === 'results' ? 'Show on the map' : 'View results'}
      </Button>
    );
  }

  if (!canSubmit && activePanel !== 'field') {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-sm text-fg-muted">
          <span className="font-medium text-fg">Next: </span>
          {missingReasons[0]}
        </p>
        <Button
          className="w-full"
          onClick={() => {
            showPanel('field');
          }}
        >
          Set up your field
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {canSubmit ? null : (
        <p className="text-sm text-fg-muted">
          <span className="font-medium text-fg">Next: </span>
          {missingReasons[0]}
        </p>
      )}
      <Button
        className="w-full"
        disabled={!canSubmit}
        {...(canSubmit ? {} : { disabledReason: missingReasons.join(', ') })}
        onClick={() => {
          showPanel('map');
          void flow.submit();
        }}
      >
        {state.status === 'success' ? 'Analyze again' : 'Analyze'}
      </Button>
    </div>
  );
}
