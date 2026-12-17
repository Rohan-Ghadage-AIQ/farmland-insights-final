import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { weatherDay } from './test-support';
import { WeatherChart, type ChartSeries } from './WeatherChart';

const days = [
  weatherDay('2026-11-21', { rain_mm: 0, temp_max_c: 30, temp_min_c: 18 }),
  weatherDay('2026-11-22', { rain_mm: 4, temp_max_c: 32, temp_min_c: 19 }),
  weatherDay('2026-11-23', { rain_mm: null, temp_max_c: null, temp_min_c: 20 }),
  weatherDay('2026-11-24', { rain_mm: 10, temp_max_c: 29, temp_min_c: 17 }),
];

const rain: ChartSeries = {
  label: 'Rain',
  pick: (day) => day.rain_mm,
  strokeClass: 'stroke-accent',
  fillClass: 'fill-accent',
};

describe('WeatherChart', () => {
  it('draws one bar per day that has a value, none for a gap', () => {
    render(<WeatherChart title="Rain" unit="mm" kind="bars" days={days} series={[rain]} />);
    expect(screen.getAllByTestId('chart-bar')).toHaveLength(3);
  });

  it('puts every value in the accessible name, including gaps', () => {
    render(<WeatherChart title="Rain" unit="mm" kind="bars" days={days} series={[rain]} />);
    expect(screen.getByRole('img').getAttribute('aria-label')).toBe(
      'Rain, mm: Rain Sat 21 Nov 0.0, Sun 22 Nov 4.0, Mon 23 Nov no data, Tue 24 Nov 10.0',
    );
  });

  it('shows the range beside the title', () => {
    render(<WeatherChart title="Rain" unit="mm" kind="bars" days={days} series={[rain]} />);
    expect(screen.getByText('0.0 to 10.0 mm')).toBeInTheDocument();
  });

  it('makes taller bars for larger amounts, from a zero baseline', () => {
    render(<WeatherChart title="Rain" unit="mm" kind="bars" days={days} series={[rain]} />);
    const heights = screen
      .getAllByTestId('chart-bar')
      .map((bar) => Number(bar.getAttribute('height')));
    expect(heights[0]).toBe(0);
    expect(heights[2]).toBeGreaterThan(heights[1] ?? 0);
  });

  it('draws a line per series, broken at a missing day, and names each in a key', () => {
    const series: ChartSeries[] = [
      { ...rain, label: 'Highest', pick: (day) => day.temp_max_c },
      { ...rain, label: 'Lowest', pick: (day) => day.temp_min_c, dashed: true },
    ];
    render(<WeatherChart title="Temperature" unit="°C" kind="lines" days={days} series={series} />);
    const lines = screen.getAllByTestId('chart-line');
    expect(lines).toHaveLength(2);
    // Highest: two joined points, a gap, then a new segment. Lowest: one unbroken line.
    expect(lines[0]?.getAttribute('d')?.match(/M/g)).toHaveLength(2);
    expect(lines[1]?.getAttribute('d')?.match(/M/g)).toHaveLength(1);
    expect(lines[1]).toHaveAttribute('stroke-dasharray');
    expect(lines[0]).not.toHaveAttribute('stroke-dasharray');
    expect(screen.getByRole('list', { name: 'Temperature key' })).toHaveTextContent(
      'HighestLowest',
    );
  });

  it('copes with a flat series without dividing by zero', () => {
    const flat = days.map((day) => ({ ...day, temp_max_c: 25 }));
    render(
      <WeatherChart
        title="Temperature"
        unit="°C"
        kind="lines"
        days={flat}
        series={[{ ...rain, pick: (day) => day.temp_max_c }]}
      />,
    );
    expect(screen.getByTestId('chart-line').getAttribute('d')).not.toMatch(/NaN|Infinity/);
  });

  it('says so when no day has a value', () => {
    render(
      <WeatherChart
        title="Rain"
        unit="mm"
        kind="bars"
        days={days.map((day) => ({ ...day, rain_mm: null }))}
        series={[rain]}
      />,
    );
    expect(screen.getByText('No data for these days.')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });
});
