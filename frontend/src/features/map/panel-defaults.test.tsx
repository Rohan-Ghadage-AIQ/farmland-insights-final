import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ColourByControl } from './ColourByControl';
import { LayerPanel } from './LayerPanel';
import type { LegendModel } from './legend-model';
import { DEFAULT_LAYER_STATE } from './layer-visibility';
import { PANEL_OPEN_MIN_HEIGHT, PANEL_OPEN_MIN_WIDTH, startsOpen } from './panel-defaults';

/** A matchMedia that answers for a window of the given size. */
function setWindow(width: number, height: number): void {
  vi.stubGlobal('matchMedia', (query: string) => {
    const min = /min-width: (\d+)px/.exec(query);
    const minH = /min-height: (\d+)px/.exec(query);
    const max = /max-width: (\d+)px/.exec(query);
    const matches =
      (min === null || width >= Number(min[1])) &&
      (minH === null || height >= Number(minH[1])) &&
      (max === null || width <= Number(max[1]));
    return { matches, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() };
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('startsOpen for the floating map panels', () => {
  it.each([
    [1440, 900, true],
    [PANEL_OPEN_MIN_WIDTH, PANEL_OPEN_MIN_HEIGHT, true],
    [1024, 768, false],
    [1440, 700, false],
    [1279, 900, false],
    [375, 812, false],
  ])('%ix%i starts open: %s', (width, height, expected) => {
    setWindow(width, height);
    expect(startsOpen(PANEL_OPEN_MIN_WIDTH, PANEL_OPEN_MIN_HEIGHT)).toBe(expected);
  });
});

const legend: LegendModel = {
  title: 'Canopy structure',
  unit: null,
  gradient: 'linear-gradient(to right, #440154 0%, #fde725 100%)',
  min: '0.00',
  max: '1.00',
  midpoint: null,
  clippedNote: null,
  flatNote: null,
  colourBlind: null,
  noData: null,
};

function mountBoth(): void {
  render(
    <>
      <LayerPanel
        state={DEFAULT_LAYER_STATE}
        onChange={vi.fn()}
        basemaps={['satellite', 'streets']}
        basemapKind="satellite"
        onBasemapChange={vi.fn()}
        defaultOpen={false}
      />
      <ColourByControl
        clusters={[{ key: 'Structural', label: 'Canopy structure', metricKeys: ['ndvi'] }]}
        metrics={[{ key: 'ndvi', label: 'NDVI', unit: '', cluster: 'Structural', scope: 'cell' }]}
        value={{ kind: 'cpi', cluster: 'Structural' }}
        onChange={vi.fn()}
        legend={legend}
        defaultOpen={false}
      />
    </>,
  );
}

const optionsButton = (): HTMLElement => screen.getByRole('button', { name: /map options/i });
const colourButton = (): HTMLElement =>
  screen.getByRole('button', { name: /what to colour the map by/i });

describe('opening one floating panel on a phone', () => {
  it('closes the other, so only one is open at a time', async () => {
    setWindow(375, 812);
    mountBoth();
    await userEvent.click(optionsButton());
    expect(optionsButton()).toHaveAttribute('aria-expanded', 'true');

    await userEvent.click(colourButton());
    expect(colourButton()).toHaveAttribute('aria-expanded', 'true');
    expect(optionsButton()).toHaveAttribute('aria-expanded', 'false');

    await userEvent.click(optionsButton());
    expect(optionsButton()).toHaveAttribute('aria-expanded', 'true');
    expect(colourButton()).toHaveAttribute('aria-expanded', 'false');
  });

  it('still lets the open one be closed again', async () => {
    setWindow(375, 812);
    mountBoth();
    await userEvent.click(optionsButton());
    await userEvent.click(optionsButton());
    expect(optionsButton()).toHaveAttribute('aria-expanded', 'false');
    expect(colourButton()).toHaveAttribute('aria-expanded', 'false');
  });

  it('leaves both free to be open together on a wider screen', async () => {
    setWindow(1024, 768);
    mountBoth();
    await userEvent.click(optionsButton());
    await act(async () => {
      await userEvent.click(colourButton());
    });
    expect(optionsButton()).toHaveAttribute('aria-expanded', 'true');
    expect(colourButton()).toHaveAttribute('aria-expanded', 'true');
  });
});
