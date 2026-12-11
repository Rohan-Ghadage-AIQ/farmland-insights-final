import type { ForecastAdvice, ForecastResponse } from '@/api';
import {
  AlertIcon,
  Badge,
  CalendarIcon,
  EmptyState,
  ErrorBanner,
  InfoIcon,
  Skeleton,
  type BadgeTone,
} from '@/components/ui';
import { DisclosureSection } from '@/features/results';
import { DayStrip } from './DayStrip';
import type { UseForecastResult } from './use-forecast';
import { WeatherChart, type ChartSeries } from './WeatherChart';
import { formatDay, formatHour, formatOptional, formatPercent } from './weather-format';
import { DropletIcon, ThermometerIcon, WindIcon } from './weather-icons';

export interface ForecastPanelProps {
  /** From `useForecast(farm)`. */
  readonly forecast: UseForecastResult;
}

const SEVERITY: Record<
  ForecastAdvice['severity'],
  { readonly label: string; readonly tone: BadgeTone; readonly border: string }
> = {
  warning: { label: 'Warning', tone: 'warning', border: 'border-l-warning' },
  advice: { label: 'Advice', tone: 'accent', border: 'border-l-accent' },
  info: { label: 'Note', tone: 'neutral', border: 'border-l-border-strong' },
};

/** A picture for the kind of advice: water, heat or cold, wind and spraying; else by severity. */
function AdviceIcon({ item }: { readonly item: ForecastAdvice }) {
  const rule = item.rule.toLowerCase();
  if (/irrig|rain|water|flood/.test(rule)) return <DropletIcon size={18} />;
  if (/heat|cold|frost|temp/.test(rule)) return <ThermometerIcon size={18} />;
  if (/spray|wind/.test(rule)) return <WindIcon size={18} />;
  return item.severity === 'warning' ? <AlertIcon size={18} /> : <InfoIcon size={18} />;
}

const HEADER = 'border-border border-b p-1.5 text-left text-xs font-medium whitespace-nowrap';
const CELL = 'border-border border-b p-1.5 text-sm tabular-nums whitespace-nowrap';

