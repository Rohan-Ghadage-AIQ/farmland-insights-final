import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { FarmSummaryPanel } from './FarmSummaryPanel';
import { makeCell } from './test-support';

describe('FarmSummaryPanel', () => {
  it('shows an empty state when there are no cells', () => {
    render(<FarmSummaryPanel cells={[]} />);
    expect(screen.getByText(/no cells/i)).toBeInTheDocument();
  });

  it('shows five CPI cluster bars with the farm mean and min-max whisker', () => {
    const cells = [
      makeCell(1, { metrics: { ndvi: 0.6 }, cpi: { Structural: 0.8 } }),
      makeCell(2, { metrics: { ndvi: 0.5 }, cpi: { Structural: 0.4 } }),
    ];
    render(<FarmSummaryPanel cells={cells} />);
    const list = screen.getByRole('list', { name: 'CPI cluster scores' });
    expect(list).toBeInTheDocument();
    // Mean of 0.8 and 0.4 is 0.6.
    expect(
      screen.getByRole('listitem', { name: /Canopy structure: 0.60.*0.40 to 0.80/ }),
    ).toBeInTheDocument();
  });

  it('shows a cluster as "No data" when no cell has any of its metrics (ADR-003)', () => {
    const cells = [makeCell(1, { metrics: { ndvi: 0.6 } })]; // no Chlorophyll metrics at all
    render(<FarmSummaryPanel cells={cells} />);
    expect(screen.getByRole('listitem', { name: /Chlorophyll: No data/ })).toBeInTheDocument();
  });

  it('leads with one plain sentence on how the field is doing', () => {
    const cells = [
      makeCell(1, { metrics: { ndvi: 0.1 }, cpi: { Structural: 0.2 } }),
      makeCell(2, { metrics: { ndvi: 0.1 }, cpi: { Structural: 0.1 } }),
    ];
    render(<FarmSummaryPanel cells={cells} />);
    expect(
      screen.getByText(
        'Most of your field needs attention: 2 of 2 cells have a low score in at least one area.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('Needs attention')).toBeInTheDocument();
  });

  it('says the field looks healthy when no cell scores low', () => {
    const cells = [makeCell(1, { metrics: { ndvi: 0.9 }, cpi: { Structural: 0.9 } })];
    render(<FarmSummaryPanel cells={cells} />);
    expect(screen.getByText(/your field looks healthy/i)).toBeInTheDocument();
  });

  it('names the weakest area with a rating in words and a symbol', () => {
    const cells = [
      makeCell(1, { metrics: { ndvi: 0.1 }, cpi: { Structural: 0.2 } }),
      makeCell(2, { metrics: { ndvi: 0.2 }, cpi: { Structural: 0.3 } }),
    ];
    render(<FarmSummaryPanel cells={cells} />);
    const weakest = screen.getByText(/weakest area/i).closest('p');
    expect(weakest).toHaveTextContent('Canopy structure');
    expect(weakest).toHaveTextContent('Bad');
  });

  it('counts cells needing attention in plain words, with the working-out folded away', async () => {
    const user = userEvent.setup();
    const cells = [
      makeCell(1, { metrics: { ndvi: 0.1 }, cpi: { Structural: 0.2 } }), // below 0.4: needs attention
      makeCell(2, { metrics: { ndvi: 0.9 }, cpi: { Structural: 0.9 } }),
    ];
    render(<FarmSummaryPanel cells={cells} />);
    expect(screen.getByRole('heading', { name: 'Cells needing attention' })).toBeInTheDocument();
    expect(screen.getByText('1 of 2 cells')).toBeInTheDocument();
    expect(screen.getByText(/below 0.40 on a scale from 0 to 1/)).toBeInTheDocument();
    expect(screen.queryByText(/rule of thumb/i)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'How is this worked out?' }));
    expect(screen.getByText(/rule of thumb chosen by this app/i)).toBeInTheDocument();
  });

  it('shows at most three action cards with a priority, and folds the rest away', async () => {
    const user = userEvent.setup();
    const many = ['a', 'b', 'c', 'd'].map((id, index) =>
      makeCell(index + 1, {
        metrics: { ndvi: 0.3 },
        advisories: { ndvi: 'Shared action', evi: `Action ${id}` },
      }),
    );
    const cells = [
      makeCell(10, {
        metrics: { ndvi: 0.3, evi: 0.2, savi: 0.2, ndwi: 0.2 },
        advisories: {
          ndvi: 'Scout for pests',
          evi: 'Check canopy',
          savi: 'Check soil',
          ndwi: 'Water',
        },
      }),
      ...many,
    ];
    render(<FarmSummaryPanel cells={cells} />);
    const list = screen.getByRole('list', { name: 'Top recommended actions' });
    expect(within(list).getAllByRole('listitem').length).toBeLessThanOrEqual(3);
    expect(within(list).getAllByText(/priority/i).length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: /more actions/i }));
    expect(screen.getByRole('list', { name: 'More recommended actions' })).toBeInTheDocument();
  });

  it('lists top recommended actions, de-duplicated, with "applies to N of M cells"', () => {
    const cells = [
      makeCell(1, { metrics: { ndvi: 0.3 }, advisories: { ndvi: 'Routine scout for pests' } }),
      makeCell(2, { metrics: { ndvi: 0.3 }, advisories: { ndvi: 'Routine scout for pests' } }),
      makeCell(3, { metrics: { ndvi: 0.3 } }),
    ];
    render(<FarmSummaryPanel cells={cells} />);
    expect(screen.getByText('Routine scout for pests')).toBeInTheDocument();
    expect(screen.getByText('Applies to 2 of 3 cells')).toBeInTheDocument();
  });

  it('clicking a recommended action calls onHighlight with its cell ids', async () => {
    const user = userEvent.setup();
    const onHighlight = vi.fn();
    const cells = [
      makeCell(5, { metrics: { ndvi: 0.3 }, advisories: { ndvi: 'Routine scout for pests' } }),
    ];
    render(<FarmSummaryPanel cells={cells} onHighlight={onHighlight} />);
    await user.click(screen.getByRole('button', { name: /Routine scout for pests/ }));
    expect(onHighlight).toHaveBeenCalledWith(['5']);
  });

  it('keeps advisories for metrics with no raw value out of the top list (ADR-004)', async () => {
    const cells = [makeCell(1, { advisories: { ndvi: 'Critical: missing data' } })]; // no raw_metrics
    render(<FarmSummaryPanel cells={cells} />);
    expect(
      screen.queryByText('Critical: missing data', {
        selector: 'ul[aria-label="Top recommended actions"] *',
      }),
    ).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /missing data/i }));
    expect(screen.getByRole('group', { name: /no data/i })).toBeInTheDocument();
  });

  it('shows a "Satellite data unavailable" banner when no cell has any satellite metric', () => {
    const cells = [makeCell(1, { metrics: { t2m: 25 } })]; // farm-level only
    render(<FarmSummaryPanel cells={cells} />);
    expect(screen.getByText(/satellite data unavailable/i)).toBeInTheDocument();
  });

  it('does not show the satellite banner when a cell has a satellite metric', () => {
    const cells = [makeCell(1, { metrics: { ndvi: 0.5 } })];
    render(<FarmSummaryPanel cells={cells} />);
    expect(screen.queryByText(/satellite data unavailable/i)).toBeNull();
  });
});

describe('FarmSummaryPanel growth stage', () => {
  const cells = [makeCell(1, { metrics: { ndvi: 0.6 } })];

  it('shows the stage line and the server note calmly', () => {
    render(
      <FarmSummaryPanel
        cells={cells}
        stage={{ line: 'Day 45 after sowing: vegetative stage', note: 'Keep water steady.' }}
      />,
    );
    const box = screen.getByTestId('stage-note');
    expect(box).toHaveTextContent('Day 45 after sowing: vegetative stage');
    expect(box).toHaveTextContent('Keep water steady.');
  });

  it('shows nothing when there is no stage', () => {
    render(<FarmSummaryPanel cells={cells} stage={null} />);
    expect(screen.queryByTestId('stage-note')).not.toBeInTheDocument();
  });
});
