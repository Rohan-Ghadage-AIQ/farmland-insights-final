/** Fixtures for the forecast tests. Import only from `*.test.ts(x)` files. */
import type { ForecastResponse, WeatherDay } from '@/api';

export function weatherDay(date: string, overrides: Partial<WeatherDay> = {}): WeatherDay {
  return {
    date,
    temp_min_c: 18,
    temp_max_c: 31,
    rain_mm: 0,
    rain_probability_max: 10,
    humidity_mean_pct: 62,
    wind_max_kmh: 12,
    wind_gust_max_kmh: 20,
    et0_mm: 4.5,
    soil_moisture_m3m3: 0.21,
    weather_code: 1,
    summary: 'Mostly clear',
    ...overrides,
  };
}

/** Seven days from 2026-11-26 and the five days before it. */
export function sampleForecast(overrides: Partial<ForecastResponse> = {}): ForecastResponse {
  const forecast = [26, 27, 28, 29, 30].map((day) => weatherDay(`2026-11-${String(day)}`));
  forecast.push(weatherDay('2026-12-01', { rain_mm: 12.4, summary: 'Heavy rain' }));
  forecast.push(weatherDay('2026-12-02'));
  const past = [21, 22, 23, 24, 25].map((day, i) =>
    weatherDay(`2026-11-${String(day)}`, { rain_mm: i === 2 ? 5.5 : 0, temp_max_c: 30 + i }),
  );
  return {
    latitude: 17.488,
    longitude: 74.534,
    timezone: 'Asia/Kolkata',
    generated_at: '2026-11-26T06:00:00Z',
    forecast,
    past,
    advice: [
      {
        rule: 'hold_irrigation',
        severity: 'advice',
        message: 'Hold irrigation: 12 mm of rain is expected within 48 hours.',
        dates: ['2026-12-01'],
      },
      {
        rule: 'heat_warning',
        severity: 'warning',
        message: 'Very hot day expected.',
        dates: ['2026-11-28'],
      },
      { rule: 'spray_window', severity: 'info', message: 'Good spraying hours exist.', dates: [] },
    ],
    spray_windows: [{ date: '2026-11-27', start_hour: 6, end_hour: 9 }],
    rules: { hold_irrigation_rain_mm: 10 },
    ...overrides,
  };
}
