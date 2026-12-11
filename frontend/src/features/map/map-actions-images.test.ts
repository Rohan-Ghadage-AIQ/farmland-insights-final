import type { Map as MapLibreMap } from 'maplibre-gl';
import { describe, expect, it, vi } from 'vitest';
import { createMapActions, createStyleReadyRegistry, type ImageLayerSpec } from './map-actions';

/** The slice of the MapLibre Map the picture actions touch; a cast at this boundary is deliberate. */
function fakeMap(existingLayers: readonly string[] = []) {
  const sources = new Map<string, unknown>();
  const layers = new Set<string>(existingLayers);
  const map = {
    getSource: vi.fn((id: string) => sources.get(id)),
    addSource: vi.fn((id: string, spec: unknown) => {
      sources.set(id, spec);
    }),
    removeSource: vi.fn((id: string) => {
      sources.delete(id);
    }),
    getLayer: vi.fn((id: string) => (layers.has(id) ? { id } : undefined)),
    addLayer: vi.fn((layer: { id: string }) => {
      layers.add(layer.id);
    }),
    removeLayer: vi.fn((id: string) => {
      layers.delete(id);
    }),
  };
  const actions = createMapActions(map as unknown as MapLibreMap, createStyleReadyRegistry());
  return { actions, map };
}

const spec: ImageLayerSpec = {
  id: 'picture-rgb',
  url: 'data:image/png;base64,AAAA',
  coordinates: [
    [1, 4],
    [3, 4],
    [3, 2],
    [1, 2],
  ],
  opacity: 0.7,
  beforeId: 'grid-no-data',
};

describe('image layer actions', () => {
  it('adds an image source and a raster layer with the opacity and no fade', () => {
    const { actions, map } = fakeMap(['grid-no-data']);
    actions.addImageLayer(spec);
    expect(map.addSource).toHaveBeenCalledWith('picture-rgb', {
      type: 'image',
      url: spec.url,
      coordinates: spec.coordinates,
    });
    expect(map.addLayer).toHaveBeenCalledWith(
      {
        id: 'picture-rgb',
        type: 'raster',
        source: 'picture-rgb',
        paint: { 'raster-opacity': 0.7, 'raster-fade-duration': 0 },
      },
      'grid-no-data',
    );
    expect(actions.hasImageLayer('picture-rgb')).toBe(true);
  });

  it('adds on top when the layer to go under does not exist yet', () => {
    const { actions, map } = fakeMap();
    actions.addImageLayer(spec);
    expect(map.addLayer).toHaveBeenCalledWith(expect.anything(), undefined);
  });

  it('is safe to call again: nothing is added twice', () => {
    const { actions, map } = fakeMap();
    actions.addImageLayer(spec);
    actions.addImageLayer(spec);
    expect(map.addSource).toHaveBeenCalledTimes(1);
    expect(map.addLayer).toHaveBeenCalledTimes(1);
  });

  it('removes the layer and then its source', () => {
    const { actions, map } = fakeMap();
    actions.addImageLayer(spec);
    actions.removeImageLayer('picture-rgb');
    expect(map.removeLayer).toHaveBeenCalledWith('picture-rgb');
    expect(map.removeSource).toHaveBeenCalledWith('picture-rgb');
    expect(actions.hasImageLayer('picture-rgb')).toBe(false);
  });

  it('removing a picture that is not there does nothing', () => {
    const { actions, map } = fakeMap();
    actions.removeImageLayer('picture-dem');
    expect(map.removeLayer).not.toHaveBeenCalled();
    expect(map.removeSource).not.toHaveBeenCalled();
  });

  it('reports a picture as missing when only half of it exists', () => {
    const { actions, map } = fakeMap();
    map.addSource('picture-rgb', {});
    expect(actions.hasImageLayer('picture-rgb')).toBe(false);
  });
});
