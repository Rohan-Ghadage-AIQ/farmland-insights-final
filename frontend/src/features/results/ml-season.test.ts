import { describe, expect, it } from 'vitest';
import { DEFAULT_RABI_SEASON, rabiSeasonForPeriod } from './ml-season';

// Every case pins `today` so expectations never depend on when the suite runs:
// the ML season is capped at the latest COMPLETED Rabi season by that date.
describe('rabiSeasonForPeriod', () => {
  it('uses the season containing a mid-season (January) end date once it has completed', () => {
    expect(rabiSeasonForPeriod('2025-11-01', '2026-01-15', '2026-06-01')).toEqual({
      seasonStart: '2025-09-01',
      seasonEnd: '2026-04-30',
    });
  });

  it('steps back to the previous completed season while the containing season is still running', () => {
    // Analysis in January 2026: Sep 2025..Apr 2026 has no imagery past January yet,
    // so the latest completed imagery is the 2024-25 season.
    expect(rabiSeasonForPeriod('2025-11-01', '2026-01-15', '2026-01-15')).toEqual({
      seasonStart: '2024-09-01',
      seasonEnd: '2025-04-30',
    });
  });

  it('starts a new season for a September end date', () => {
    expect(rabiSeasonForPeriod('2025-08-01', '2025-09-10', '2026-05-01')).toEqual({
      seasonStart: '2025-09-01',
      seasonEnd: '2026-04-30',
    });
  });

  it('uses the most recently completed season for a May end date', () => {
    expect(rabiSeasonForPeriod('2026-03-01', '2026-05-10', '2026-12-19')).toEqual({
      seasonStart: '2025-09-01',
      seasonEnd: '2026-04-30',
    });
  });

  it('uses the most recently completed season for an August end date', () => {
    expect(rabiSeasonForPeriod('2026-06-01', '2026-08-10', '2026-12-19')).toEqual({
      seasonStart: '2025-09-01',
      seasonEnd: '2026-04-30',
    });
  });

  it('rolls a December end date into the next April once that season has completed', () => {
    expect(rabiSeasonForPeriod('2026-10-01', '2026-12-20', '2027-05-01')).toEqual({
      seasonStart: '2026-09-01',
      seasonEnd: '2027-04-30',
    });
  });

  it('never returns the in-progress season for a December end date (latest completed imagery only)', () => {
    // The reported failure: analysis ending Dec 2026 mapped to Sep 2026..Apr 2027
    // (future imagery) and the ML run failed server-side. It must now resolve to
    // the latest completed season, Sep 2025..Apr 2026.
    expect(rabiSeasonForPeriod('2026-10-01', '2026-12-20', '2026-12-19')).toEqual({
      seasonStart: '2025-09-01',
      seasonEnd: '2026-04-30',
    });
  });

  it('keeps an April end date in the season that started the previous September', () => {
    expect(rabiSeasonForPeriod('2026-02-01', '2026-04-30', '2026-05-01')).toEqual({
      seasonStart: '2025-09-01',
      seasonEnd: '2026-04-30',
    });
  });

  it('falls back to the start date anchor when the end date does not parse', () => {
    expect(rabiSeasonForPeriod('2024-10-05', 'not-a-date', '2026-01-01')).toEqual({
      seasonStart: '2024-09-01',
      seasonEnd: '2025-04-30',
    });
  });

  it('falls back to the default season when neither date parses', () => {
    expect(rabiSeasonForPeriod('', '', '2026-12-19')).toEqual(DEFAULT_RABI_SEASON);
    expect(rabiSeasonForPeriod('2026-13-01', 'bogus', '2026-12-19')).toEqual(DEFAULT_RABI_SEASON);
  });

  it('caps even the default season when today is before it completed', () => {
    expect(rabiSeasonForPeriod('', '', '2025-01-01')).toEqual({
      seasonStart: '2023-09-01',
      seasonEnd: '2024-04-30',
    });
  });
});
