import * as Collapsible from '@radix-ui/react-collapsible';
import { useState, type ReactNode } from 'react';
import { useWatch } from 'react-hook-form';
import {
  Badge,
  Button,
  ChevronDownIcon,
  ChevronRightIcon,
  cn,
  Dialog,
  Stepper,
  type BadgeTone,
} from '@/components/ui';
import {
  cellWarningLevel,
  dayCount,
  DEFAULT_GRID_SIZE,
  DEFAULT_INDEX_MODE,
  findCrop,
  parseIsoDate,
} from '@/domain';
import { AnalysisErrorPanel } from './AnalysisErrorPanel';
import { AnalyzeButton } from './AnalyzeButton';
import { CropField } from './CropField';
import { DateRangeField } from './DateRangeField';
import { GridSizeField } from './GridSizeField';
import { ImageDatesBlock } from './ImageDatesBlock';
import { INDEX_METHOD_LABELS, IndexMethodField } from './IndexMethodField';
import { Notice } from './Notice';
import { cellNoticeText, longPeriodText, suggestGridSize } from './run-advice';
import { SatelliteDateField } from './SatelliteDateField';
import { SowingDateField } from './SowingDateField';
import type { AnalysisSetupFormValues } from './schema';
import { SetupStep, type SetupStepState } from './SetupStep';
import { StaleBadge } from './StaleBadge';
import { cropSummary, gridSummary, periodSummary } from './step-summaries';
import type { UseAnalysisFlowResult } from './use-analysis-flow';
import { hasChosenPass } from './use-satellite-dates';

export interface AnalysisSetupPanelProps {
  /** A single `useAnalysisFlow(...)` call, shared with `RunningOverlay` in the map slot. */
  readonly flow: UseAnalysisFlowResult;
}

type StepNumber = 2 | 3;

const ADVANCED_STATE_WORDS: Record<SetupStepState, { text: string; tone: BadgeTone }> = {
  todo: { text: 'To do', tone: 'neutral' },
  done: { text: 'Changed', tone: 'success' },
  default: { text: 'Defaults', tone: 'neutral' },
  attention: { text: 'Needs attention', tone: 'danger' },
};

const SECTION_WORDS: Record<SetupStepState, string> = {
  todo: 'To do',
  done: 'Changed',
  default: 'Default',
  attention: 'Needs attention',
};

function Section({
  title,
  state,
  children,
}: {
  readonly title: string;
  readonly state: SetupStepState;
  readonly children: ReactNode;
}) {
  const badge = ADVANCED_STATE_WORDS[state];
  return (
    <section aria-label={title} className="flex flex-col gap-3 border-t border-border pt-3">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-base font-medium text-fg">{title}</h4>
        <Badge tone={badge.tone}>{SECTION_WORDS[state]}</Badge>
      </div>
      {children}
    </section>
  );
}

/**
 * Spec 3.3 steps 2-4 (crop, period, grid) and the Analyze action. Step 1 (the field boundary) is
 * owned by the `field` feature; its result is read from `flow`'s `areaHectares`/missing reasons.
 *
 * Crop and period are the two steps everyone has to do. Grid size and Index method have sensible
 * defaults, so they sit under "Advanced settings", closed, and are labelled "Default" (never
 * "Done") until someone changes them.
 */
