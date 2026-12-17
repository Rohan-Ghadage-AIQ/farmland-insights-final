import type { WeatherDay } from '@/api';
import { cn } from '@/components/ui';
import {
  formatDay,
  formatDayMonth,
  formatOptional,
  formatTemp,
  formatWeekday,
} from './weather-format';
import { DropletIcon, WEATHER_WORD, WeatherIcon, WindIcon, weatherKind } from './weather-icons';

export interface DayStripProps {
  /** Names the strip for assistive technology, e.g. "Next 7 days". */
  readonly label: string;
  readonly days: readonly WeatherDay[];
  /** A smaller, calmer look for days that are already over. */
  readonly quiet?: boolean;
}

function weatherWord(day: WeatherDay): string {
  return day.summary === '' ? WEATHER_WORD[weatherKind(day.weather_code)] : day.summary;
}

/** The whole card in one sentence, so a screen reader hears it once instead of fragment by fragment. */
function spokenSummary(day: WeatherDay): string {
  const parts = [`${formatDay(day.date)}: ${weatherWord(day)}`];
  if (day.temp_max_c !== null)
    parts.push(`high ${formatTemp(day.temp_max_c).replace('°', '')} degrees`);
  if (day.temp_min_c !== null)
    parts.push(`low ${formatTemp(day.temp_min_c).replace('°', '')} degrees`);
  if (day.rain_mm !== null) parts.push(`rain ${formatOptional(day.rain_mm)} millimetres`);
  if (day.wind_max_kmh !== null)
    parts.push(`wind up to ${formatOptional(day.wind_max_kmh, 0)} kilometres per hour`);
  return parts.join(', ');
}

function DayCard({ day, quiet }: { readonly day: WeatherDay; readonly quiet: boolean }) {
  return (
    <li
      aria-label={spokenSummary(day)}
      className={cn(
        'flex shrink-0 snap-start flex-col items-center gap-1 rounded-panel text-center',
        quiet
          ? 'w-[4.5rem] bg-surface-muted px-1.5 py-2'
          : 'w-[5.25rem] border border-border bg-surface px-1.5 py-2.5',
      )}
    >
      <div aria-hidden="true" className="flex flex-col items-center gap-1">
        <p className="text-sm leading-tight font-semibold text-fg">{formatWeekday(day.date)}</p>
        <p className="text-xs leading-tight text-fg-muted">{formatDayMonth(day.date)}</p>
        <WeatherIcon
          kind={weatherKind(day.weather_code)}
          size={quiet ? 20 : 26}
          className="text-fg"
        />
        <p className="min-h-8 text-xs leading-tight text-fg-muted">{weatherWord(day)}</p>
        <p className="text-sm whitespace-nowrap tabular-nums">
          <span className="font-semibold text-fg">{formatTemp(day.temp_max_c)}</span>
          <span className="text-fg-muted"> / {formatTemp(day.temp_min_c)}</span>
        </p>
        <p className="flex items-center gap-1 text-xs whitespace-nowrap text-fg tabular-nums">
          <DropletIcon size={12} />
          {day.rain_mm === null ? '–' : `${formatOptional(day.rain_mm)} mm`}
        </p>
        <p className="flex items-center gap-1 text-xs whitespace-nowrap text-fg tabular-nums">
          <WindIcon size={12} />
          {day.wind_max_kmh === null ? '–' : `${formatOptional(day.wind_max_kmh, 0)} km/h`}
        </p>
      </div>
    </li>
  );
}

/**
 * A compact row of day cards you can scroll sideways: weekday, weather in words and an icon,
 * high and low, rain and wind. The scroll area takes the keyboard focus, so the arrow keys scroll
 * it without a mouse.
 */
export function DayStrip({ label, days, quiet = false }: DayStripProps) {
  return (
    <div
      role="group"
      aria-label={label}
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrolling area must be reachable by keyboard
      tabIndex={0}
      className="-mx-1 overflow-x-auto px-1 pb-1"
    >
      <ul className="flex snap-x gap-2">
        {days.map((day) => (
          <DayCard key={day.date} day={day} quiet={quiet} />
        ))}
      </ul>
    </div>
  );
}
