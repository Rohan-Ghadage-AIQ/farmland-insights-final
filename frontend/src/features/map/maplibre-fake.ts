/**
 * Test double for the `maplibre-gl` module. MapLibre needs WebGL, which jsdom does not have, so
 * component tests replace the module at its boundary:
 *
 *   vi.mock('maplibre-gl', async () => (await import('./maplibre-fake')).maplibreFakeModule);
 *
 * Only used from tests.
 */
import { vi } from 'vitest';

type Handler = (event?: unknown) => void;

export class FakeMap {
  static instances: FakeMap[] = [];

  readonly options: Record<string, unknown>;
  readonly controls: unknown[] = [];
  readonly handlers = new Map<string, Handler[]>();
  readonly sources = new Map<
    string,
    { type: string; spec: Record<string, unknown>; setData: ReturnType<typeof vi.fn> }
  >();
  readonly layers = new Set<string>();
  /** Layer ids bottom first, so tests can check what was drawn under what. */
  readonly layerOrder: string[] = [];
  /** The specification each layer was added with. */
  readonly layerSpecs = new Map<string, Record<string, unknown>>();
  readonly images = new Set<string>();
  removed = false;

  readonly fitBounds = vi.fn();
  readonly resize = vi.fn();
  readonly triggerRepaint = vi.fn();
  readonly project = vi.fn(([lng, lat]: [number, number]) => ({ x: lng, y: lat }));
  readonly unproject = vi.fn(([x, y]: [number, number]) => ({ lng: x, lat: y }));
  readonly flyTo = vi.fn();
  readonly jumpTo = vi.fn();
  readonly setLayoutProperty = vi.fn();
  readonly getLayoutProperty = vi.fn();
  readonly getStyle = vi.fn(() => ({ layers: [...this.layers].map((id) => ({ id })) }));
  readonly setStyle = vi.fn();
  readonly setPaintProperty = vi.fn();
  readonly removeLayerCalls = vi.fn();
  readonly removeSourceCalls = vi.fn();
  readonly setFeatureState = vi.fn();
  readonly removeFeatureState = vi.fn();
  readonly zoomIn = vi.fn();
  readonly zoomOut = vi.fn();
  readonly getCanvas = vi.fn(() => ({ toDataURL: () => 'data:image/png;base64,FAKE' }));

  constructor(options: Record<string, unknown>) {
    this.options = options;
    FakeMap.instances.push(this);
  }

  on(type: string, ...rest: unknown[]): this {
    // on(type, handler) or on(type, layerId, handler)
    const handler = rest[rest.length - 1] as Handler;
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), handler]);
    return this;
  }

  off(): this {
    return this;
  }

  once(type: string, handler: Handler): this {
    return this.on(type, handler);
  }

  addControl(control: unknown): this {
    this.controls.push(control);
    return this;
  }

  getSource(id: string) {
    return this.sources.get(id);
  }

  addSource(id: string, spec: Record<string, unknown> = {}): void {
    const type = typeof spec.type === 'string' ? spec.type : 'geojson';
    this.sources.set(id, { type, spec, setData: vi.fn() });
  }

  removeSource(id: string): void {
    this.removeSourceCalls(id);
    this.sources.delete(id);
  }

  getLayer(id: string) {
    return this.layers.has(id) ? { id } : undefined;
  }

  addLayer(layer: { id: string }, beforeId?: string): void {
    this.layers.add(layer.id);
    this.layerSpecs.set(layer.id, layer);
    const at = beforeId === undefined ? -1 : this.layerOrder.indexOf(beforeId);
    if (at < 0) this.layerOrder.push(layer.id);
    else this.layerOrder.splice(at, 0, layer.id);
  }

  removeLayer(id: string): void {
    this.removeLayerCalls(id);
    this.layers.delete(id);
    this.layerSpecs.delete(id);
    const at = this.layerOrder.indexOf(id);
    if (at >= 0) this.layerOrder.splice(at, 1);
  }

  hasImage(id: string): boolean {
    return this.images.has(id);
  }

  addImage(id: string): void {
    this.images.add(id);
  }

  remove(): void {
    this.removed = true;
  }

  isStyleLoaded(): boolean {
    return true;
  }

  /** Simulates a style reload: every source, layer and image is gone until they are added again. */
  clearStyle(): void {
    this.sources.clear();
    this.layers.clear();
    this.layerOrder.length = 0;
    this.layerSpecs.clear();
    this.images.clear();
  }

  /** Simulates MapLibre firing an event. */
  emit(type: string, event?: unknown): void {
    for (const handler of this.handlers.get(type) ?? []) handler(event);
  }

  static reset(): void {
    FakeMap.instances = [];
  }
}

export class FakeNavigationControl {
  constructor(readonly options?: unknown) {}
}

export class FakeScaleControl {
  constructor(readonly options?: unknown) {}
}

export const maplibreFakeModule = {
  Map: FakeMap,
  NavigationControl: FakeNavigationControl,
  ScaleControl: FakeScaleControl,
  setWorkerUrl: vi.fn(),
};
