import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GridOverlay } from './GridOverlay';
import { LAYER_IDS } from './layers';
import { FakeMap } from './maplibre-fake';
import { MapView } from './MapView';
import { paletteStore } from './palette-store';
import { pictureLayerId, type PictureLayer } from './picture-layers';
import type { AnalysisResponse } from './types';

vi.mock('maplibre-gl', async () => (await import('./maplibre-fake')).maplibreFakeModule);

const BOUNDS: PictureLayer['bounds'] = [74.5, 17.4, 74.6, 17.5];

const rgb: PictureLayer = { id: 'rgb', bounds: BOUNDS, png_base64: 'RGB1', date: '2026-11-24' };
const enhanced: PictureLayer = { id: 'rgb_enhanced', bounds: BOUNDS, png_base64: 'ETCI' };
const dem: PictureLayer = {
  id: 'dem',
  bounds: BOUNDS,
  png_base64: 'DEM1',
  legend_min: -3,
  legend_max: 4,
  legend_unit: 'm',
};

const response: AnalysisResponse = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      id: 1,
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [74.5, 17.4],
            [74.6, 17.4],
            [74.6, 17.5],
            [74.5, 17.5],
            [74.5, 17.4],
          ],
        ],
      },
      properties: {
        grid_id: 1,
        raw_metrics: { ndvi: 0.5 },
        cpi_scores: {
          Structural: 0.5,
          Chlorophyll: 0.5,
          Water_Drought: 0.5,
          Environmental: 0.5,
          Agro_Meteo: 0.5,
        },
        advisories: {},
      },
    },
  ],
};

function latestMap(): FakeMap {
  const map = FakeMap.instances[FakeMap.instances.length - 1];
  if (map === undefined) throw new Error('no map was created');
  return map;
}

function mount(pictureLayers: readonly PictureLayer[], withGrid = true) {
  const ui = (layers: readonly PictureLayer[], theme: 'light' | 'dark' = 'light') => (
    <MapView theme={theme} basemapConfig={{}} pictureLayers={layers}>
      {withGrid ? (
        <GridOverlay response={response} layer={{ kind: 'metric', metric: 'ndvi' }} theme="light" />
      ) : null}
    </MapView>
  );
  const view = render(ui(pictureLayers));
  act(() => {
    latestMap().emit('style.load');
  });
  return {
    ...view,
    update: (layers: readonly PictureLayer[]) => {
      view.rerender(ui(layers));
    },
    /** Switches the theme, which makes the map load a whole new basemap style. */
    restyle: (layers: readonly PictureLayer[]) => {
      view.rerender(ui(layers, 'dark'));
    },
  };
}

const toggle = (name: string) => screen.getByRole('checkbox', { name });

beforeEach(() => {
  FakeMap.reset();
  paletteStore.set('standard');
});
afterEach(() => {
  FakeMap.reset();
});

