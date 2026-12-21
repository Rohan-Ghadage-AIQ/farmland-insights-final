import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
} from 'react';
import 'maplibre-gl/dist/maplibre-gl.css';
import {
  Map as MapLibreMap,
  NavigationControl,
  Popup,
  setWorkerUrl,
  type ExpressionSpecification,
  type GeoJSONSource,
  type MapLayerMouseEvent,
} from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import {
  endpoints,
  farmCollectionSchema,
  isApiError,
  userMessage,
  type FarmCollection,
  type MlClusterResult,
} from '@/api';
import { Button } from '@/components/ui';
import { session } from '@/lib/session';
import { ESRI_ATTRIBUTION, ESRI_IMAGERY_URL, ESRI_MAX_ZOOM } from '../map/basemap';
import { downloadText } from '../results/download';
import { escapeHtml } from '../results/report-html';
import {
  groupPredictionsByCrop,
  isAllSelected,
  strideSampleFeatures,
  toggleAllCrops,
  toggleCrop,
} from './legend-model';

const BASEMAP_ID = 'ml-basemap';
const FARMS_SOURCE_ID = 'ml-farms';
const FARMS_FILL_ID = 'ml-farms-fill';
const FARMS_HALO_ID = 'ml-farms-halo';
const FARMS_OUTLINE_ID = 'ml-farms-outline';

const FALLBACK_COLOR = '#8a968d';
const GREY_FILL = '#8a968d';
const GREY_OUTLINE = '#374151';
const DARK_OUTLINE = '#111827';

// Roughly Dhandhuka, Gujarat: where the bundled sample farms are.
const DEFAULT_CENTER: [number, number] = [72.78, 22.28];
const DEFAULT_ZOOM = 11;

// Each farm is filled by its OWN crop colour (`cropColor`), falling back to the
// cluster colour (`color`) for older payloads, then to a neutral grey. The own-crop
// colour is deterministic per farm/crop; the cluster colour is batch-dependent.
const COLOUR_EXPRESSION: ExpressionSpecification = [
  'coalesce',
  ['get', 'cropColor'],
  ['get', 'color'],
  FALLBACK_COLOR,
];

/** Own-crop names of a result (each farm's predicted crop), in first-appearance order. */
function allCropsOf(result: MlClusterResult | null): readonly string[] {
  if (result === null) return [];
  return [...new Set(result.predictions.map((prediction) => prediction.predicted))];
}

/** Highlighted crops at full strength; every unchecked crop is dimmed to near-invisible. */
function selectionFillOpacity(
  selectedCrops: ReadonlySet<string>,
  allCrops: readonly string[],
  coloured: boolean,
): number | ExpressionSpecification {
  if (!coloured) return 0.18;
  if (allCrops.length > 0 && selectedCrops.size === 0) return 0.07;
  if (allCrops.length === 0 || isAllSelected(selectedCrops, allCrops)) return 0.55;
  return [
    'case',
    ['in', ['get', 'crop'], ['literal', [...selectedCrops]]],
    0.9,
    0.07,
  ] as ExpressionSpecification;
}

function selectionLineWidth(
  selectedCrops: ReadonlySet<string>,
  allCrops: readonly string[],
  coloured: boolean,
): number | ExpressionSpecification {
  if (!coloured) return 2.2;
  if (allCrops.length > 0 && selectedCrops.size === 0) return 1.4;
  if (allCrops.length === 0 || isAllSelected(selectedCrops, allCrops)) return 2.2;
  return [
    'case',
    ['in', ['get', 'crop'], ['literal', [...selectedCrops]]],
    3.2,
    1.4,
  ] as ExpressionSpecification;
}

function applySelectionPaint(
  map: MapLibreMap,
  coloured: boolean,
  selectedCrops: ReadonlySet<string>,
  allCrops: readonly string[],
): void {
  try {
    map.setPaintProperty(FARMS_FILL_ID, 'fill-color', coloured ? COLOUR_EXPRESSION : GREY_FILL);
    map.setPaintProperty(
      FARMS_FILL_ID,
      'fill-opacity',
      selectionFillOpacity(selectedCrops, allCrops, coloured),
    );
    map.setPaintProperty(
      FARMS_OUTLINE_ID,
      'line-width',
      selectionLineWidth(selectedCrops, allCrops, coloured),
    );
    map.setPaintProperty(FARMS_OUTLINE_ID, 'line-color', coloured ? DARK_OUTLINE : GREY_OUTLINE);
  } catch {
    // Layers may not be installed yet; applyData re-runs once they are.
  }
}

