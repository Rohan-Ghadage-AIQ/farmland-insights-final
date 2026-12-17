import { LAYER_IDS } from './layers';

/**
 * Picture layers (true colour, enhanced true colour, terrain): small PNGs the API returns with
 * their map bounds. They are drawn as MapLibre image sources with a raster layer each, above the
 * basemap and below the grid. Pure helpers only; `PictureOverlay` connects them to the map.
 */

export type PictureLayerId = 'rgb' | 'rgb_enhanced' | 'dem';

/** The order the layer panel lists them in, which is also the order they are drawn (bottom first). */
export const PICTURE_LAYER_IDS: readonly PictureLayerId[] = ['rgb', 'rgb_enhanced', 'dem'];

export const PICTURE_LABELS: Readonly<Record<PictureLayerId, string>> = {
  rgb: 'True colour',
  rgb_enhanced: 'Enhanced true colour',
  dem: 'Terrain (DEM)',
};

/** One plain-English line per picture, for the "?" help in the layer panel. */
export const PICTURE_HELP: Readonly<Record<PictureLayerId, string>> = {
  rgb: 'A photo-like picture of your field from space, in natural colours.',
  rgb_enhanced: 'The same picture with more contrast, so green crops and bare soil stand out.',
  dem: 'How high or low the ground is. Shows slopes and where water may collect.',
};

/**
 * What the map needs of an API picture. A structural type so both the validated API output and
 * the generated schema type fit.
 */
export interface PictureLayer {
  readonly id: PictureLayerId;
  readonly date?: string | null | undefined;
  /** `[west, south, east, north]` in longitude/latitude. */
  readonly bounds: readonly [number, number, number, number];
  /** The PNG file, base64 encoded, without a `data:` prefix. */
  readonly png_base64: string;
  readonly legend_min?: number | null | undefined;
  readonly legend_max?: number | null | undefined;
  readonly legend_unit?: string | null | undefined;
  readonly description?: string | null | undefined;
}

/** "2026-11-24" as "24 Nov 2026"; anything that is not a date is returned unchanged. */
export function formatPictureDate(date: string | null | undefined): string | null {
  if (date === null || date === undefined || date === '') return null;
  const parsed = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return date;
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(parsed);
}

export type PictureVisibility = Readonly<Record<PictureLayerId, boolean>>;

/** Nothing is forced on: the farmer chooses which picture to look at. */
export const NO_PICTURES_VISIBLE: PictureVisibility = {
  rgb: false,
  rgb_enhanced: false,
  dem: false,
};

export const DEFAULT_PICTURE_OPACITY = 1;
export const MIN_PICTURE_OPACITY = 0.2;

export function clampPictureOpacity(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_PICTURE_OPACITY;
  return Math.min(1, Math.max(MIN_PICTURE_OPACITY, value));
}

/** The first grid layer: pictures are inserted below it, so the grid always draws on top. */
export const PICTURE_BEFORE_LAYER_ID = LAYER_IDS.gridNoData;

/** Source and layer share one id, e.g. `picture-rgb`. */
export const pictureLayerId = (id: PictureLayerId): string => `picture-${id}`;

/** The four corners in the order MapLibre expects: top-left, top-right, bottom-right, bottom-left. */
export type ImageCoordinates = [
  [number, number],
  [number, number],
  [number, number],
  [number, number],
];

export function boundsToCoordinates([west, south, east, north]: readonly [
  number,
  number,
  number,
  number,
]): ImageCoordinates {
  return [
    [west, north],
    [east, north],
    [east, south],
    [west, south],
  ];
}

export const pictureUrl = (layer: PictureLayer): string =>
  `data:image/png;base64,${layer.png_base64}`;

export interface PictureLegendModel {
  readonly title: string;
  readonly min: string;
  readonly max: string;
  readonly unit: string | null;
  readonly description: string | null;
  /** When the picture was taken, for example "24 Nov 2026"; null when the API gave no date. */
  readonly date: string | null;
}

const legendNumber = (value: number): string =>
  new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(value);

/** The terrain picture's key, from its legend range; other pictures are photographs and have none. */
export function buildPictureLegend(layer: PictureLayer): PictureLegendModel | null {
  if (layer.id !== 'dem') return null;
  const { legend_min: min, legend_max: max } = layer;
  if (min === null || min === undefined || max === null || max === undefined) return null;
  return {
    title: PICTURE_LABELS.dem,
    min: legendNumber(min),
    max: legendNumber(max),
    unit: layer.legend_unit ?? null,
    description: layer.description ?? null,
    date: formatPictureDate(layer.date),
  };
}
