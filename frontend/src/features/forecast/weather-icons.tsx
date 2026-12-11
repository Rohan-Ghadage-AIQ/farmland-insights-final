import type { ReactNode, SVGProps } from 'react';

/** The kinds of weather the day cards can show. */
export type WeatherKind =
  'clear' | 'partly' | 'cloudy' | 'fog' | 'rain' | 'storm' | 'snow' | 'unknown';

interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'children'> {
  readonly size?: number;
}

function Svg({ size = 20, children, ...rest }: IconProps & { readonly children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

const CLOUD = 'M7 18a4 4 0 0 1-.5-7.97A5.5 5.5 0 0 1 17 8.5a4.75 4.75 0 0 1 .5 9.5Z';

export function ClearIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </Svg>
  );
}

export function PartlyCloudyIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M8 3v1.5M3.5 8H5M4.8 4.8l1 1M12.7 4.8l-1 1" />
      <path d="M7.5 12.5a3.5 3.5 0 1 1 5.6-3.2" />
      <path d="M9 20a3.5 3.5 0 0 1-.3-7A4.7 4.7 0 0 1 17.8 12 3.5 3.5 0 0 1 17.5 20Z" />
    </Svg>
  );
}

export function CloudyIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d={CLOUD} />
    </Svg>
  );
}

export function FogIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M7 13a4 4 0 0 1-.5-7.97A5.5 5.5 0 0 1 17 3.5 4.75 4.75 0 0 1 17.5 13" />
      <path d="M3 17h18M6 21h12" />
    </Svg>
  );
}

export function RainIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M7 15a4 4 0 0 1-.5-7.97A5.5 5.5 0 0 1 17 5.5 4.75 4.75 0 0 1 17.5 15" />
      <path d="M8 18l-1 3M12 18l-1 3M16 18l-1 3" />
    </Svg>
  );
}

export function StormIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M7 14a4 4 0 0 1-.5-7.97A5.5 5.5 0 0 1 17 4.5 4.75 4.75 0 0 1 17.5 14" />
      <path d="m12 12-2.5 4.5h4L11 21" />
    </Svg>
  );
}

export function SnowIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9" />
    </Svg>
  );
}

export function UnknownWeatherIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 .9-1 1.7M12 17h.01" />
    </Svg>
  );
}

export function DropletIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12 3s6 6.2 6 10.5a6 6 0 0 1-12 0C6 9.2 12 3 12 3Z" />
    </Svg>
  );
}

export function WindIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M3 8h10a3 3 0 1 0-3-3M3 12h15a3 3 0 1 1-3 3M3 16h7" />
    </Svg>
  );
}

export function ThermometerIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M14 14.8V5a2 2 0 0 0-4 0v9.8a4 4 0 1 0 4 0Z" />
    </Svg>
  );
}

const BY_KIND: Record<WeatherKind, (props: IconProps) => ReactNode> = {
  clear: ClearIcon,
  partly: PartlyCloudyIcon,
  cloudy: CloudyIcon,
  fog: FogIcon,
  rain: RainIcon,
  storm: StormIcon,
  snow: SnowIcon,
  unknown: UnknownWeatherIcon,
};

/** The icon for a kind of weather. Always decorative: the day card also says it in words. */
export function WeatherIcon({ kind, ...props }: IconProps & { readonly kind: WeatherKind }) {
  const Icon = BY_KIND[kind];
  return <Icon {...props} />;
}

/** Maps a WMO weather code (what the forecast service sends) to a kind of weather. */
export function weatherKind(code: number | null): WeatherKind {
  if (code === null) return 'unknown';
  if (code === 0 || code === 1) return 'clear';
  if (code === 2) return 'partly';
  if (code === 3) return 'cloudy';
  if (code === 45 || code === 48) return 'fog';
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return 'rain';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
  if (code >= 95 && code <= 99) return 'storm';
  return 'unknown';
}

/** Plain words for a kind of weather, used when the service sent no summary of its own. */
export const WEATHER_WORD: Record<WeatherKind, string> = {
  clear: 'Clear',
  partly: 'Partly cloudy',
  cloudy: 'Cloudy',
  fog: 'Fog',
  rain: 'Rain',
  storm: 'Thunderstorm',
  snow: 'Snow',
  unknown: 'No summary',
};