function AdviceList({ advice }: { readonly advice: ForecastResponse['advice'] }) {
  if (advice.length === 0) {
    return (
      <p className="text-fg-muted text-sm">Nothing special is advised for the next seven days.</p>
    );
  }
  return (
    <ul aria-label="Forecast advice" className="flex flex-col gap-2">
      {advice.map((item) => {
        const look = SEVERITY[item.severity];
        return (
          <li
            key={`${item.rule}|${item.message}`}
            data-severity={item.severity}
            className={`rounded-panel border-border flex gap-3 border border-l-4 p-3 ${look.border}`}
          >
            <span className="text-fg-muted mt-0.5 shrink-0">
              <AdviceIcon item={item} />
            </span>
            <div className="flex min-w-0 flex-col gap-1">
              <div className="flex items-center gap-2">
                <Badge tone={look.tone}>
                  {item.severity === 'warning' ? <AlertIcon size={12} /> : null}
                  {look.label}
                </Badge>
              </div>
              <p className="text-base">{item.message}</p>
              {item.dates.length === 0 ? null : (
                <p className="text-fg-muted flex flex-wrap items-center gap-x-1 text-sm">
                  <CalendarIcon size={14} />
                  <span className="sr-only">Dates:</span>
                  {item.dates.map((date, index) => (
                    <span key={date}>
                      {formatDay(date)}
                      {index < item.dates.length - 1 ? ',' : ''}
                    </span>
                  ))}
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function SprayWindows({ windows }: { readonly windows: ForecastResponse['spray_windows'] }) {
  return (
    <section aria-labelledby="spray-windows-heading" className="flex flex-col gap-1.5">
      <h4 id="spray-windows-heading" className="text-base font-semibold">
        Good hours to spray
      </h4>
      {windows.length === 0 ? (
        <p className="text-fg-muted text-sm">No good spraying hours in the next seven days.</p>
      ) : (
        <ul aria-label="Spray windows" className="flex flex-col gap-1 text-sm">
          {windows.map((window) => (
            <li key={`${window.date}-${String(window.start_hour)}`} className="tabular-nums">
              {`${formatDay(window.date)}, ${formatHour(window.start_hour)} to ${formatHour(window.end_hour)}`}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function DailyTable({ days }: { readonly days: ForecastResponse['forecast'] }) {
  return (
    <div className="overflow-x-auto">
      <table aria-label="7-day forecast" className="w-full border-collapse">
        <thead>
          <tr>
            <th scope="col" className={HEADER}>
              Date
            </th>
            <th scope="col" className={HEADER}>
              Weather
            </th>
            <th scope="col" className={HEADER}>
              Min °C
            </th>
            <th scope="col" className={HEADER}>
              Max °C
            </th>
            <th scope="col" className={HEADER}>
              Rain mm
            </th>
            <th scope="col" className={HEADER}>
              Rain chance
            </th>
            <th scope="col" className={HEADER}>
              Wind km/h
            </th>
            <th scope="col" className={HEADER}>
              ET mm
            </th>
          </tr>
        </thead>
        <tbody>
          {days.map((day) => (
            <tr key={day.date}>
              <th scope="row" className={`${CELL} text-left font-medium`}>
                {formatDay(day.date)}
              </th>
              <td className={`${CELL} whitespace-normal`}>
                {day.summary === '' ? '–' : day.summary}
              </td>
              <td className={CELL}>{formatOptional(day.temp_min_c)}</td>
              <td className={CELL}>{formatOptional(day.temp_max_c)}</td>
              <td className={CELL}>{formatOptional(day.rain_mm)}</td>
              <td className={CELL}>{formatPercent(day.rain_probability_max)}</td>
              <td className={CELL}>{formatOptional(day.wind_max_kmh, 0)}</td>
              <td className={CELL}>{formatOptional(day.et0_mm)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const RAIN: ChartSeries[] = [
  {
    label: 'Rain',
    pick: (day) => day.rain_mm,
    strokeClass: 'stroke-accent',
    fillClass: 'fill-accent',
  },
];
const TEMPERATURE: ChartSeries[] = [
  {
    label: 'Highest',
    pick: (day) => day.temp_max_c,
    strokeClass: 'stroke-danger',
    fillClass: 'fill-danger',
  },
  {
    label: 'Lowest',
    pick: (day) => day.temp_min_c,
    strokeClass: 'stroke-accent',
    fillClass: 'fill-accent',
    dashed: true,
  },
];
const HUMIDITY: ChartSeries[] = [
  {
    label: 'Humidity',
    pick: (day) => day.humidity_mean_pct,
    strokeClass: 'stroke-accent',
    fillClass: 'fill-accent',
  },
];
const WIND: ChartSeries[] = [
  {
    label: 'Wind',
    pick: (day) => day.wind_max_kmh,
    strokeClass: 'stroke-accent',
    fillClass: 'fill-accent',
  },
];
const ET: ChartSeries[] = [
  {
    label: 'Water demand',
    pick: (day) => day.et0_mm,
    strokeClass: 'stroke-accent',
    fillClass: 'fill-accent',
  },
];
const SOIL: ChartSeries[] = [
  {
    label: 'Soil moisture',
    pick: (day) => day.soil_moisture_m3m3,
    strokeClass: 'stroke-accent',
    fillClass: 'fill-accent',
  },
];

function PastCharts({ days }: { readonly days: ForecastResponse['past'] }) {
  if (days.length === 0) {
    return <p className="text-fg-muted text-sm">No weather for the past days is available.</p>;
  }
  return (
    <div className="grid grid-cols-1 gap-4">
      <WeatherChart title="Rain" unit="mm" kind="bars" days={days} series={RAIN} />
      <WeatherChart title="Temperature" unit="°C" kind="lines" days={days} series={TEMPERATURE} />
      <WeatherChart
        title="Humidity"
        unit="%"
        kind="lines"
        days={days}
        series={HUMIDITY}
        decimals={0}
      />
      <WeatherChart title="Wind speed" unit="km/h" kind="lines" days={days} series={WIND} />
      <WeatherChart title="Water demand (ET)" unit="mm" kind="bars" days={days} series={ET} />
      <WeatherChart
        title="Soil moisture"
        unit="m³/m³"
        kind="lines"
        days={days}
        series={SOIL}
        decimals={2}
      />
    </div>
  );
}

function NextCharts({ days }: { readonly days: ForecastResponse['forecast'] }) {
  return (
    <div className="grid grid-cols-1 gap-4">
      <WeatherChart title="Rain" unit="mm" kind="bars" days={days} series={RAIN} />
      <WeatherChart title="Temperature" unit="°C" kind="lines" days={days} series={TEMPERATURE} />
      <WeatherChart title="Wind speed" unit="km/h" kind="lines" days={days} series={WIND} />
    </div>
  );
}

function ForecastLoading() {
  return (
    <div role="status" aria-live="polite" className="flex flex-col gap-3">
      <span className="sr-only">Loading the forecast…</span>
      <Skeleton height={16} width="40%" />
      <div aria-hidden="true" className="flex gap-2 overflow-hidden">
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} width={84} height={150} className="shrink-0" />
        ))}
      </div>
      <Skeleton lines={3} />
    </div>
  );
}

/**
 * The weather outlook for the field, led by the next seven days as a row of day cards, then advice
 * on irrigation and spraying, good spraying hours and a quieter row for the past five days. Charts
 * and a full table sit in folded sections for anyone who wants the numbers. It has its own request
 * (see `useForecast`), so it fills in on its own while the satellite analysis runs.
 */
export function ForecastPanel({ forecast }: ForecastPanelProps) {
  const { status, data, message, retry } = forecast;

  return (
    <section aria-labelledby="forecast-heading" className="flex flex-col gap-4">
      <h3 id="forecast-heading" className="text-md font-semibold">
        Weather forecast
      </h3>

      {status === 'idle' ? (
        <EmptyState
          headingLevel={4}
          title="No field yet"
          description="Draw or load a field to see the weather forecast for it."
        />
      ) : null}

      {status === 'loading' ? <ForecastLoading /> : null}

      {status === 'error' ? (
        <ErrorBanner
          tone="warning"
          title="Forecast not available"
          message={message ?? 'The forecast could not be loaded. Please try again.'}
          onRetry={retry}
        />
      ) : null}

      {data === null ? null : (
        <>
          <section aria-labelledby="next-heading" className="flex flex-col gap-2">
            <h4 id="next-heading" className="text-base font-semibold">
              Next 7 days
            </h4>
            <DayStrip label="Next 7 days" days={data.forecast} />
            <p className="text-fg-muted text-xs">
              Each card shows the highest and lowest temperature, the rain and the strongest wind.
              Scroll sideways for more days.
            </p>
            <DisclosureSection title="Charts for the next 7 days" headingLevel={5}>
              <NextCharts days={data.forecast} />
            </DisclosureSection>
            <DisclosureSection title="Table of the next 7 days" headingLevel={5}>
              <DailyTable days={data.forecast} />
            </DisclosureSection>
          </section>

          <section aria-labelledby="advice-heading" className="flex flex-col gap-2">
            <h4 id="advice-heading" className="text-base font-semibold">
              Advice
            </h4>
            <AdviceList advice={data.advice} />
          </section>

          <SprayWindows windows={data.spray_windows} />

          <section aria-labelledby="past-heading" className="flex flex-col gap-2">
            <h4 id="past-heading" className="text-base font-semibold">
              The past five days
            </h4>
            {data.past.length === 0 ? (
              <PastCharts days={data.past} />
            ) : (
              <>
                <DayStrip label="Past 5 days" days={data.past} quiet />
                <DisclosureSection title="Charts for the past 5 days" headingLevel={5}>
                  <PastCharts days={data.past} />
                </DisclosureSection>
              </>
            )}
          </section>

          <p className="text-fg-muted text-xs">
            Forecast for the farm centre. Weather data from Open-Meteo.
          </p>
        </>
      )}
    </section>
  );
}
