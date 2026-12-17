import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ApiError } from '@/api';
import { makePass } from './pass-test-support';
import { ImageDatesBlock } from './ImageDatesBlock';
import type { SatelliteDatesState } from './use-satellite-dates';

const PERIOD = { startDate: '2026-01-01', endDate: '2026-01-31' };

const READY: SatelliteDatesState = {
  status: 'ready',
  passes: [
    makePass({ date: '2026-01-27', optical: true, cloud_cover: 4, radar: true }),
    makePass({ date: '2026-01-22', optical: true, cloud_cover: 85, radar: false }),
    makePass({ date: '2026-01-17', optical: true, cloud_cover: 20, radar: false }),
    makePass({ date: '2026-01-12', optical: true, cloud_cover: 0, radar: false }),
  ],
};

function show(dates: SatelliteDatesState, sowingDate = '') {
  return render(<ImageDatesBlock dates={dates} {...PERIOD} sowingDate={sowingDate} />);
}

describe('ImageDatesBlock', () => {
  it('asks for a field and period while idle', () => {
    show({ status: 'idle' });
    expect(
      screen.getByRole('heading', { name: 'Satellite images in this period' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/choose a period to see which days/i)).toBeInTheDocument();
  });

  it('shows a loading state', () => {
    show({ status: 'loading' });
    expect(screen.getByRole('status')).toHaveTextContent('Looking for satellite images');
  });

  it('lists the clear dates in plain words and leaves cloudy ones out', () => {
    show(READY);
    expect(screen.getByText('Clear images found on 12 Jan, 17 Jan and 27 Jan')).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Dates with a clear satellite image' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
    expect(list).toHaveTextContent('mostly clear');
    expect(screen.getByText(/One other pass was left out/)).toBeInTheDocument();
  });

  it('marks the sowing day and mutes images from before sowing', () => {
    show(READY, '2026-01-15');
    const list = screen.getByRole('list', { name: 'Dates with a clear satellite image' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(4);
    expect(items[0]).toHaveTextContent('12 Jan');
    expect(items[0]).toHaveTextContent('before sowing');
    expect(items[1]).toHaveTextContent('15 Jan');
    expect(items[1]).toHaveTextContent('Sowing day');
    expect(items[2]).not.toHaveTextContent('before sowing');
  });

  it('does not show a sowing day outside the period', () => {
    show(READY, '2025-12-20');
    expect(screen.queryByText('Sowing day')).not.toBeInTheDocument();
  });

  it('says so kindly when there is no clear image', () => {
    show({
      status: 'ready',
      passes: [makePass({ date: '2026-01-22', optical: true, cloud_cover: 85, radar: false })],
    });
    expect(
      screen.getByText('No clear image in this period. Try a longer period.'),
    ).toBeInTheDocument();
  });

  it('says the same when no pass was found at all', () => {
    show({ status: 'ready', passes: [] });
    expect(
      screen.getByText('No clear image in this period. Try a longer period.'),
    ).toBeInTheDocument();
  });

  it('shows an error with a retry', async () => {
    const retry = vi.fn();
    show({
      status: 'error',
      error: Object.assign(new Error('x') as ApiError, {
        name: 'ApiError',
        kind: 'network' as const,
      }),
      retry,
    });
    expect(screen.getByText('Could not look up satellite images')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(retry).toHaveBeenCalled();
  });
});
