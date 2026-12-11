import { useEffect, useRef, type ReactNode } from 'react';
import { useController, type Control } from 'react-hook-form';
import { userMessage } from '@/api';
import { AlertIcon, Badge, CheckIcon, cn, ErrorBanner, Skeleton } from '@/components/ui';
import type { SatellitePass } from '@/api';
import type { AnalysisSetupFormValues } from './schema';
import {
  CLEAR_SKY_MAX_CLOUD,
  defaultPass,
  formatPassDate,
  skyCondition,
  type SkyCondition,
} from './satellite-dates';
import type { SatelliteDatesState } from './use-satellite-dates';

export interface SatelliteDateFieldProps {
  readonly control: Control<AnalysisSetupFormValues>;
  readonly dates: SatelliteDatesState;
  readonly disabled?: boolean;
}

interface SkyDisplay {
  readonly tone: 'success' | 'warning' | 'neutral' | 'accent';
  /** The badge words. The icon and colour only back them up. */
  readonly text: string;
  readonly icon: ReactNode;
  /** One plain line on what this day is good for. */
  readonly meaning: string;
}

const SKY: Readonly<Record<SkyCondition, SkyDisplay>> = {
  clear: {
    tone: 'success',
    text: 'Clear sky',
    icon: <CheckIcon size={12} />,
    meaning: 'A clear photo of your field. Good for every map.',
  },
  cloudy: {
    tone: 'warning',
    text: 'Cloudy',
    icon: <AlertIcon size={12} />,
    meaning: 'Cloud covers part of your field. Plant-colour maps may be unreliable.',
  },
  unknown: {
    tone: 'neutral',
    text: 'Cloud unknown',
    icon: null,
    meaning: 'A photo of your field, but we could not measure the cloud.',
  },
  'radar-only': {
    tone: 'accent',
    text: 'Radar only',
    icon: null,
    meaning: 'No photo this day. Radar sees through cloud but not plant colour.',
  },
};

function PassRow({
  pass,
  checked,
  suggested,
  name,
  onSelect,
  onBlur,
}: {
  readonly pass: SatellitePass;
  readonly checked: boolean;
  readonly suggested: boolean;
  readonly name: string;
  readonly onSelect: () => void;
  readonly onBlur: () => void;
}) {
  const sky = SKY[skyCondition(pass)];
  return (
    <label
      className={cn(
        'grid min-h-11 shrink-0 cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-1 border-b border-border px-3 py-2 text-sm last:border-b-0',
        'has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-ring',
        checked ? 'bg-accent-subtle' : 'hover:bg-surface-muted',
      )}
    >
      <input
        type="radio"
        name={name}
        value={pass.date}
        checked={checked}
        onChange={onSelect}
        onBlur={onBlur}
        className="row-span-3 mt-0.5 size-4 accent-accent"
      />
      <span className="font-medium tabular-nums text-fg">{formatPassDate(pass.date)}</span>
      <span className="col-start-2 flex flex-wrap items-center gap-1.5">
        <Badge tone={sky.tone}>
          {sky.icon}
          {sky.text}
        </Badge>
        {pass.optical && pass.cloud_cover !== null ? (
          <span className="text-xs tabular-nums text-fg-muted">
            {Math.round(pass.cloud_cover)}% cloud
          </span>
        ) : null}
        {pass.optical && pass.radar ? <Badge tone="accent">+ Radar</Badge> : null}
        {suggested ? <Badge tone="neutral">Suggested</Badge> : null}
      </span>
      <span className="col-start-2 text-xs text-fg-muted">{sky.meaning}</span>
    </label>
  );
}

/**
 * The satellite pass the report is built from. Lists every day in the period on which Sentinel-2
 * (optical) or Sentinel-1 (radar) photographed the farm, with how cloudy the optical image was.
 */
