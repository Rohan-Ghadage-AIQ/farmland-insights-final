import { describe, expect, it } from 'vitest';
import { nth } from '../test-support';
import { FORECAST_UNAVAILABLE_TEXT, buildWeather } from './weather';
import {
  NOW,
  REQUEST,
  coldAdvice,
  day,
  fieldCells,
  heatAdvice,
  holdAdvice,
  inputOf,
  irrigationWindowAdvice,
  makeDay,
  makeForecast,
  sprayAdvice,
  window,
} from './todo-test-support';

const cells = fieldCells(2, 2);

describe('buildWeather: no forecast', () => {
  it('says the forecast is not available and shows no strip', () => {
    const weather = buildWeather(inputOf(cells));
    expect(weather.available).toBe(false);
    expect(weather.days).toEqual([]);
    expect(weather.unavailableText).toBe(FORECAST_UNAVAILABLE_TEXT);
    expect(weather.unavailableText).toBe(
      'Forecast not available, check a local forecast before irrigating or spraying.',
    );
    expect(weather.pastRainMm).toBeNull();
    expect(weather.nextRainMm).toBeNull();
    expect(weather.irrigationLine).toBeNull();
    expect(weather.sprayLine).toBeNull();
    expect(weather.adviceLines).toEqual([]);
  });

  it('treats a forecast with no days the same, but still gives the past rain', () => {
    const weather = buildWeather(inputOf(cells, { forecast: makeForecast({ days: [] }) }));
    expect(weather.available).toBe(false);
    expect(weather.unavailableText).toBe(FORECAST_UNAVAILABLE_TEXT);
    expect(weather.pastRainMm).toBe(5);
    expect(weather.days).toEqual([]);
  });

  it('treats a null forecast like a missing one', () => {
    expect(buildWeather(inputOf(cells, { forecast: null })).available).toBe(false);
  });
});

describe('buildWeather: with a forecast', () => {
  const days = [
    makeDay(day(0), { temp_max_c: 31.2, temp_min_c: 14, rain_mm: 0, wind_max_kmh: 9 }),
    makeDay(day(1), { rain_mm: 12.5 }),
    makeDay(day(2), { rain_mm: 2.3 }),
    makeDay(day(3), { temp_max_c: 40 }),
    makeDay(day(4), { temp_min_c: 3 }),
    makeDay(day(5), { wind_max_kmh: 31 }),
    makeDay(day(6), { rain_mm: 0.4 }),
  ];
  const advice = [
    holdAdvice([day(1)]),
    irrigationWindowAdvice([day(5), day(6)]),
    sprayAdvice([day(0)]),
    heatAdvice([day(3)]),
    coldAdvice([day(4)]),
  ];
  const forecast = makeForecast({
    days,
    advice,
    past: [
      makeDay(day(-5), { rain_mm: 1.5 }),
      makeDay(day(-4), { rain_mm: 0 }),
      makeDay(day(-3), { rain_mm: 8 }),
      makeDay(day(-2), { rain_mm: null }),
      makeDay(day(-1), { rain_mm: 0.5 }),
    ],
  });
  const weather = buildWeather(inputOf(cells, { forecast }));

  it('has 7 day cards with plain labels and the numbers', () => {
    expect(weather.available).toBe(true);
    expect(weather.unavailableText).toBeNull();
    expect(weather.days).toHaveLength(7);
    expect(nth(weather.days, 0)).toEqual({
      label: 'Tue 1 Dec',
      tmaxC: 31.2,
      tminC: 14,
      rainMm: 0,
      windKmh: 9,
      flag: 'Dry',
    });
    expect(nth(weather.days, 6).label).toBe('Mon 7 Dec');
  });

  it('flags each day with one short word', () => {
    expect(weather.days.map((d) => d.flag)).toEqual([
      'Dry',
      'Rain',
      'Rain',
      'Hot',
      'Cold nights',
      'Windy',
      'Dry',
    ]);
  });

  it('totals the rain of the past 5 days (skipping a missing day) and of the next 7', () => {
    expect(weather.pastRainMm).toBeCloseTo(10, 6);
    expect(weather.nextRainMm).toBeCloseTo(15.2, 6);
  });

  it('gives the irrigation and spray lines of the app verbatim', () => {
    expect(weather.irrigationLine).toBe(
      'Wed 2 Dec, Thu 3 Dec (less than 1 mm of rain, light wind)',
    );
    expect(weather.sprayLine).toBe(
      'Wed 2 Dec 6:00 to 9:00 (wind 15 km/h or less, rain chance under 30 percent, temperature 35 C or lower)',
    );
  });

  it('gives the other advice texts verbatim and does not repeat the two lines', () => {
    expect(weather.adviceLines).toEqual([
      '10 mm or more of rain is expected in the next 48 hours: hold irrigation.',
      'Very hot weather (38 C or more) is expected on Fri 4 Dec. Irrigate in the cooler hours and watch the crop for heat stress.',
      // cereals_c3_temperate is a cool-season crop: the "Protect ..." sentence is left out.
      'Cold nights (4 C or lower) are expected on Sat 5 Dec.',
    ]);
  });

  it('keeps "Protect young or sensitive plants" for a warm-season crop', () => {
    const warm = buildWeather(
      inputOf(cells, { forecast, request: { ...REQUEST, crop_category: 'oilseeds_warm' } }),
    );
    expect(warm.adviceLines).toContain(
      'Cold nights (4 C or lower) are expected on Sat 5 Dec. Protect young or sensitive plants.',
    );
  });

  it('also leaves "Protect" out when the crop is not known', () => {
    const unknown = buildWeather(inputOf(cells, { forecast, request: null }));
    expect(unknown.adviceLines.join(' ')).not.toMatch(/Protect/);
  });
});