export function AnalysisSetupPanel({ flow }: AnalysisSetupPanelProps) {
  const { form, state } = flow;
  const { control, formState } = form;
  // Single-field watches, not `useWatch({ control })` (no `name`): see the same note in
  // `useAnalysisFlow`.
  const crop = useWatch({ control, name: 'crop' });
  const startDate = useWatch({ control, name: 'startDate' });
  const endDate = useWatch({ control, name: 'endDate' });
  const gridSize = useWatch({ control, name: 'gridSize' });
  const imageDate = useWatch({ control, name: 'imageDate' });
  const indexMode = useWatch({ control, name: 'indexMode' });
  const sowingDate = useWatch({ control, name: 'sowingDate' });
  const values: AnalysisSetupFormValues = {
    crop,
    startDate,
    endDate,
    gridSize,
    imageDate,
    indexMode,
    sowingDate,
  };
  const errors = formState.errors;
  const locked = state.status === 'running';

  const cropComplete = findCrop(values.crop) !== null;
  const dates = flow.satelliteDates;
  const noPasses = dates.status === 'ready' && dates.passes.length === 0;
  const periodComplete =
    values.startDate !== '' &&
    values.endDate !== '' &&
    !errors.startDate &&
    !errors.endDate &&
    !errors.sowingDate &&
    !errors.imageDate &&
    hasChosenPass(dates, values.imageDate);
  const periodProblem =
    errors.startDate?.message ??
    errors.endDate?.message ??
    errors.sowingDate?.message ??
    errors.imageDate?.message ??
    (noPasses ? 'No satellite passed over your field in this period.' : undefined) ??
    (dates.status === 'error' ? 'The satellite dates could not be loaded.' : undefined);
  const gridProblem = values.gridSize === null || Boolean(errors.gridSize);
  const gridIsDefault = values.gridSize === DEFAULT_GRID_SIZE;
  const indexIsDefault = values.indexMode === DEFAULT_INDEX_MODE;

  const cropState: SetupStepState = errors.crop ? 'attention' : cropComplete ? 'done' : 'todo';
  const periodState: SetupStepState = periodProblem
    ? 'attention'
    : periodComplete
      ? 'done'
      : 'todo';
  const gridState: SetupStepState = gridProblem ? 'attention' : gridIsDefault ? 'default' : 'done';
  const indexState: SetupStepState = indexIsDefault ? 'default' : 'done';
  const advancedState: SetupStepState =
    gridState === 'attention' ? 'attention' : gridIsDefault && indexIsDefault ? 'default' : 'done';

  // Open the step that still needs doing; a restored session with a crop starts on Period.
  const [openSteps, setOpenSteps] = useState<Record<StepNumber, boolean>>(() => {
    const hasCrop = findCrop(form.getValues('crop')) !== null;
    return { 2: !hasCrop, 3: hasCrop && form.getValues('startDate') === '' };
  });
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const advancedShown = advancedOpen || gridState === 'attention';

  const toggle = (step: StepNumber) => (open: boolean) => {
    setOpenSteps((previous) => ({ ...previous, [step]: open }));
  };

  const days = (() => {
    const start = parseIsoDate(values.startDate);
    const end = parseIsoDate(values.endDate);
    return start !== null && end !== null && start <= end ? dayCount(start, end) : null;
  })();
  // Heads-ups live next to the control that causes them. When that control is hidden (collapsed),
  // the same warning is shown here so it is never missed.
  const cellNotice = cellNoticeText(flow.cellCount, cellWarningLevel(flow.cellCount));
  const suggestion = suggestGridSize(flow.areaHectares, values.gridSize);
  const periodNotice = longPeriodText(days);

  const gridLine = gridSummary(values.gridSize, flow.cellCount);
  const advancedSummary = [gridLine, INDEX_METHOD_LABELS[values.indexMode]]
    .filter((part) => part !== undefined)
    .join(' · ');

  return (
    <div className="flex flex-col gap-4">
      <Stepper>
        <SetupStep
          number={2}
          title="Crop"
          state={cropState}
          summary={
            cropState === 'done'
              ? cropSummary(values.crop)
              : (errors.crop?.message ?? 'Pick the crop you grow here')
          }
          open={openSteps[2]}
          onOpenChange={toggle(2)}
          locked={locked}
        >
          <CropField
            control={form.control}
            disabled={locked}
            onChosen={() => {
              // One choice finishes this step: close it and move on to the period.
              setOpenSteps({ 2: false, 3: !periodComplete });
            }}
          />
        </SetupStep>

        <SetupStep
          number={3}
          title="Period"
          state={periodState}
          summary={
            periodState === 'done'
              ? periodSummary(values, flow.today)
              : (periodProblem ?? 'Pick the start and end dates to look at')
          }
          open={openSteps[3]}
          onOpenChange={toggle(3)}
          locked={locked}
        >
          <DateRangeField
            control={form.control}
            disabled={locked}
            today={flow.today}
            onRangeChange={() => {
              void form.trigger(['startDate', 'endDate', 'sowingDate']);
            }}
          />
          <div className="mt-4">
            <SowingDateField
              control={form.control}
              disabled={locked}
              today={flow.today}
              onChange={() => {
                void form.trigger('sowingDate');
              }}
            />
          </div>
          <div className="mt-4">
            <ImageDatesBlock
              dates={dates}
              startDate={values.startDate}
              endDate={values.endDate}
              sowingDate={errors.sowingDate ? '' : values.sowingDate}
            />
          </div>
          <div className="mt-4">
            <SatelliteDateField control={form.control} dates={dates} disabled={locked} />
          </div>
        </SetupStep>
      </Stepper>

      <Collapsible.Root open={advancedShown} onOpenChange={setAdvancedOpen}>
        <div className="rounded-panel border border-border bg-surface">
          <Collapsible.Trigger
            aria-disabled={locked ? true : undefined}
            onClick={(event) => {
              if (locked) event.preventDefault();
            }}
            className={cn(
              'flex min-h-12 w-full items-center gap-3 rounded-panel p-3 text-left',
              locked ? 'cursor-not-allowed opacity-60' : 'hover:bg-surface-muted',
            )}
          >
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-base font-medium text-fg">Advanced settings</span>
              {advancedShown ? null : (
                <span className="text-sm text-fg-muted [overflow-wrap:anywhere]">
                  {advancedSummary}
                </span>
              )}
              {advancedShown ? null : (
                <span className="text-sm text-fg-muted">
                  Optional. The defaults suit most fields.
                </span>
              )}
            </span>
            <Badge tone={ADVANCED_STATE_WORDS[advancedState].tone} className="shrink-0">
              {ADVANCED_STATE_WORDS[advancedState].text}
            </Badge>
            {advancedShown ? (
              <ChevronDownIcon className="shrink-0 text-fg-muted" />
            ) : (
              <ChevronRightIcon className="shrink-0 text-fg-muted" />
            )}
          </Collapsible.Trigger>
          <Collapsible.Content className="flex flex-col gap-4 px-3 pb-3">
            <Section title="Grid size" state={gridState}>
              <GridSizeField
                control={form.control}
                disabled={locked}
                areaHectares={flow.areaHectares}
              />
            </Section>
            <Section title="Index method" state={indexState}>
              <IndexMethodField control={form.control} disabled={locked} />
            </Section>
          </Collapsible.Content>
        </div>
      </Collapsible.Root>

      {!advancedShown && cellNotice !== null ? (
        <Notice
          action={
            suggestion === null ? undefined : (
              <Button
                variant="secondary"
                size="sm"
                disabled={locked}
                onClick={() => {
                  form.setValue('gridSize', suggestion, {
                    shouldValidate: true,
                    shouldDirty: true,
                  });
                }}
              >
                Use {suggestion} m instead
              </Button>
            )
          }
        >
          {cellNotice}
        </Notice>
      ) : null}
      {!openSteps[3] && periodNotice !== null ? <Notice>{periodNotice}</Notice> : null}

      {state.status === 'success' && state.isStale ? <StaleBadge /> : null}
      {state.status === 'error' ? (
        <AnalysisErrorPanel
          error={state.error}
          requestSummary={state.requestSummary}
          onRetry={flow.retry}
        />
      ) : null}

      <AnalyzeButton
        canSubmit={flow.canSubmit}
        missingReasons={flow.missingReasons}
        isRunning={locked}
        onSubmit={() => {
          void flow.submit();
        }}
      />

      <Dialog
        open={flow.confirmOpen}
        onOpenChange={(open) => {
          if (!open) flow.cancelConfirm();
        }}
        title="Run a large analysis?"
        description={`Your field would be cut into about ${flow.cellCount.toLocaleString()} cells. This is a lot and may take several minutes. A bigger grid size (in Advanced settings) makes it faster.`}
        footer={
          <>
            <Button variant="secondary" onClick={flow.cancelConfirm}>
              Cancel
            </Button>
            <Button variant="primary" onClick={flow.confirmRun}>
              Run anyway
            </Button>
          </>
        }
      />
    </div>
  );
}