export function SatelliteDateField({ control, dates, disabled = false }: SatelliteDateFieldProps) {
  const { field } = useController({ control, name: 'imageDate' });
  const passes = dates.status === 'ready' ? dates.passes : [];
  const suggested = defaultPass(passes)?.date;
  const chosen = passes.find((pass) => pass.date === field.value);
  const chosenSky = chosen === undefined ? null : skyCondition(chosen);

  // Show the preselected day when a new list arrives, even if it is below the fold of the list.
  // Scrolls the list itself (not the page) and only once per list, so a click never makes it jump.
  const listRef = useRef<HTMLDivElement>(null);
  const scrolledFor = useRef<readonly SatellitePass[] | null>(null);
  const chosenDate = chosen?.date;
  useEffect(() => {
    if (
      dates.status !== 'ready' ||
      chosenDate === undefined ||
      scrolledFor.current === dates.passes
    ) {
      return;
    }
    scrolledFor.current = dates.passes;
    const box = listRef.current;
    const row = box?.querySelector('input:checked')?.closest('label');
    if (box && row) box.scrollTop = Math.max(0, row.offsetTop - box.offsetTop - 8);
  }, [dates, chosenDate]);

  return (
    <fieldset className="flex flex-col gap-2" disabled={disabled}>
      <legend className="mb-1 text-sm font-semibold text-fg">Satellite image date</legend>

      {dates.status === 'idle' ? (
        <p className="text-sm text-fg-muted">
          Add your field and choose a period to see the days a satellite passed over it.
        </p>
      ) : null}

      {dates.status === 'loading' ? (
        <div role="status" aria-live="polite" className="flex flex-col gap-2">
          <span className="sr-only">Looking up satellite passes…</span>
          <Skeleton lines={3} />
        </div>
      ) : null}

      {dates.status === 'error' ? (
        <ErrorBanner
          title="Could not load satellite dates"
          message={`${userMessage(dates.error)} The report is built from one satellite image, so choose a date before running the analysis.`}
          onRetry={dates.retry}
        />
      ) : null}

      {dates.status === 'ready' && dates.passes.length === 0 ? (
        <p role="status" className="text-sm text-danger">
          No satellite passed over this field in the period, so there is no image to build the
          report from. Choose a longer or earlier period.
        </p>
      ) : null}

      {dates.status === 'ready' && dates.passes.length > 0 ? (
        <>
          <p className="text-sm text-fg-muted">
            Your results are built from the one day you pick here. A clear-sky day gives the most
            reliable plant-health maps.
          </p>
          <div
            ref={listRef}
            role="radiogroup"
            aria-label="Satellite image date"
            className="flex max-h-72 flex-col overflow-y-auto rounded-control border border-border"
          >
            {dates.passes.map((pass) => (
              <PassRow
                key={pass.date}
                pass={pass}
                checked={field.value === pass.date}
                suggested={pass.date === suggested}
                name={field.name}
                onSelect={() => {
                  field.onChange(pass.date);
                }}
                onBlur={field.onBlur}
              />
            ))}
          </div>
          <div aria-live="polite">
            {chosenSky === 'cloudy' || chosenSky === 'radar-only' ? (
              <p className="flex items-start gap-1.5 text-sm text-warning">
                <AlertIcon className="mt-0.5 shrink-0" size={14} />
                {chosenSky === 'cloudy'
                  ? 'This day is cloudy, so plant-colour maps (such as NDVI) may be unreliable. Pick a clear-sky day if you can.'
                  : 'This day has radar only, so the plant-colour maps (such as NDVI) will be empty. Pick a day with a photo for those.'}
              </p>
            ) : null}
          </div>
          <details className="text-sm text-fg-muted">
            <summary className="cursor-pointer py-1 text-fg">
              Optical or radar? What is the difference
            </summary>
            <div className="mt-1 flex flex-col gap-1">
              <p>
                <strong className="font-medium text-fg">Optical</strong> is a photo taken from
                space, like a camera. It shows plant colour and health, but cloud blocks the view.
                Over {CLEAR_SKY_MAX_CLOUD}% cloud on the field, its maps are unreliable.
              </p>
              <p>
                <strong className="font-medium text-fg">Radar</strong> sees through cloud and works
                day or night. It shows crop structure and soil moisture, not plant colour.
              </p>
              <p>
                If a satellite did not pass on the day you pick, the nearest pass is used and the
                report says which.
              </p>
            </div>
          </details>
        </>
      ) : null}
    </fieldset>
  );
}
