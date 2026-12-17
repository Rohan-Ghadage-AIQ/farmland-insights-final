import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import '@/components/ui/test-support';
import { ForecastPanel } from './ForecastPanel';
import { sampleForecast, weatherDay } from './test-support';
import type { UseForecastResult } from './use-forecast';

const ready = (data = sampleForecast()): UseForecastResult => ({
  status: 'ready',
  data,
  message: null,
  retry: vi.fn(),
});

function nth<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`No item at ${String(index)}`);
  return item;
}

async function openTable(): Promise<void> {
  await userEvent.click(screen.getByRole('button', { name: /table of the next 7 days/i }));
}

describe('ForecastPanel', () => {
  it('asks for a field when there is none', () => {
    render(
      <ForecastPanel forecast={{ status: 'idle', data: null, message: null, retry: vi.fn() }} />,
    );
    expect(screen.getByText('No field yet')).toBeInTheDocument();
  });

  it('shows a loading state', () => {
    render(
      <ForecastPanel forecast={{ status: 'loading', data: null, message: null, retry: vi.fn() }} />,
    );
    expect(screen.getByRole('status')).toHaveTextContent(/loading the forecast/i);
  });

  it('shows the error as a message with a retry, not a crash', async () => {
    const retry = vi.fn();
    render(
      <ForecastPanel
        forecast={{
          status: 'error',
          data: null,
          message: "Can't reach the server. Check your connection and try again.",
          retry,
        }}
      />,
    );
    expect(screen.getByText('Forecast not available')).toBeInTheDocument();
    expect(screen.getByText(/can't reach the server/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /try again|retry/i }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('keeps showing the last forecast when a refresh fails', () => {
    render(
      <ForecastPanel
        forecast={{
          status: 'error',
          data: sampleForecast(),
          message: 'Try later.',
          retry: vi.fn(),
        }}
      />,
    );
    expect(screen.getByText('Try later.')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Next 7 days' })).toBeInTheDocument();
  });

  it('shows the next seven days as day cards instead of a wide table', () => {
    render(<ForecastPanel forecast={ready()} />);
    const strip = screen.getByRole('group', { name: 'Next 7 days' });
    const cards = within(strip).getAllByRole('listitem');
    expect(cards).toHaveLength(7);
    // One spoken sentence per card: weather in words, high and low, rain and wind.
    expect(nth(cards, 5)).toHaveAccessibleName(
      'Tue 1 Dec: Heavy rain, high 31 degrees, low 18 degrees, rain 12.4 millimetres, wind up to 12 kilometres per hour',
    );
    expect(within(nth(cards, 0)).getByText('Mostly clear')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('can be scrolled from the keyboard', () => {
    render(<ForecastPanel forecast={ready()} />);
    expect(screen.getByRole('group', { name: 'Next 7 days' })).toHaveAttribute('tabindex', '0');
  });

  it('shows the past five days in a second, quieter row', () => {
    render(<ForecastPanel forecast={ready()} />);
    const past = screen.getByRole('group', { name: 'Past 5 days' });
    expect(within(past).getAllByRole('listitem')).toHaveLength(5);
  });

  it('lists seven days with date, summary, temperatures, rain, chance, wind and ET in a table on request', async () => {
    render(<ForecastPanel forecast={ready()} />);
    expect(screen.queryByRole('table')).toBeNull();
    await openTable();
    const table = screen.getByRole('table', { name: '7-day forecast' });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(8); // header + 7 days
    for (const heading of [
      'Date',
      'Weather',
      'Min °C',
      'Max °C',
      'Rain mm',
      'Rain chance',
      'Wind km/h',
      'ET mm',
    ]) {
      expect(within(table).getByRole('columnheader', { name: heading })).toBeInTheDocument();
    }
    const rainy = nth(rows, 6);
    expect(within(rainy).getByRole('rowheader')).toHaveTextContent('Tue 1 Dec');
    const cells = within(rainy)
      .getAllByRole('cell')
      .map((cell) => cell.textContent);
    expect(cells).toEqual(['Heavy rain', '18.0', '31.0', '12.4', '10%', '12', '4.5']);
  });

  it('shows a dash for a value the service did not give', async () => {
    const data = sampleForecast({
      forecast: [weatherDay('2026-11-26', { rain_mm: null, et0_mm: null, summary: '' })],
    });
    render(<ForecastPanel forecast={ready(data)} />);
    await openTable();
    const row = nth(
      within(screen.getByRole('table', { name: '7-day forecast' })).getAllByRole('row'),
      1,
    );
    expect(within(row).getAllByText('–')).toHaveLength(3);
  });

  it('lists the advice with its severity as text as well as styling', () => {
    render(<ForecastPanel forecast={ready()} />);
    const list = screen.getByRole('list', { name: 'Forecast advice' });
    const items = within(list).getAllByRole('listitem');
    expect(items.map((item) => item.getAttribute('data-severity'))).toEqual([
      'advice',
      'warning',
      'info',
    ]);
    expect(within(nth(items, 1)).getByText('Warning')).toBeInTheDocument();
    expect(within(nth(items, 0)).getByText('Advice')).toBeInTheDocument();
    expect(within(nth(items, 0)).getByText(/Hold irrigation/)).toBeInTheDocument();
    expect(within(nth(items, 0)).getByText('Tue 1 Dec')).toBeInTheDocument();
  });

  it('says so when there is no advice', () => {
    render(<ForecastPanel forecast={ready(sampleForecast({ advice: [] }))} />);
    expect(screen.getByText(/nothing special is advised/i)).toBeInTheDocument();
  });

  it('lists the spray windows, or says there are none', () => {
    const { unmount } = render(<ForecastPanel forecast={ready()} />);
    expect(screen.getByText('Fri 27 Nov, 06:00 to 09:00')).toBeInTheDocument();
    unmount();
    render(<ForecastPanel forecast={ready(sampleForecast({ spray_windows: [] }))} />);
    expect(screen.getByText(/no good spraying hours/i)).toBeInTheDocument();
  });

  it('draws the six past-day charts, folded away until asked for', async () => {
    render(<ForecastPanel forecast={ready()} />);
    await userEvent.click(screen.getByRole('button', { name: /charts for the past 5 days/i }));
    const past = screen.getByRole('region', { name: 'The past five days' });
    for (const title of [
      'Rain',
      'Temperature',
      'Humidity',
      'Wind speed',
      'Water demand (ET)',
      'Soil moisture',
    ]) {
      expect(within(past).getByText(title)).toBeInTheDocument();
    }
    expect(within(past).getAllByRole('img')).toHaveLength(6);
  });

  it('draws rain, temperature and wind charts for the next seven days', async () => {
    render(<ForecastPanel forecast={ready()} />);
    await userEvent.click(screen.getByRole('button', { name: /charts for the next 7 days/i }));
    const next = screen.getByRole('region', { name: /charts for the next 7 days/i });
    expect(within(next).getAllByRole('img')).toHaveLength(3);
  });

  it('gives advice a word for its severity, an icon and its dates', () => {
    render(<ForecastPanel forecast={ready()} />);
    const warning = screen
      .getAllByRole('listitem')
      .find((item) => item.getAttribute('data-severity') === 'warning');
    expect(warning).toBeDefined();
    if (warning === undefined) return;
    expect(within(warning).getByText('Warning')).toBeInTheDocument();
    expect(warning.querySelectorAll('svg').length).toBeGreaterThanOrEqual(2);
    expect(within(warning).getByText('Dates:')).toBeInTheDocument();
  });

  it('says when there are no past days', () => {
    render(<ForecastPanel forecast={ready(sampleForecast({ past: [] }))} />);
    expect(screen.getByText(/no weather for the past days/i)).toBeInTheDocument();
  });
});