describe('picture layers on the map', () => {
  it('lists a switch per picture the analysis returned, all off, and adds nothing to the map', () => {
    mount([rgb, enhanced, dem]);
    for (const name of ['True colour', 'Enhanced true colour', 'Terrain (DEM)']) {
      expect(toggle(name)).not.toBeChecked();
    }
    const map = latestMap();
    expect(map.sources.has('picture-rgb')).toBe(false);
    expect(map.layers.has('picture-rgb')).toBe(false);
  });

  it('shows no picture switches when the analysis returned none', () => {
    mount([]);
    expect(screen.queryByRole('group', { name: 'Satellite pictures' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'True colour' })).not.toBeInTheDocument();
  });

  it('only offers the pictures that exist, e.g. no terrain for a small field', () => {
    mount([rgb, enhanced]);
    expect(screen.queryByRole('checkbox', { name: 'Terrain (DEM)' })).not.toBeInTheDocument();
  });

  it('adds an image source and raster layer placed by the bounds when switched on', async () => {
    mount([rgb]);
    await userEvent.click(toggle('True colour'));
    const map = latestMap();
    const source = map.sources.get('picture-rgb');
    expect(source?.type).toBe('image');
    expect(source?.spec).toEqual({
      type: 'image',
      url: 'data:image/png;base64,RGB1',
      coordinates: [
        [74.5, 17.5],
        [74.6, 17.5],
        [74.6, 17.4],
        [74.5, 17.4],
      ],
    });
    expect(map.layerSpecs.get('picture-rgb')).toMatchObject({
      type: 'raster',
      source: 'picture-rgb',
      paint: { 'raster-opacity': 1 },
    });
  });

  it('draws pictures above the basemap and under the grid, whichever was added first', async () => {
    mount([rgb, enhanced]);
    await userEvent.click(toggle('True colour'));
    await userEvent.click(toggle('Enhanced true colour'));
    const order = latestMap().layerOrder;
    const grid = order.indexOf(LAYER_IDS.gridNoData);
    expect(grid).toBeGreaterThan(-1);
    expect(order.indexOf('picture-rgb')).toBeLessThan(grid);
    expect(order.indexOf('picture-rgb_enhanced')).toBeLessThan(grid);
    expect(order.indexOf(LAYER_IDS.gridOutline)).toBeGreaterThan(order.indexOf('picture-rgb'));
  });

  it('removes the source and layer when switched off again', async () => {
    mount([rgb]);
    await userEvent.click(toggle('True colour'));
    await userEvent.click(toggle('True colour'));
    const map = latestMap();
    expect(map.layers.has('picture-rgb')).toBe(false);
    expect(map.sources.has('picture-rgb')).toBe(false);
  });

  it('adds each picture independently', async () => {
    mount([rgb, enhanced, dem]);
    await userEvent.click(toggle('Enhanced true colour'));
    const map = latestMap();
    expect(map.layers.has('picture-rgb_enhanced')).toBe(true);
    expect(map.layers.has('picture-rgb')).toBe(false);
    expect(map.layers.has('picture-dem')).toBe(false);
  });

  it('follows the opacity slider', async () => {
    mount([rgb]);
    await userEvent.click(toggle('True colour'));
    const map = latestMap();
    const slider = screen.getByRole('slider', { name: 'Picture opacity' });
    expect(slider).toBeEnabled();
    map.setPaintProperty.mockClear();
    fireEvent.change(slider, { target: { value: '40' } });
    expect(map.setPaintProperty).toHaveBeenCalledWith('picture-rgb', 'raster-opacity', 0.4);
  });

  it('keeps the opacity slider disabled while no picture is on', () => {
    mount([rgb]);
    expect(screen.getByRole('slider', { name: 'Picture opacity' })).toBeDisabled();
  });

  it('replaces a picture when a new analysis brings a new one, and drops one that is gone', async () => {
    const view = mount([rgb, enhanced]);
    await userEvent.click(toggle('True colour'));
    await userEvent.click(toggle('Enhanced true colour'));
    const map = latestMap();
    expect(map.sources.get('picture-rgb')?.spec.url).toBe('data:image/png;base64,RGB1');

    view.update([{ ...rgb, png_base64: 'RGB2' }]);
    expect(map.sources.get('picture-rgb')?.spec.url).toBe('data:image/png;base64,RGB2');
    expect(map.layers.has('picture-rgb')).toBe(true);
    // The enhanced picture is not in the new response: its layer and source are gone.
    expect(map.layers.has('picture-rgb_enhanced')).toBe(false);
    expect(map.sources.has('picture-rgb_enhanced')).toBe(false);
    expect(
      screen.queryByRole('checkbox', { name: 'Enhanced true colour' }),
    ).not.toBeInTheDocument();
  });

  it('does not add or remove anything when nothing changed', async () => {
    const view = mount([rgb]);
    await userEvent.click(toggle('True colour'));
    const map = latestMap();
    map.removeLayerCalls.mockClear();
    map.removeSourceCalls.mockClear();
    view.update([rgb]);
    expect(map.removeLayerCalls).not.toHaveBeenCalled();
    expect(map.removeSourceCalls).not.toHaveBeenCalled();
  });

  it('puts the picture back, under the grid, after the basemap style reloads', async () => {
    const view = mount([rgb]);
    await userEvent.click(toggle('True colour'));
    const map = latestMap();
    // A basemap or theme change replaces the style: every source and layer is gone.
    view.restyle([rgb]);
    expect(map.setStyle).toHaveBeenCalledTimes(1);
    map.clearStyle();
    expect(map.layers.size).toBe(0);
    act(() => {
      map.emit('style.load');
    });
    expect(map.sources.get('picture-rgb')?.type).toBe('image');
    expect(map.layers.has('picture-rgb')).toBe(true);
    const order = map.layerOrder;
    expect(order.indexOf('picture-rgb')).toBeLessThan(order.indexOf(LAYER_IDS.gridNoData));
  });

  it('removes its layers when the map goes away', async () => {
    const view = mount([rgb]);
    await userEvent.click(toggle('True colour'));
    const map = latestMap();
    view.unmount();
    expect(map.layers.has(pictureLayerId('rgb'))).toBe(false);
  });

  it('works without a grid overlay (pictures are on top of the basemap)', async () => {
    mount([rgb], false);
    await userEvent.click(toggle('True colour'));
    expect(latestMap().layerOrder).toContain('picture-rgb');
  });
});

describe('terrain legend', () => {
  it('shows the range and unit only while the terrain picture is on', async () => {
    mount([rgb, dem]);
    expect(screen.queryByRole('group', { name: 'Legend: Terrain (DEM)' })).not.toBeInTheDocument();
    await userEvent.click(toggle('Terrain (DEM)'));
    const legend = screen.getByRole('group', { name: 'Legend: Terrain (DEM)' });
    expect(legend).toHaveTextContent('-3 m');
    expect(legend).toHaveTextContent('4 m');
    await userEvent.click(toggle('Terrain (DEM)'));
    expect(screen.queryByRole('group', { name: 'Legend: Terrain (DEM)' })).not.toBeInTheDocument();
  });

  it('shows no legend for the photographs', async () => {
    mount([rgb, enhanced]);
    await userEvent.click(toggle('True colour'));
    await userEvent.click(toggle('Enhanced true colour'));
    expect(screen.queryByRole('group', { name: /legend/i })).not.toBeInTheDocument();
  });
});

describe('colour-blind switch in the map', () => {
  it('flips the shared preference', async () => {
    mount([]);
    const sw = toggle('Colour-blind view');
    expect(sw).not.toBeChecked();
    await userEvent.click(sw);
    expect(sw).toBeChecked();
    expect(paletteStore.get()).toBe('colourblind');
    await userEvent.click(sw);
    expect(paletteStore.get()).toBe('standard');
  });
});
