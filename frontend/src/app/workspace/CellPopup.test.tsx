import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import '@/components/ui/test-support';
import type * as MapFeature from '@/features/map';
import { makeCell } from '@/features/results/test-support';
import { CellPopup } from './CellPopup';
import { fakeMapActions } from './test-support';

let moveHandler: (() => void) | null = null;
let position = { x: 100, y: 50 };
const unsubscribe = vi.fn();
const actions = fakeMapActions({
  project: vi.fn(() => position),
  onMove: vi.fn((handler: () => void) => {
    moveHandler = handler;
    return unsubscribe;
  }),
});

vi.mock('@/features/map', async (importOriginal) => {
  const actual = await importOriginal<typeof MapFeature>();
  return { ...actual, useMapActions: () => actions };
});

const CELL = makeCell('7', {
  metrics: { ndvi: 0.31, gndvi: 0.82, t2m: 22.4 },
  cpi: { Structural: 0.3, Chlorophyll: 0.9, Environmental: 0.55 },
  advisories: { ndvi: 'Scout this cell for pests.' },
});

function mount(onClose = vi.fn()) {
  position = { x: 100, y: 50 };
  render(<CellPopup cell={CELL} lngLat={[72.4, 23.6]} onClose={onClose} />);
  return { onClose, dialog: screen.getByRole('dialog', { name: 'Details for cell 7' }) };
}

const scoreRows = (): HTMLElement[] =>
  within(screen.getByRole('list', { name: 'Scores' })).getAllByRole('listitem');

function scoreRow(name: string): HTMLElement {
  const row = scoreRows().find((item) => item.textContent.includes(name));
  if (row === undefined) throw new Error(`no score row for ${name}`);
  return row;
}

describe('CellPopup', () => {
  it('shows the cell with each area first as a score and a rating in words and a symbol', () => {
    const { dialog } = mount();
    expect(within(dialog).getByRole('heading', { name: 'Grid cell 7' })).toBeInTheDocument();
    expect(scoreRows()).toHaveLength(5);

    const canopy = scoreRow('Canopy structure');
    expect(canopy).toHaveTextContent('0.30');
    expect(canopy).toHaveTextContent('Bad');
    expect(canopy).not.toHaveTextContent('Needs attention');
    // The symbol is part of the rating text, so colour is never the only signal.
    expect(canopy).toHaveTextContent('×');

    const chlorophyll = scoreRow('Chlorophyll');
    expect(chlorophyll).toHaveTextContent('✓');
    expect(within(chlorophyll).getByText('Good')).toBeInTheDocument();

    const environment = scoreRow('Environment');
    expect(within(environment).getByText('Medium')).toBeInTheDocument();
    expect(environment).toHaveTextContent('!');
  });

  it('lists the area the map is coloured by first and marks it', () => {
    position = { x: 100, y: 50 };
    render(
      <CellPopup cell={CELL} lngLat={[72.4, 23.6]} onClose={vi.fn()} activeCluster="Chlorophyll" />,
    );
    const [first] = scoreRows();
    expect(first).toHaveTextContent('Chlorophyll');
    expect(first).toHaveTextContent('Shown on the map');
  });

  it('marks an area with no data instead of inventing a score', () => {
    mount();
    const water = scoreRow('Water & drought');
    expect(within(water).getByText('No data')).toBeInTheDocument();
    expect(within(water).getByText('—')).toBeInTheDocument();
  });

  it('keeps the measurements behind the scores in a fold-away section', () => {
    const { dialog } = mount();
    const more = dialog.querySelector('details');
    expect(more).not.toBeNull();
    expect(more).not.toHaveAttribute('open');
    const canopy = within(dialog).getByRole('region', { name: 'Canopy structure measurements' });
    expect(within(canopy).getByText('NDVI')).toBeInTheDocument();
    expect(within(canopy).getByText('0.31')).toBeInTheDocument();
  });

  it('lists the advice that applies to the cell', () => {
    const { dialog } = mount();
    const advice = within(dialog).getByRole('region', { name: 'Advice' });
    expect(within(advice).getByText(/Scout this cell for pests\./)).toBeInTheDocument();
  });

  it('takes keyboard focus when it opens', () => {
    const { dialog } = mount();
    expect(dialog).toHaveFocus();
  });

  it('hands focus back to what had it before when it closes', () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    const { unmount } = render(<CellPopup cell={CELL} lngLat={[72.4, 23.6]} onClose={vi.fn()} />);
    expect(opener).not.toHaveFocus();
    unmount();
    expect(opener).toHaveFocus();
    opener.remove();
  });

  it('sits beside the click, kept inside the map edges', () => {
    const { dialog } = mount();
    expect(dialog.style.left).toMatch(/^clamp\(8px, 112px, (calc\()?100% - 296px\)?\)$/);
    expect(dialog.style.top).toMatch(/^clamp\(8px, 62px, (calc\()?100% - 344px\)?\)$/);
  });

  it('follows the cell when the map pans or zooms, and stops listening when it goes away', () => {
    const { dialog } = mount();
    position = { x: 300, y: 220 };
    act(() => {
      moveHandler?.();
    });
    expect(dialog.style.left).toMatch(/^clamp\(8px, 312px, /);
    expect(dialog.style.top).toMatch(/^clamp\(8px, 232px, /);
  });

  it('unsubscribes from map movement when it closes', () => {
    unsubscribe.mockClear();
    const { unmount } = render(<CellPopup cell={CELL} lngLat={[72.4, 23.6]} onClose={vi.fn()} />);
    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('closes from the close button', async () => {
    const { onClose } = mount();
    await userEvent.click(screen.getByRole('button', { name: 'Close cell details' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape', async () => {
    const { onClose } = mount();
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