const PAGE_ANIMATIONS = `
@keyframes ml-fade-up{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:translateY(0)}}
@keyframes ml-slide-in{from{opacity:0;transform:translateX(-14px)}to{opacity:1;transform:translateX(0)}}
.ml-fade-up{animation:ml-fade-up .45s cubic-bezier(.22,1,.36,1) both}
.ml-slide-in{animation:ml-slide-in .5s cubic-bezier(.22,1,.36,1) both}
@media (prefers-reduced-motion: reduce){.ml-fade-up,.ml-slide-in{animation:none}}
`;

const EMPTY_COLLECTION = { type: 'FeatureCollection', features: [] };

type GeoJsonData = Parameters<GeoJSONSource['setData']>[0];

function toMapData(data: unknown): GeoJsonData {
  return data as GeoJsonData;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isGeoJsonSource = (source: unknown): source is GeoJSONSource =>
  typeof source === 'object' &&
  source !== null &&
  'type' in source &&
  source.type === 'geojson' &&
  'setData' in source;

function pct(value: number): string {
  return `${String(Math.round(value * 100))}%`;
}

function stringProp(props: Record<string, unknown>, key: string): string | undefined {
  const value = props[key];
  if (typeof value === 'string' && value !== '') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

function numberProp(props: Record<string, unknown>, key: string): number | undefined {
  const value = props[key];
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

/**
 * The map-creation outcome, held outside React like the main map's controller:
 * creation fails inside an effect, and the failure is published to subscribers
 * instead of calling setState synchronously in that effect.
 */
interface MapErrorStore {
  fail(message: string): void;
  // Property signatures (not methods): they are handed to useSyncExternalStore unbound.
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => string | null;
}

function createMapErrorStore(): MapErrorStore {
  const listeners = new Set<() => void>();
  let message: string | null = null;
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => message,
    fail(next) {
      if (message === next) return;
      message = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

interface Bbox {
  readonly minLng: number;
  readonly minLat: number;
  readonly maxLng: number;
  readonly maxLat: number;
}

/** Bounds of every position in every feature geometry, or null when there are none. */
function bboxOf(collection: FarmCollection): Bbox | null {
  let bbox: Bbox | null = null;
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      const first: unknown = node[0];
      const second: unknown = node[1];
      if (
        typeof first === 'number' &&
        typeof second === 'number' &&
        Number.isFinite(first) &&
        Number.isFinite(second)
      ) {
        bbox =
          bbox === null
            ? { minLng: first, minLat: second, maxLng: first, maxLat: second }
            : {
                minLng: Math.min(bbox.minLng, first),
                minLat: Math.min(bbox.minLat, second),
                maxLng: Math.max(bbox.maxLng, first),
                maxLat: Math.max(bbox.maxLat, second),
              };
        return;
      }
      for (const item of node) visit(item);
      return;
    }
    if (isRecord(node)) {
      for (const value of Object.values(node)) visit(value);
    }
  };
  for (const feature of collection.features) {
    const geometry: unknown = feature.geometry;
    if (geometry !== undefined) visit(geometry);
  }
  return bbox;
}

type InputMode = 'farms' | 'aoi';

export interface MlClustersPageProps {
  /** Pins the page to one input mode and hides the mode toggle. Undefined keeps the toggle. */
  readonly lockedMode?: InputMode;
}

/**
 * Standalone multi-farm crop identification: load the bundled Dhandhuka farms
 * (or upload a GeoJSON of farms), run the cluster identification, and see each
 * farm coloured by its OWN predicted crop, with a legend grouped by own crop:
 * one row per crop (checkbox, crop colour and farm count), with no cluster
 * membership shown in the legend.
 * In AOI mode (lockedMode="aoi") a single big polygon is uploaded instead:
 * field boundaries are delineated from satellite imagery, then identified.
 */
export function MlClustersPage({ lockedMode }: MlClustersPageProps = {}) {
  const fileInputId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const farmsRef = useRef<FarmCollection | null>(null);
  const resultRef = useRef<MlClusterResult | null>(null);
  const selectionRef = useRef<ReadonlySet<string>>(new Set());
  const popupRef = useRef<Popup | null>(null);
  const mapImageSeqRef = useRef(0);

  const [farms, setFarms] = useState<FarmCollection | null>(null);
  const [result, setResult] = useState<MlClusterResult | null>(null);
  const [mapImage, setMapImage] = useState<string | null>(null);
  const [loadingSample, setLoadingSample] = useState(false);
  const [running, setRunning] = useState(false);
  const [pdfMode, setPdfMode] = useState<'instant' | 'heatmaps' | null>(null);
  const [mode, setMode] = useState<InputMode>(lockedMode ?? 'farms');
  const isAoiMode = (lockedMode ?? mode) === 'aoi';
  const [farmLimit, setFarmLimit] = useState<string>('all');
  const [targetFieldHa, setTargetFieldHa] = useState<string>('1');
  const [fullModel, setFullModel] = useState(false);
  const [selectedCrops, setSelectedCrops] = useState<ReadonlySet<string>>(new Set());
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mapErrorStore] = useState(createMapErrorStore);
  const mapError = useSyncExternalStore(mapErrorStore.subscribe, mapErrorStore.getSnapshot);

  /** Puts the latest farms (grey) or clustered result (coloured) on the map and frames it. */
  const applyData = useCallback((map: MapLibreMap): void => {
    const source: unknown = map.getSource(FARMS_SOURCE_ID);
    if (!isGeoJsonSource(source)) return;
    const currentResult = resultRef.current;
    const data = currentResult?.geojson ?? farmsRef.current;
    if (data === null) {
      void source.setData(toMapData(EMPTY_COLLECTION));
      return;
    }
    void source.setData(toMapData(data));
    applySelectionPaint(
      map,
      currentResult !== null,
      selectionRef.current,
      allCropsOf(currentResult),
    );
    const bbox = bboxOf(data);
    if (bbox !== null) {
      map.fitBounds(
        [
          [bbox.minLng, bbox.minLat],
          [bbox.maxLng, bbox.maxLat],
        ],
        { padding: 24, maxZoom: 18 },
      );
    }
  }, []);

  /** Drops any captured map image and invalidates a capture still pending. */
  const clearMapImage = useCallback((): void => {
    mapImageSeqRef.current += 1;
    setMapImage(null);
  }, []);

  /**
   * Captures the rendered map as a PNG data URL for the PDF report: waits
   * for the map to go idle (with a 1500ms fallback), then reads the canvas.
   * A capture superseded by a clear/new capture is discarded.
   */
  const captureMap = useCallback((): void => {
    const map = mapRef.current;
    if (map === null) return;
    const seq = mapImageSeqRef.current + 1;
    mapImageSeqRef.current = seq;
    let settled = false;
    let timer = 0;
    const captureNow = (): void => {
      if (settled || mapImageSeqRef.current !== seq || mapRef.current !== map) return;
      settled = true;
      window.clearTimeout(timer);
      try {
        setMapImage(map.getCanvas().toDataURL('image/png'));
      } catch {
        setMapImage(null);
      }
    };
    const onIdle = (): void => {
      captureNow();
    };
    timer = window.setTimeout(() => {
      map.off('idle', onIdle);
      captureNow();
    }, 1500);
    map.once('idle', onIdle);
  }, []);

  const onFarmClick = useCallback((event: MapLayerMouseEvent): void => {
    const map = mapRef.current;
    const feature = event.features?.[0];
    if (map === null || feature === undefined) return;
    const rawProps: unknown = feature.properties;
    const props = isRecord(rawProps) ? rawProps : {};
    const farmId = stringProp(props, 'farm_id') ?? stringProp(props, 'field_id');
    const prediction =
      farmId === undefined
        ? undefined
        : resultRef.current?.predictions.find((entry) => entry.field_id === farmId);
    const farmIdText = farmId ?? prediction?.field_id ?? '—';
    const clusterText =
      stringProp(props, 'cluster') ?? stringProp(props, 'cluster_id') ?? prediction?.cluster ?? '—';
    const cropText =
      stringProp(props, 'crop') ??
      stringProp(props, 'predicted') ??
      stringProp(props, 'clusterCrop') ??
      prediction?.predicted ??
      prediction?.clusterCrop ??
      '—';
    const confidence = numberProp(props, 'confidence') ?? prediction?.confidence;
    const confidenceText = confidence === undefined ? '—' : pct(confidence);
    const clusterCrop = stringProp(props, 'clusterCrop') ?? prediction?.clusterCrop ?? cropText;
    const mixed = clusterCrop !== cropText && prediction !== undefined;
    const html =
      `<div>` +
      `<p><strong>Farm ${escapeHtml(farmIdText)}</strong></p>` +
      `<p>Cluster ${escapeHtml(clusterText)} — ${escapeHtml(clusterCrop)}</p>` +
      `<p>This farm: ${escapeHtml(cropText)} (${escapeHtml(confidenceText)})</p>` +
      (mixed ? `<p><em>Individual call differs from its cluster.</em></p>` : '') +
      `</div>`;
    popupRef.current?.remove();
    popupRef.current = new Popup({ closeButton: true })
      .setLngLat(event.lngLat)
      .setHTML(html)
      .addTo(map);
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (container === null) return undefined;
    let map: MapLibreMap;
    try {
      try {
        setWorkerUrl(workerUrl);
      } catch {
        // The default worker loading still applies.
      }
      map = new MapLibreMap({
        container,
        style: {
          version: 8,
          sources: {
            [BASEMAP_ID]: {
              type: 'raster',
              tiles: [ESRI_IMAGERY_URL],
              tileSize: 256,
              maxzoom: ESRI_MAX_ZOOM,
              attribution: ESRI_ATTRIBUTION,
            },
          },
          layers: [{ id: BASEMAP_ID, type: 'raster', source: BASEMAP_ID }],
        },
        center: DEFAULT_CENTER,
        zoom: DEFAULT_ZOOM,
        // Kept so the canvas can be captured as a PNG for the PDF report.
        // (MapLibre v6 takes WebGL context attributes nested like this.)
        canvasContextAttributes: { preserveDrawingBuffer: true },
        attributionControl: { compact: true },
        dragRotate: false,
        maxPitch: 0,
      });
    } catch {
      mapErrorStore.fail(
        'The map could not be loaded because WebGL is unavailable in this browser. ' +
          'Try a recent Chrome, Edge, Firefox or Safari.',
      );
      return undefined;
    }
    mapRef.current = map;
    try {
      map.addControl(new NavigationControl({ showCompass: false }), 'top-right');
    } catch {
      // Zoom controls are a nicety; the map works without them.
    }

    let installed = false;
    const install = (): void => {
      if (installed) return;
      if (map.getSource(FARMS_SOURCE_ID) === undefined) {
        map.addSource(FARMS_SOURCE_ID, {
          type: 'geojson',
          data: toMapData(EMPTY_COLLECTION),
        });
      }
      if (map.getLayer(FARMS_FILL_ID) === undefined) {
        map.addLayer({
          id: FARMS_FILL_ID,
          type: 'fill',
          source: FARMS_SOURCE_ID,
          paint: { 'fill-color': GREY_FILL, 'fill-opacity': 0.18 },
        });
      }
      // Halo under the coloured outline so every farm boundary stays visible
      // when the map is zoomed out. Static white: also covers grey pre-run farms.
      if (map.getLayer(FARMS_HALO_ID) === undefined) {
        map.addLayer({
          id: FARMS_HALO_ID,
          type: 'line',
          source: FARMS_SOURCE_ID,
          paint: { 'line-color': '#ffffff', 'line-opacity': 0.55, 'line-width': 4.2 },
        });
      }
      if (map.getLayer(FARMS_OUTLINE_ID) === undefined) {
        map.addLayer({
          id: FARMS_OUTLINE_ID,
          type: 'line',
          source: FARMS_SOURCE_ID,
          paint: { 'line-color': GREY_OUTLINE, 'line-width': 2.2, 'line-opacity': 0.95 },
        });
      }
      try {
        map.setPaintProperty(FARMS_FILL_ID, 'fill-opacity-transition', { duration: 450 });
        map.setPaintProperty(FARMS_OUTLINE_ID, 'line-width-transition', { duration: 350 });
      } catch {
        // Transitions are a nicety; selection still applies instantly without them.
      }
      map.on('click', FARMS_FILL_ID, onFarmClick);
      installed = true;
      applyData(map);
    };
    map.on('load', () => {
      try {
        install();
      } catch {
        mapErrorStore.fail('The map could not be loaded. Please reload the page and try again.');
      }
    });
    try {
      install();
    } catch {
      // The style is still loading; the load handler above installs then.
    }

    return () => {
      map.remove();
      if (mapRef.current === map) mapRef.current = null;
    };
  }, [applyData, mapErrorStore, onFarmClick]);

  useEffect(() => {
    const map = mapRef.current;
    if (map !== null) applyData(map);
  }, [applyData, farms, result]);

  useEffect(() => {
    selectionRef.current = selectedCrops;
    const map = mapRef.current;
    if (map !== null) {
      applySelectionPaint(
        map,
        resultRef.current !== null,
        selectedCrops,
        allCropsOf(resultRef.current),
      );
    }
  }, [selectedCrops]);

  // Capture after the coloured result (and any later highlight change) renders.
  useEffect(() => {
    if (result !== null) captureMap();
  }, [captureMap, result, selectedCrops]);

  const loadSampleFarms = async (): Promise<void> => {
    setError(null);
    setStatus(null);
    setLoadingSample(true);
    try {
      const collection = await endpoints.mlSampleFarms();
      farmsRef.current = collection;
      resultRef.current = null;
      selectionRef.current = new Set();
      setSelectedCrops(new Set());
      setFarms(collection);
      setResult(null);
      clearMapImage();
      setStatus(
        `Loaded ${String(collection.features.length)} farms. Run identification to colour them by crop.`,
      );
    } catch (err) {
      setError(
        isApiError(err)
          ? userMessage(err)
          : 'The sample farms could not be loaded. Please try again.',
      );
    } finally {
      setLoadingSample(false);
    }
  };

  const handleFile = async (file: File): Promise<void> => {
    setError(null);
    setStatus(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.text()) as unknown;
    } catch {
      setError(
        "That file could not be read because it isn't valid JSON. Export your farms again as GeoJSON and try once more.",
      );
      return;
    }
    const validation = farmCollectionSchema.safeParse(parsed);
    if (!validation.success) {
      setError('That file is not a GeoJSON FeatureCollection of farm polygons.');
      return;
    }
    farmsRef.current = validation.data;
    resultRef.current = null;
    selectionRef.current = new Set();
    setSelectedCrops(new Set());
    setFarms(validation.data);
    setResult(null);
    clearMapImage();
    setStatus(
      isAoiMode
        ? `Loaded AOI polygon from ${file.name}. Delineate field boundaries and identify crops to colour them.`
        : `Loaded ${String(validation.data.features.length)} farms from ${file.name}. Run identification to colour them by crop.`,
    );
  };

  const onFileChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file !== undefined) void handleFile(file);
  };

  const runIdentification = async (): Promise<void> => {
    const loaded = farmsRef.current;
    if (loaded === null) return;
    const limit = farmLimit === 'all' ? null : Number(farmLimit);
    // Stride-sample evenly across all farms so previews cover the whole area.
    // AOI mode sends the whole polygon as-is: boundaries are delineated server-side.
    const toIdentify = isAoiMode ? loaded : strideSampleFeatures(loaded, limit);
    clearMapImage();
    setError(null);
    setStatus(
      isAoiMode
        ? 'Delineating farm boundaries from peak+dry season satellite imagery, then identifying crops… large areas can take several minutes.'
        : `Extracting satellite signatures for ${String(toIdentify.features.length)} farms ` +
            `from Earth Engine (Sep 2025 – Apr 2026)… large areas can take a few minutes.`,
    );
    setRunning(true);
    try {
      const identified = isAoiMode
        ? await endpoints.mlDelineate(toIdentify, {
            targetFieldHa: Number(targetFieldHa),
            includePixels: fullModel,
          })
        : await endpoints.mlCluster(toIdentify, { includePixels: fullModel });
      resultRef.current = identified;
      const allCrops = new Set(allCropsOf(identified));
      selectionRef.current = allCrops;
      setSelectedCrops(allCrops);
      setResult(identified);
      setStatus(
        `Identification complete: ${String(identified.predictions.length)} farms coloured by predicted crop.`,
      );
    } catch (err) {
      // Authored ML messages (structured server detail) are safe and actionable
      // here — e.g. an unfinished season or Earth Engine being unavailable —
      // unlike raw 5xx text, which stays hidden via `userMessage` elsewhere.
      setError(
        isApiError(err)
          ? err.kind === 'server' &&
            err.detail.trim() !== '' &&
            err.detail !== 'Internal Server Error'
            ? err.detail
            : userMessage(err)
          : 'Crop identification failed. Please try again in a moment.',
      );
    } finally {
      setRunning(false);
    }
  };

  const downloadGeojson = (): void => {
    if (result === null) return;
    try {
      downloadText(
        JSON.stringify(result.geojson, null, 2),
        'farmland-ml-clusters.geojson',
        'application/geo+json',
      );
      setError(null);
      setStatus('Coloured GeoJSON downloaded.');
    } catch {
      setError('The coloured GeoJSON could not be downloaded. Please try again.');
    }
  };

  /**
   * Downloads the ML PDF from the already-processed `result` — identification
   * is never re-run. The instant variant (`includeHeatmaps: false`) only asks
   * the server to render the processed result, so it downloads immediately;
   * the heatmap variant additionally (re)generates per-index heatmap pages
   * from the latest completed-season imagery (server-cached per AOI+season).
   */
  const downloadPdfReport = async (includeHeatmaps: boolean): Promise<void> => {
    if (result === null || pdfMode !== null) return;
    setPdfMode(includeHeatmaps ? 'heatmaps' : 'instant');
    const controller = new AbortController();
    const timer = window.setTimeout(
      () => {
        controller.abort();
      },
      includeHeatmaps ? 600_000 : 120_000,
    );
    try {
      const token = session.getToken();
      const response = await fetch('/api/v1/ml/report-pdf', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token ?? ''}`,
        },
        body: JSON.stringify({
          result,
          mapImage,
          geojson: result.geojson,
          includeHeatmaps,
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        let message = 'The PDF report could not be downloaded. Please try again.';
        try {
          const body: unknown = await response.clone().json();
          if (typeof body === 'object' && body !== null && 'detail' in body) {
            const detail: unknown = body.detail;
            if (typeof detail === 'object' && detail !== null && 'message' in detail) {
              const authored: unknown = detail.message;
              if (typeof authored === 'string' && authored !== '') message = authored;
            } else if (typeof detail === 'string' && detail !== '') {
              message = detail;
            }
          }
        } catch {
          // Non-JSON error body: keep the generic line.
        }
        setError(message);
        return;
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      try {
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = 'farmland-ml-report.pdf';
        anchor.click();
      } finally {
        URL.revokeObjectURL(url);
      }
      setError(null);
      setStatus(
        includeHeatmaps ? 'PDF report downloaded (with index heatmaps).' : 'ML report downloaded.',
      );
    } catch {
      setError('The PDF report could not be downloaded. Please try again.');
    } finally {
      window.clearTimeout(timer);
      setPdfMode(null);
    }
  };

  const ownCropGroups = useMemo(
    () => (result === null ? [] : groupPredictionsByCrop(result.predictions)),
    [result],
  );
  const allCrops = useMemo(() => ownCropGroups.map((group) => group.crop), [ownCropGroups]);
  const allSelected = isAllSelected(selectedCrops, allCrops);
  const someSelected = allCrops.some((crop) => selectedCrops.has(crop));

  return (
    <main className="flex w-full flex-col bg-gradient-to-br from-emerald-500/10 via-transparent to-teal-500/10 lg:h-screen lg:flex-row lg:overflow-hidden">
      <style>{PAGE_ANIMATIONS}</style>
      <section
        aria-label="Crop identification controls and crops"
        className="ml-fade-up border-emerald-500/25 bg-surface/80 flex w-full shrink-0 flex-col gap-4 border-b p-4 backdrop-blur sm:p-5 lg:h-full lg:w-[360px] lg:overflow-y-auto lg:border-r lg:border-b-0"
      >
        <header className="flex flex-col items-start gap-2 rounded-2xl bg-gradient-to-r from-emerald-700 via-green-600 to-teal-500 px-4 py-4 text-white shadow-sm">
          <h1 className="text-2xl font-bold">
            {isAoiMode
              ? 'Delineate fields — crop identification'
              : 'Crop identification — farm clusters'}
          </h1>
          <p className="inline-flex items-center rounded-full bg-white/20 px-3 py-1 text-sm font-medium">
            Latest complete Rabi · 1 Sep 2025 – 30 Apr 2026
          </p>
        </header>

        <div className="flex flex-col gap-3">
          {lockedMode === undefined ? (
            <fieldset className="flex flex-col gap-1.5">
              <legend className="text-fg text-sm font-medium">Input type</legend>
              <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
                <input
                  type="radio"
                  name="ml-input-mode"
                  value="farms"
                  checked={mode === 'farms'}
                  disabled={running}
                  onChange={() => {
                    setMode('farms');
                  }}
                  className="accent-emerald-600 size-[18px] shrink-0"
                />
                Farms GeoJSON
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
                <input
                  type="radio"
                  name="ml-input-mode"
                  value="aoi"
                  checked={mode === 'aoi'}
                  disabled={running}
                  onChange={() => {
                    setMode('aoi');
                  }}
                  className="accent-emerald-600 size-[18px] shrink-0"
                />
                AOI polygon
              </label>
            </fieldset>
          ) : null}
          {!isAoiMode ? (
            <Button
              variant="secondary"
              size="md"
              className="w-full"
              loading={loadingSample}
              disabled={running}
              onClick={() => {
                void loadSampleFarms();
              }}
            >
              {loadingSample ? 'Loading farms…' : 'Load Dhandhuka farms (451)'}
            </Button>
          ) : null}
          <label
            htmlFor={fileInputId}
            className="has-[:focus-visible]:outline-ring inline-flex min-h-9 w-full cursor-pointer items-center justify-center rounded-control border border-border-strong bg-surface px-3 text-sm font-medium text-fg hover:bg-surface-muted has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2"
          >
            {isAoiMode ? 'Upload AOI polygon GeoJSON' : 'Upload farms GeoJSON'}
            <input
              id={fileInputId}
              type="file"
              accept=".geojson,.json"
              aria-label={isAoiMode ? 'Upload AOI polygon GeoJSON' : 'Upload farms GeoJSON'}
              className="sr-only"
              onChange={onFileChange}
            />
          </label>
          {isAoiMode ? (
            <label className="text-fg flex flex-col gap-1.5 text-sm font-medium">
              Typical field size
              <select
                aria-label="Typical field size"
                value={targetFieldHa}
                disabled={running}
                onChange={(event) => {
                  setTargetFieldHa(event.target.value);
                }}
                className="border-border-strong bg-surface text-fg min-h-9 w-full rounded-control border px-2 text-sm"
              >
                <option value="0.5">0.5 ha</option>
                <option value="1">1 ha</option>
                <option value="2">2 ha</option>
              </select>
            </label>
          ) : (
            <label className="text-fg flex flex-col gap-1.5 text-sm font-medium">
              Farms to check
              <select
                aria-label="Farms to check"
                value={farmLimit}
                disabled={running}
                onChange={(event) => {
                  setFarmLimit(event.target.value);
                }}
                className="border-border-strong bg-surface text-fg min-h-9 w-full rounded-control border px-2 text-sm"
              >
                <option value="50">50 evenly sampled — quick preview</option>
                <option value="100">100 evenly sampled</option>
                <option value="all">All farms</option>
              </select>
            </label>
          )}
          <label className="flex cursor-pointer items-start gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={fullModel}
              disabled={running}
              aria-label="Use full model (slower)"
              onChange={(event) => {
                setFullModel(event.target.checked);
              }}
              className="accent-emerald-600 mt-0.5 size-[18px] shrink-0"
            />
            <span className="flex flex-col">
              <span>Use full model (slower)</span>
              <span className="text-fg-muted text-xs font-normal">
                Full model takes longer on large areas
              </span>
            </span>
          </label>
          <Button
            variant="primary"
            size="md"
            className="w-full"
            loading={running}
            disabled={farms === null || loadingSample}
            onClick={() => {
              void runIdentification();
            }}
          >
            {running
              ? 'Identifying crops… (this can take a few minutes)'
              : isAoiMode
                ? 'Delineate + identify crops'
                : 'Run identification'}
          </Button>
          {isAoiMode ? (
            <p className="text-fg-muted text-sm">
              One big polygon up to 2,000 ha. Boundaries are detected from peak+dry season satellite
              imagery — check highlighted borders on the map.
            </p>
          ) : (
            <p className="text-fg-muted text-sm">
              Tip: for a quick check choose “50 evenly sampled” — previews sample evenly across all
              farms, so they cover the whole area. Running all 451 farms takes about 2 minutes (the
              server caches the result, so a second run is instant).
            </p>
          )}
          <Button
            variant="secondary"
            size="md"
            className="w-full"
            disabled={result === null}
            onClick={downloadGeojson}
          >
            Download colored GeoJSON
          </Button>
          <Button
            variant="secondary"
            size="md"
            className="w-full"
            disabled={result === null}
            loading={pdfMode === 'instant'}
            onClick={() => {
              void downloadPdfReport(false);
            }}
          >
            {pdfMode === 'instant' ? 'Preparing ML report…' : 'Download ML report (PDF)'}
          </Button>
          <Button
            variant="secondary"
            size="md"
            className="w-full"
            disabled={result === null}
            loading={pdfMode === 'heatmaps'}
            onClick={() => {
              void downloadPdfReport(true);
            }}
          >
            {pdfMode === 'heatmaps'
              ? 'Preparing PDF report… (heatmaps can take a few minutes)'
              : 'Download PDF report (with heatmaps)'}
          </Button>
          <p className="text-fg-muted text-xs">
            “Download ML report” renders instantly from the processed result above — nothing is
            re-delineated or re-identified.
          </p>
        </div>

        {error !== null ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : status !== null ? (
          <p role="status" className="text-sm text-fg-muted">
            {status}
          </p>
        ) : null}
        {mapError !== null ? (
          <p role="alert" className="text-sm text-danger">
            {mapError}
          </p>
        ) : null}

        {result !== null ? (
          <div className="flex flex-wrap gap-2" aria-label="Identification summary">
            <span className="ml-fade-up inline-flex items-center rounded-full bg-gradient-to-r from-emerald-600 to-teal-500 px-3 py-1 text-sm font-medium text-white shadow-sm">
              {`${String(result.predictions.length)} farms identified`}
            </span>
            <span
              className="ml-fade-up inline-flex items-center rounded-full bg-gradient-to-r from-teal-600 to-cyan-500 px-3 py-1 text-sm font-medium text-white shadow-sm"
              style={{ animationDelay: '60ms' }}
            >
              {`${String(result.clusters.length)} clusters`}
            </span>
            <span
              className="ml-fade-up inline-flex items-center rounded-full bg-gradient-to-r from-lime-600 to-green-500 px-3 py-1 text-sm font-medium text-white shadow-sm"
              style={{ animationDelay: '120ms' }}
            >
              {`${String(ownCropGroups.length)} crops identified`}
            </span>
          </div>
        ) : null}

        <div className="flex flex-col gap-2">
          <h2 className="text-base font-semibold">Crops to highlight</h2>
          <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={allSelected}
              disabled={result === null || allCrops.length === 0}
              ref={(element) => {
                if (element !== null) element.indeterminate = someSelected && !allSelected;
              }}
              onChange={() => {
                const next = toggleAllCrops(selectedCrops, allCrops);
                selectionRef.current = next;
                setSelectedCrops(next);
              }}
              className="accent-emerald-600 size-[18px] shrink-0"
            />
            Select all
          </label>
          {result === null ? (
            <p className="text-sm text-fg-muted">
              {isAoiMode
                ? 'Upload an AOI polygon and delineate + identify crops to colour each field by its predicted crop.'
                : 'Load farms and run identification to colour each farm by its predicted crop.'}
            </p>
          ) : (
            <>
              <ul className="flex flex-col gap-3">
                {ownCropGroups.map((group, groupIndex) => (
                  <li
                    key={group.crop}
                    className="ml-fade-up"
                    style={{ animationDelay: `${String(groupIndex * 60)}ms` }}
                  >
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={selectedCrops.has(group.crop)}
                        onChange={() => {
                          const next = toggleCrop(selectedCrops, group.crop);
                          selectionRef.current = next;
                          setSelectedCrops(next);
                        }}
                        aria-label={`Highlight ${group.crop} farms`}
                        className="accent-emerald-600 size-[18px] shrink-0"
                      />
                      <span className="min-w-0 flex-1 text-sm">
                        <span className="font-bold">{group.crop}</span>
                        <span className="text-fg-muted">{` — ${String(group.farms)} farms`}</span>
                      </span>
                      <span
                        aria-hidden="true"
                        className="ring-surface inline-block size-3.5 shrink-0 rounded-full ring-2"
                        style={{
                          backgroundColor:
                            group.cropColor === null || group.cropColor === ''
                              ? FALLBACK_COLOR
                              : group.cropColor,
                        }}
                      />
                    </label>
                  </li>
                ))}
              </ul>
              <p className="text-fg-muted text-xs">
                Uncheck a crop to dim its farms on the map; check it again to highlight them.
              </p>
            </>
          )}
        </div>
      </section>

      <div className="ml-fade-up ring-emerald-500/25 relative min-h-[60vh] w-full flex-1 overflow-hidden shadow-xl ring-1 lg:min-h-0">
        <div ref={containerRef} className="h-full w-full" />
      </div>
    </main>
  );
}
