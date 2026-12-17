import { describe, expect, it } from 'vitest';
import {
  addDays,
  dateLabel,
  daysBetween,
  forecastFacts,
  hourLabel,
  localClock,
} from './forecast-facts';
import {
  NOW,
  coldAdvice,
  day,
  heatAdvice,
  holdAdvice,
  irrigationWindowAdvice,
  makeDay,
  makeForecast,
  window,
} from './todo-test-support';

describe('dates', () => {
  it('labels a calendar date with its weekday', () => {
    expect(dateLabel('2026-12-01')).toBe('Tue 1 Dec');
    expect(dateLabel('2026-01-01')).toBe('Thu 1 Jan');
    expect(dateLabel('2028-02-29')).toBe('Tue 29 Feb');
  });

  it('returns text that is not a date unchanged', () => {
    expect(dateLabel('soon')).toBe('soon');
    expect(addDays('soon', 3)).toBe('soon');
    expect(daysBetween('soon', '2026-12-01')).toBeNull();
  });

  it('adds days across month and year ends', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('counts days between dates', () => {
    expect(daysBetween('2026-11-20', '2026-12-01')).toBe(11);
    expect(daysBetween('2026-12-01', '2026-11-20')).toBe(-11);
  });

  it('prints hours as 06:00', () => {
    expect(hourLabel(6)).toBe('06:00');
    expect(hourLabel(19)).toBe('19:00');
  });
});

describe('localClock', () => {
  it('uses the farm time zone', () => {
    expect(localClock(NOW, 'Asia/Kolkata')).toEqual({ date: '2026-12-01', hour: 10 });
    expect(localClock(new Date('2026-12-01T20:00:00Z'), 'Asia/Kolkata')).toEqual({
      date: '2026-12-02',
      hour: 1,
    });
    expect(localClock(new Date('2026-12-01T03:00:00Z'), 'America/Chicago')).toEqual({
      date: '2026-11-30',
      hour: 21,
    });
  });

  it('falls back to UTC for a missing or unknown time zone', () => {
    expect(localClock(NOW, null)).toEqual({ date: '2026-12-01', hour: 5 });
    expect(localClock(NOW, '')).toEqual({ date: '2026-12-01', hour: 5 });
    expect(localClock(NOW, 'Not/AZone')).toEqual({ date: '2026-12-01', hour: 5 });
  });

  it('shows midnight as hour 0, not 24', () => {
    expect(localClock(new Date('2026-12-01T00:00:00Z'), 'UTC').hour).toBe(0);
  });
});

describe('forecastFacts', () => {
  it('is empty and unavailable without a forecast', () => {
    const facts = forecastFacts(null, NOW);
    expect(facts.available).toBe(false);
    expect(facts.stale).toBe(false);
    expect(facts.hold).toBe(false);
    expect(facts.sprayWindows).toEqual([]);
    expect(facts.nextRainMm).toBeNull();
    expect(facts.today).toBe('2026-12-01');
  });

  it('reads hold, irrigation days, heat and cold from the advice', () => {
    const facts = forecastFacts(
      makeForecast({
        advice: [
          holdAdvice([day(0), day(1)]),
          irrigationWindowAdvice([day(3), day(2)]),
          heatAdvice([day(4)]),
          coldAdvice([day(5)]),
        ],
      }),
      NOW,
    );
    expect(facts.available).toBe(true);
    expect(facts.hold).toBe(true);
    expect(facts.holdUntil).toBe(day(1));
    expect(facts.irrigationDates).toEqual([day(2), day(3)]);
    expect(facts.heatDates).toEqual([day(4)]);
    expect(facts.coldDates).toEqual([day(5)]);
  });

  it('treats a hold advice with no dates as active, with no end date', () => {
    const facts = forecastFacts(makeForecast({ advice: [holdAdvice([])] }), NOW);
    expect(facts.hold).toBe(true);
    expect(facts.holdUntil).toBeNull();
  });

  it('drops hold, irrigation and heat days that are already past', () => {
    const facts = forecastFacts(
      makeForecast({
        advice: [
          holdAdvice([day(-1)]),
          irrigationWindowAdvice([day(-1), day(1)]),
          heatAdvice([day(-2)]),
        ],
      }),
      NOW,
    );
    expect(facts.hold).toBe(false);
    expect(facts.irrigationDates).toEqual([day(1)]);
    expect(facts.heatDates).toEqual([]);
  });

  it('keeps only the forecast days from today on, and totals their rain', () => {
    const facts = forecastFacts(
      makeForecast({
        days: [
          makeDay(day(-1), { rain_mm: 50 }),
          makeDay(day(0), { rain_mm: 1 }),
          makeDay(day(1), { rain_mm: 2.5 }),
        ],
      }),
      NOW,
    );
    expect(facts.days.map((d) => d.date)).toEqual([day(0), day(1)]);
    expect(facts.nextRainMm).toBe(3.5);
  });

  it('is stale, not available, when every forecast day is in the past', () => {
    const facts = forecastFacts(makeForecast({ days: [makeDay(day(-3)), makeDay(day(-2))] }), NOW);
    expect(facts.available).toBe(false);
    expect(facts.stale).toBe(true);
  });

  it('cuts the spray windows of today to the hours still ahead and drops short ones', () => {
    // 10:30 at the farm: a window of today counts from the current hour (10:00) and must still hold 2 hours.
    const facts = forecastFacts(
      makeForecast({
        sprayWindows: [
          window(day(2), 6, 9),
          window(day(0), 6, 19),
          window(day(0), 8, 12),
          window(day(0), 9, 11),
          window(day(-1), 6, 9),
          window(day(1), 6, 7),
        ],
      }),
      NOW,
    );
    expect(facts.sprayWindows).toEqual([
      { date: day(0), startHour: 10, endHour: 19, fromNow: true },
      { date: day(0), startHour: 10, endHour: 12, fromNow: true },
      { date: day(2), startHour: 6, endHour: 9, fromNow: false },
    ]);
  });
});
