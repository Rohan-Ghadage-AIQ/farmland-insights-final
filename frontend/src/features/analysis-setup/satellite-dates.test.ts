import { describe, expect, it } from 'vitest';
import type { SatellitePass } from '@/api';
import { makePass } from './pass-test-support';
import {
  defaultPass,
  describePass,
  formatPassDate,
  formatShortDay,
  imageDateItems,
  isUsableImage,
  joinDates,
  skyCondition,
  usabilityWord,
} from './satellite-dates';

const pass = (
  date: string,
  optical: boolean,
  cloud: number | null,
  radar: boolean,
): SatellitePass => makePass({ date, optical, cloud_cover: cloud, radar });

describe('satellite date choice', () => {
  it('classifies the sky for each pass', () => {
    expect(skyCondition(pass('2026-01-01', true, 30, false))).toBe('clear');
    expect(skyCondition(pass('2026-01-01', true, 30.1, false))).toBe('cloudy');
    expect(skyCondition(pass('2026-01-01', true, null, false))).toBe('unknown');
    expect(skyCondition(pass('2026-01-01', false, null, true))).toBe('radar-only');
  });

  it('prefers the newest clear optical pass, then unknown cloud, then radar, then cloudy', () => {
    const cloudy = pass('2026-01-09', true, 90, false);
    const radar = pass('2026-01-08', false, null, true);
    const unknown = pass('2026-01-07', true, null, false);
    const clear = pass('2026-01-03', true, 2, false);
    expect(defaultPass([cloudy, radar, unknown, clear])).toBe(clear);
    expect(defaultPass([cloudy, radar, unknown])).toBe(unknown);
    expect(defaultPass([cloudy, radar])).toBe(radar);
    expect(defaultPass([cloudy])).toBe(cloudy);
    expect(defaultPass([])).toBeNull();
  });

  it('formats calendar days without a time-zone shift', () => {
    expect(formatPassDate('2026-11-14')).toBe('Sat, 14 Nov 2026');
    expect(formatPassDate('not-a-date')).toBe('not-a-date');
  });

  it('describes what each sensor saw', () => {
    expect(describePass(pass('2026-01-01', true, 12.4, true))).toBe('optical, 12% cloud + radar');
    expect(describePass(pass('2026-01-01', false, null, true))).toBe('radar');
  });
});

describe('image usability and the dates block', () => {
  it('trusts the server verdict, with radar-only days usable and cloudy ones not', () => {
    expect(isUsableImage(pass('2026-01-01', true, 5, false))).toBe(true);
    expect(isUsableImage(pass('2026-01-01', true, 60, false))).toBe(false);
    expect(isUsableImage(pass('2026-01-01', false, null, true))).toBe(true);
    expect(isUsableImage({ ...pass('2026-01-01', true, 0, false), usable: false })).toBe(false);
  });

  it('never claims field-level clarity when cloud was only checked for the scene', () => {
    const scene = { ...pass('2026-01-01', true, 5, false), cloud_basis: 'scene' as const };
    expect(usabilityWord(scene)).toBe('cloud checked for the whole scene');
    expect(usabilityWord(pass('2026-01-01', false, null, true))).toBe('radar image');
  });

  it('says clear or mostly clear', () => {
    expect(usabilityWord({ ...pass('2026-01-01', true, 0, false), clear_fraction: 0.95 })).toBe(
      'clear',
    );
    expect(usabilityWord({ ...pass('2026-01-01', true, 0, false), clear_fraction: 0.8 })).toBe(
      'mostly clear',
    );
    expect(usabilityWord(pass('2026-01-01', true, 25, false))).toBe('mostly clear');
    expect(usabilityWord(pass('2026-01-01', true, 3, false))).toBe('clear');
  });

  it('lists usable images oldest first and adds the sowing day inside the period', () => {
    const passes = [
      pass('2026-01-27', true, 5, false),
      pass('2026-01-22', true, 80, false),
      pass('2026-01-12', true, 0, false),
    ];
    const items = imageDateItems(passes, { start: '2026-01-01', end: '2026-01-31' }, '2026-01-15');
    expect(items.map((item) => [item.date, item.kind, item.beforeSowing])).toEqual([
      ['2026-01-12', 'image', true],
      ['2026-01-15', 'sowing', false],
      ['2026-01-27', 'image', false],
    ]);
  });

  it('leaves the sowing day out when it is outside the period', () => {
    const items = imageDateItems([], { start: '2026-01-01', end: '2026-01-31' }, '2025-12-20');
    expect(items).toEqual([]);
  });

  it('writes dates in plain words, adding the year only across years', () => {
    expect(joinDates(['2026-01-12', '2026-01-17', '2026-01-27'])).toBe('12 Jan, 17 Jan and 27 Jan');
    expect(joinDates(['2025-12-30', '2026-01-02'])).toBe('30 Dec 2025 and 2 Jan 2026');
    expect(formatShortDay('2026-01-12')).toBe('12 Jan');
  });
});