describe('buildWeather: edge cases', () => {
  it('shows only the first 7 days of a longer forecast', () => {
    const days = Array.from({ length: 10 }, (_, i) => makeDay(day(i), { rain_mm: 1 }));
    const weather = buildWeather(inputOf(cells, { forecast: makeForecast({ days }) }));
    expect(weather.days).toHaveLength(7);
    expect(weather.nextRainMm).toBe(7);
  });

  it('shows fewer cards for a shorter forecast', () => {
    const days = [makeDay(day(0)), makeDay(day(1))];
    expect(buildWeather(inputOf(cells, { forecast: makeForecast({ days }) })).days).toHaveLength(2);
  });

  it('has null totals, not zero, when no day gives rain', () => {
    const days = [makeDay(day(0), { rain_mm: null }), makeDay(day(1), { rain_mm: null })];
    const weather = buildWeather(inputOf(cells, { forecast: makeForecast({ days, past: [] }) }));
    expect(weather.nextRainMm).toBeNull();
    expect(weather.pastRainMm).toBeNull();
    expect(nth(weather.days, 0).flag).toBe('');
    expect(nth(weather.days, 0).rainMm).toBeNull();
  });

  it('writes its own spray line when the forecast has no spray advice', () => {
    const withWindows = buildWeather(
      inputOf(cells, {
        forecast: makeForecast({ sprayWindows: [window(day(1), 6, 9), window(day(2), 7, 10)] }),
      }),
    );
    expect(withWindows.sprayLine).toBe('Wed 2 Dec 06:00 to 09:00; Thu 3 Dec 07:00 to 10:00.');
    const without = buildWeather(inputOf(cells, { forecast: makeForecast() }));
    expect(without.sprayLine).toBe('None in the next 7 days.');
    expect(without.irrigationLine).toBeNull();
  });

  it('uses the forecast rules for hot and cold days when it sends them', () => {
    const forecast = makeForecast({ days: [makeDay(day(0), { temp_max_c: 36 })] });
    const stricter = { ...forecast, rules: { ...forecast.rules, heat_warning_tmax_c: 35 } };
    expect(nth(buildWeather(inputOf(cells, { forecast })).days, 0).flag).toBe('Dry');
    expect(nth(buildWeather(inputOf(cells, { forecast: stricter })).days, 0).flag).toBe('Hot');
  });

  it('does not depend on the clock (the days are the forecast days as given)', () => {
    const forecast = makeForecast();
    const a = buildWeather(inputOf(cells, { forecast }));
    const b = buildWeather({
      ...inputOf(cells, { forecast }),
      generatedAt: new Date(NOW.getTime() + 9e9),
    });
    expect(b).toEqual(a);
  });
});

describe('buildWeather: lines without the page label (real report printed it twice)', () => {
  const real = makeForecast({
    advice: [
      {
        rule: 'irrigation_window',
        severity: 'advice',
        message:
          'Good days to irrigate (less than 1 mm of rain, light wind): Tue 1 Dec, Wed 2 Dec, Fri 4 Dec.',
        dates: [day(0), day(1), day(3)],
      },
      {
        rule: 'spray_window',
        severity: 'info',
        message:
          'Good spray hours (wind 15 km/h or less, rain chance under 30 percent, temperature 35 C or lower): Tue 1 Dec 12:00 to 19:00; Wed 2 Dec 6:00 to 19:00; Thu 3 Dec 6:00 to 19:00 and 4 more.',
        dates: [day(0)],
      },
    ],
  });

  it('gives the days or hours first and the conditions in brackets, with no "Good ..." label', () => {
    const weather = buildWeather(inputOf(cells, { forecast: real }));
    expect(weather.irrigationLine).toBe(
      'Tue 1 Dec, Wed 2 Dec, Fri 4 Dec (less than 1 mm of rain, light wind)',
    );
    expect(weather.sprayLine).toBe(
      'Tue 1 Dec 12:00 to 19:00; Wed 2 Dec 6:00 to 19:00; Thu 3 Dec 6:00 to 19:00 and 4 more (wind 15 km/h or less, rain chance under 30 percent, temperature 35 C or lower)',
    );
    expect(weather.irrigationLine).not.toMatch(/Good days/);
    expect(weather.sprayLine).not.toMatch(/Good spray/);
  });

  it('says "None in the next 7 days" when the forecast has no spray hours', () => {
    const none = makeForecast({ advice: [sprayAdvice([])] });
    const weather = buildWeather(inputOf(cells, { forecast: none }));
    expect(weather.sprayLine).toBe(
      'None in the next 7 days (wind 15 km/h or less, rain chance under 30 percent, temperature 35 C or lower).',
    );
  });

  it('gives a message in any other shape unchanged', () => {
    const odd = makeForecast({
      advice: [
        { rule: 'irrigation_window', severity: 'advice', message: 'Irrigate on Wed.', dates: [] },
      ],
    });
    expect(buildWeather(inputOf(cells, { forecast: odd })).irrigationLine).toBe('Irrigate on Wed.');
  });
});
