import type { WeatherDay } from '@/api';
import { formatDay } from './weather-format';

export interface ChartSeries {
  readonly label: string;
  readonly pick: (day: WeatherDay) => number | null;
  /** Tailwind stroke class (a design token), e.g. `stroke-accent`. */
  readonly strokeClass: string;
  /** Tailwind fill class for the dots and bars, e.g. `fill-accent`. */
  readonly fillClass: string;
  /** A dashed line, so two lines differ by more than colour. */
  readonly dashed?: boolean;
}

export interface WeatherChartProps {
  readonly title: string;
  /** Shown beside the title and spoken in the summary, e.g. `mm` or `°C`. */
  readonly unit: string;
  readonly days: readonly WeatherDay[];
  readonly series: readonly ChartSeries[];
  /** `bars` for amounts per day (rain), `lines` for values that vary smoothly. */
  readonly kind: 'bars' | 'lines';
  /** Decimal places for the values in the summary. */
  readonly decimals?: number;
}

const WIDTH = 240;
const HEIGHT = 84;
const PAD = { left: 4, right: 4, top: 8, bottom: 16 } as const;

const dayNumber = (iso: string): string => String(Number(iso.slice(8, 10)));

const fixed = (value: number, decimals: number): string => value.toFixed(decimals);

/**
 * A compact chart of one weather value over a few days, as inline SVG so it needs no library and
 * follows the design tokens in both themes. The picture is for a quick look: the same numbers are
 * in the accessible name, so nothing depends on seeing the chart.
 */
export function WeatherChart({ title, unit, days, series, kind, decimals = 1 }: WeatherChartProps) {
  const values = series.flatMap((s) =>
    days.map(s.pick).filter((v): v is number => v !== null && Number.isFinite(v)),
  );
  const unitText = unit === '' ? '' : ` ${unit}`;
  const summary = `${title}${unit === '' ? '' : `, ${unit}`}: ${series
    .map(
      (s) =>
        `${s.label} ${days
          .map((day) => {
            const value = s.pick(day);
            return `${formatDay(day.date)} ${value === null ? 'no data' : fixed(value, decimals)}`;
          })
          .join(', ')}`,
    )
    .join('; ')}`;

  if (values.length === 0) {
    return (
      <figure className="flex flex-col gap-1">
        <figcaption className="text-sm font-medium">{title}</figcaption>
        <p className="text-fg-muted text-xs">No data for these days.</p>
      </figure>
    );
  }

  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  // Bars start at zero so their height means the amount; lines fit the data.
  const low = kind === 'bars' ? Math.min(0, rawMin) : rawMin;
  const high = rawMax === low ? low + 1 : rawMax;
  const plotWidth = WIDTH - PAD.left - PAD.right;
  const plotHeight = HEIGHT - PAD.top - PAD.bottom;
  const step = plotWidth / Math.max(days.length, 1);
  const x = (index: number): number => PAD.left + step * (index + 0.5);
  const y = (value: number): number =>
    PAD.top + plotHeight - ((value - low) / (high - low)) * plotHeight;
  const baseline = PAD.top + plotHeight;

  return (
    <figure className="flex flex-col gap-1">
      <figcaption className="flex items-baseline justify-between gap-2 text-sm">
        <span className="font-medium">{title}</span>
        <span className="text-fg-muted text-xs tabular-nums">
          {`${fixed(rawMin, decimals)} to ${fixed(rawMax, decimals)}${unitText}`}
        </span>
      </figcaption>
      <svg
        role="img"
        aria-label={summary}
        viewBox={`0 0 ${String(WIDTH)} ${String(HEIGHT)}`}
        className="text-fg-muted h-auto w-full"
      >
        <line
          x1={PAD.left}
          x2={WIDTH - PAD.right}
          y1={baseline}
          y2={baseline}
          className="stroke-border"
          strokeWidth={1}
        />
        {kind === 'bars'
          ? series.map((s) =>
              days.map((day, index) => {
                const value = s.pick(day);
                if (value === null) return null;
                const top = y(Math.max(value, 0));
                return (
                  <rect
                    key={`${s.label}-${day.date}`}
                    data-testid="chart-bar"
                    x={x(index) - step * 0.3}
                    y={top}
                    width={step * 0.6}
                    height={Math.max(baseline - top, value > 0 ? 1 : 0)}
                    className={s.fillClass}
                  />
                );
              }),
            )
          : series.map((s) => {
              // A missing day breaks the line rather than drawing across the gap.
              const segments: string[] = [];
              let open = false;
              days.forEach((day, index) => {
                const value = s.pick(day);
                if (value === null) {
                  open = false;
                  return;
                }
                segments.push(`${open ? 'L' : 'M'}${x(index).toFixed(1)} ${y(value).toFixed(1)}`);
                open = true;
              });
              return (
                <g key={s.label}>
                  <path
                    data-testid="chart-line"
                    d={segments.join(' ')}
                    fill="none"
                    strokeWidth={2}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    strokeDasharray={s.dashed === true ? '4 3' : undefined}
                    className={s.strokeClass}
                  />
                  {days.map((day, index) => {
                    const value = s.pick(day);
                    return value === null ? null : (
                      <circle
                        key={day.date}
                        cx={x(index)}
                        cy={y(value)}
                        r={2.5}
                        className={s.fillClass}
                      />
                    );
                  })}
                </g>
              );
            })}
        {days.map((day, index) => (
          <text
            key={day.date}
            x={x(index)}
            y={HEIGHT - 3}
            textAnchor="middle"
            fontSize={9}
            className="fill-current"
          >
            {dayNumber(day.date)}
          </text>
        ))}
      </svg>
      {series.length > 1 ? (
        <ul aria-label={`${title} key`} className="text-fg-muted flex gap-3 text-xs">
          {series.map((s) => (
            <li key={s.label} className="flex items-center gap-1">
              <svg aria-hidden="true" width={16} height={6}>
                <line
                  x1={0}
                  x2={16}
                  y1={3}
                  y2={3}
                  strokeWidth={2}
                  strokeDasharray={s.dashed === true ? '4 3' : undefined}
                  className={s.strokeClass}
                />
              </svg>
              {s.label}
            </li>
          ))}
        </ul>
      ) : null}
    </figure>
  );
}
