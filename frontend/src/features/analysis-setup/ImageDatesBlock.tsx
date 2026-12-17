import { userMessage, type SatellitePass } from '@/api';
import { Badge, cn, ErrorBanner, Skeleton } from '@/components/ui';
import {
  formatShortDay,
  imageDateItems,
  isUsableImage,
  joinDates,
  type ImageDateItem,
} from './satellite-dates';
import type { SatelliteDatesState } from './use-satellite-dates';

export interface ImageDatesBlockProps {
  readonly dates: SatelliteDatesState;
  readonly startDate: string;
  readonly endDate: string;
  /** `''` when no sowing date was given. */
  readonly sowingDate: string;
}

function DateChip({
  item,
  withYear,
}: {
  readonly item: ImageDateItem;
  readonly withYear: boolean;
}) {
  const sowing = item.kind === 'sowing' || item.alsoSowing;
  return (
    <li
      className={cn(
        'flex flex-col rounded-control border px-2.5 py-1.5 text-sm',
        sowing ? 'border-accent bg-accent-subtle' : 'border-border bg-surface',
        item.beforeSowing ? 'opacity-60' : '',
      )}
    >
      <span className="font-medium tabular-nums text-fg">
        {formatShortDay(item.date, withYear)}
      </span>
      <span className="flex flex-wrap items-center gap-1 text-xs text-fg-muted">
        {sowing ? <Badge tone="accent">Sowing day</Badge> : null}
        {item.quality !== null ? <span>{item.quality}</span> : null}
        {item.beforeSowing ? <span>before sowing</span> : null}
      </span>
    </li>
  );
}

function Ready({
  passes,
  startDate,
  endDate,
  sowingDate,
}: {
  readonly passes: readonly SatellitePass[];
  readonly startDate: string;
  readonly endDate: string;
  readonly sowingDate: string;
}) {
  const items = imageDateItems(passes, { start: startDate, end: endDate }, sowingDate);
  const images = items.filter((item) => item.kind === 'image');
  const withYear = new Set(items.map((item) => item.date.slice(0, 4))).size > 1;
  const others = passes.length - passes.filter((pass) => isUsableImage(pass)).length;

  if (images.length === 0) {
    return (
      <>
        <p role="status" className="text-sm text-fg">
          No clear image in this period. Try a longer period.
        </p>
        {items.length > 0 ? (
          <ul aria-label="Dates in this period" className="flex flex-wrap gap-1.5">
            {items.map((item) => (
              <DateChip key={item.date} item={item} withYear={withYear} />
            ))}
          </ul>
        ) : null}
      </>
    );
  }
  return (
    <>
      <p role="status" className="text-sm text-fg">
        Clear images found on {joinDates(images.map((item) => item.date))}
      </p>
      <ul aria-label="Dates with a clear satellite image" className="flex flex-wrap gap-1.5">
        {items.map((item) => (
          <DateChip key={item.date} item={item} withYear={withYear} />
        ))}
      </ul>
      {others > 0 ? (
        <p className="text-xs text-fg-muted">
          {others === 1
            ? 'One other pass was left out because cloud covered too much of your field.'
            : `${String(others)} other passes were left out because cloud covered too much of your field.`}
        </p>
      ) : null}
    </>
  );
}

/**
 * "Satellite images in this period": the days with a usable picture over the field, shown in
 * plain words before anyone picks one. Past days only; the sowing day is marked when it falls in
 * the period, and images from before sowing are shown muted.
 */
export function ImageDatesBlock({ dates, startDate, endDate, sowingDate }: ImageDatesBlockProps) {
  return (
    <section aria-labelledby="image-dates-heading" className="flex flex-col gap-2">
      <h4 id="image-dates-heading" className="text-sm font-semibold text-fg">
        Satellite images in this period
      </h4>

      {dates.status === 'idle' ? (
        <p className="text-sm text-fg-muted">
          Add your field and choose a period to see which days have a clear satellite image.
        </p>
      ) : null}

      {dates.status === 'loading' ? (
        <div role="status" aria-live="polite" className="flex flex-col gap-2">
          <span className="sr-only">Looking for satellite images…</span>
          <Skeleton lines={2} />
        </div>
      ) : null}

      {dates.status === 'error' ? (
        <ErrorBanner
          title="Could not look up satellite images"
          message={userMessage(dates.error)}
          onRetry={dates.retry}
        />
      ) : null}

      {dates.status === 'ready' ? (
        <Ready
          passes={dates.passes}
          startDate={startDate}
          endDate={endDate}
          sowingDate={sowingDate}
        />
      ) : null}
    </section>
  );
}
