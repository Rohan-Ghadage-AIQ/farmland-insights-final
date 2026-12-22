import type { FarmFeatureCollection, GridAnalysisFeature } from '@/domain';

/**
 * Draws the farm's grid cells as an inline SVG, each filled by its value. Coordinates are projected
 * with a simple equirectangular scale (longitude shrunk by cos(latitude)), which is exact enough for
 * a field a few kilometres across. Only numbers and fixed colours reach the markup.
 */

type Position = readonly number[];
type Ring = readonly Position[];
type CellGeometry = GridAnalysisFeature['geometry'];

export const MAP_WIDTH = 360;
export const MAP_HEIGHT = 260;
const WIDTH = MAP_WIDTH;
const HEIGHT = MAP_HEIGHT;
const PAD = 14;
/** Above this many cells the thin white cell borders are dropped to keep the file small. */
const BORDER_CELL_LIMIT = 2500;
export const NO_DATA_FILL = '#d5dfdf';

function polygonsOf(geometry: CellGeometry): readonly (readonly Ring[])[] {
  return geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
}

interface Projection {
  readonly project: (position: Position) => readonly [number, number];
}

function boundsOf(rings: Iterable<Ring>): [number, number, number, number] | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const ring of rings) {
    for (const [x, y] of ring) {
      if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y))
        continue;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  return minX <= maxX && minY <= maxY ? [minX, minY, maxX, maxY] : null;
}

function* allRings(
  cells: readonly GridAnalysisFeature[],
  farm: FarmFeatureCollection | null | undefined,
): Generator<Ring> {
  for (const feature of farm?.features ?? []) {
    for (const polygon of polygonsOf(feature.geometry)) yield* polygon;
  }
  for (const cell of cells) {
    for (const polygon of polygonsOf(cell.geometry)) yield* polygon;
  }
}

function northArrow(): string {
  return (
    `<g transform="translate(${String(WIDTH - 22)} 16)" aria-hidden="true">` +
    '<path d="M0 -10L5 4L0 1L-5 4Z" fill="#0e2a30"/>' +
    '<text x="0" y="16" text-anchor="middle" font-size="9" font-weight="700" fill="#0e2a30">N</text></g>'
  );
}

function projectionFor(bounds: [number, number, number, number]): Projection {
  const [minX, minY, maxX, maxY] = bounds;
  const midLat = ((minY + maxY) / 2) * (Math.PI / 180);
  const xScale = Math.max(Math.cos(midLat), 0.01);
  const spanX = Math.max((maxX - minX) * xScale, 1e-12);
  const spanY = Math.max(maxY - minY, 1e-12);
  const scale = Math.min((WIDTH - 2 * PAD) / spanX, (HEIGHT - 2 * PAD) / spanY);
  const offsetX = (WIDTH - spanX * scale) / 2;
  const offsetY = (HEIGHT - spanY * scale) / 2;
  return {
    project: ([x = 0, y = 0]) => [
      offsetX + (x - minX) * xScale * scale,
      offsetY + (maxY - y) * scale,
    ],
  };
}

const fmt = (value: number): string => (Math.round(value * 10) / 10).toString();

function pathOf(polygons: readonly (readonly Ring[])[], projection: Projection): string {
  let d = '';
  for (const polygon of polygons) {
    for (const ring of polygon) {
      ring.forEach((position, index) => {
        const [x, y] = projection.project(position);
        d += `${index === 0 ? 'M' : 'L'}${fmt(x)} ${fmt(y)}`;
      });
      d += 'Z';
    }
  }
  return d;
}

/**
 * The projection `fieldMapSvg` draws with for these cells and outline, so a caller can place its own
 * marks on the same map (`[longitude, latitude]` to map units), or null when there is nothing to draw.
 */
export function mapProjector(
  cells: readonly GridAnalysisFeature[],
  farm?: FarmFeatureCollection | null,
): ((longitude: number, latitude: number) => readonly [number, number]) | null {
  const bounds = boundsOf(allRings(cells, farm));
  if (bounds === null) return null;
  const { project } = projectionFor(bounds);
  return (longitude, latitude) => project([longitude, latitude]);
}

export interface FieldMapOptions {
  readonly cells: readonly GridAnalysisFeature[];
  readonly farm?: FarmFeatureCollection | null | undefined;
  /** The fill for a cell; null draws it as "no data". Must return a fixed, trusted colour. */
  readonly fillOf: (cell: GridAnalysisFeature) => string | null;
  /** Accessible description of what the map shows. Must already be HTML-escaped. */
  readonly label: string;
  /** Draw a north arrow (default true). */
  readonly north?: boolean;
}

/** An inline SVG of the field, or null when there is no geometry to draw. */
export function fieldMapSvg({
  cells,
  farm,
  fillOf,
  label,
  north: showNorth = true,
}: FieldMapOptions): string | null {
  const bounds = boundsOf(allRings(cells, farm));
  if (bounds === null) return null;
  const projection = projectionFor(bounds);
  const stroke =
    cells.length <= BORDER_CELL_LIMIT ? ' stroke="#ffffff" stroke-width="0.6"' : ' stroke="none"';

  const cellPaths = cells
    .map((cell) => {
      const fill = fillOf(cell) ?? NO_DATA_FILL;
      return `<path d="${pathOf(polygonsOf(cell.geometry), projection)}" fill="${fill}"${stroke}/>`;
    })
    .join('');
  const outline = (farm?.features ?? [])
    .map(
      (feature) =>
        `<path d="${pathOf(polygonsOf(feature.geometry), projection)}" fill="none" stroke="#0e2a30" stroke-width="1.4" stroke-linejoin="round"/>`,
    )
    .join('');
  const north = !showNorth ? '' : northArrow();
  return (
    `<svg class="field-map" viewBox="0 0 ${String(WIDTH)} ${String(HEIGHT)}" role="img" aria-label="${label}">` +
    `<g fill-rule="evenodd">${cellPaths}</g>${outline}${north}</svg>`
  );
}

// ---------------------------------------------------------------------------------------------
// ML delineated fields
// ---------------------------------------------------------------------------------------------

const HEX_FILL = /^#[0-9A-Fa-f]{3,8}$/;

/** The fill when it is a plain hex colour, else the no-data fill, so loose values cannot inject attributes. */
function safeHexFill(fill: string | null | undefined): string {
  return fill !== null && fill !== undefined && HEX_FILL.test(fill) ? fill : NO_DATA_FILL;
}

/** Escapes plain text for use inside the double-quoted `aria-label` attribute. */
function escapeAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function ringOfLoose(value: unknown): Ring | null {
  if (!isUnknownArray(value) || value.length === 0) return null;
  const ring: Position[] = [];
  for (const position of value) {
    if (!isUnknownArray(position) || position.length < 2) return null;
    const [x, y] = position;
    if (
      typeof x !== 'number' ||
      typeof y !== 'number' ||
      !Number.isFinite(x) ||
      !Number.isFinite(y)
    )
      return null;
    ring.push([x, y]);
  }
  return ring;
}

function polygonOfLoose(value: unknown): readonly Ring[] | null {
  if (!Array.isArray(value)) return null;
  const rings: Ring[] = [];
  for (const ringValue of value) {
    const ring = ringOfLoose(ringValue);
    if (ring !== null) rings.push(ring);
  }
  return rings.length === 0 ? null : rings;
}

/** The polygons of a loose GeoJSON geometry (Polygon/MultiPolygon), or none when unusable. */
function polygonsOfLoose(geometry: unknown): readonly (readonly Ring[])[] {
  if (!isPlainRecord(geometry)) return [];
  const { type, coordinates } = geometry;
  if (type === 'Polygon') {
    const polygon = polygonOfLoose(coordinates);
    return polygon === null ? [] : [polygon];
  }
  if (type === 'MultiPolygon' && Array.isArray(coordinates)) {
    const polygons: (readonly Ring[])[] = [];
    for (const part of coordinates) {
      const polygon = polygonOfLoose(part);
      if (polygon !== null) polygons.push(polygon);
    }
    return polygons;
  }
  return [];
}

/**
 * An inline SVG of ML-delineated fields, each filled by `fillOf` and stroked dark, projected
 * with the same equirectangular fit as `fieldMapSvg`. Geometries are validated before they
 * reach the markup and only plain hex fills are emitted (anything else is the no-data fill),
 * so loose server GeoJSON cannot inject attributes. Optional `outline` features (e.g. the
 * whole farm boundary) are drawn after the field paths with a thick dark stroke, on the same
 * projection: they are folded into the bounds calculation so they always fit inside the map.
 */
export function mlFieldsSvg<F extends { readonly geometry?: unknown }>(
  features: readonly F[],
  fillOf: (feature: F) => string | null,
  /** Accessible description of what the map shows. Must already be HTML-escaped. */
  label: string,
  /** Optional outline features drawn after the field paths, e.g. the whole farm boundary. */
  outline?: readonly F[],
): string | null {
  const parsed = features.flatMap((feature) => {
    const polygons = polygonsOfLoose(feature.geometry);
    return polygons.length === 0 ? [] : [{ feature, polygons }];
  });
  if (parsed.length === 0) return null;
  const parsedOutline = (outline ?? []).flatMap((feature) => {
    const polygons = polygonsOfLoose(feature.geometry);
    return polygons.length === 0 ? [] : [polygons];
  });
  const bounds = boundsOf([
    ...parsed.flatMap((entry) => entry.polygons.flat()),
    ...parsedOutline.flatMap((polygons) => polygons.flat()),
  ]);
  if (bounds === null) return null;
  const projection = projectionFor(bounds);
  const paths = parsed
    .map((entry) => {
      const safeFill = safeHexFill(fillOf(entry.feature));
      return `<path d="${pathOf(entry.polygons, projection)}" fill="${safeFill}" stroke="#0e2a30" stroke-width="0.7" stroke-linejoin="round"/>`;
    })
    .join('');
  const outlinePaths = parsedOutline
    .map(
      (polygons) =>
        `<path d="${pathOf(polygons, projection)}" fill="none" stroke="#0e2a30" stroke-width="2.2" stroke-linejoin="round"/>`,
    )
    .join('');
  const north = northArrow();
  return (
    `<svg class="field-map" viewBox="0 0 ${String(WIDTH)} ${String(HEIGHT)}" role="img" aria-label="${label}">` +
    `<g fill-rule="evenodd">${paths}</g>${outlinePaths}${north}</svg>`
  );
}

// ---------------------------------------------------------------------------------------------
// Crop-type basemap with an analysis overlay (farmer report pages 2-4, and the farm-boundary page)
// ---------------------------------------------------------------------------------------------

export interface CropBaseOverlayOptions<F extends { readonly geometry?: unknown }> {
  /** ML-delineated crop fields drawn underneath everything (loose server GeoJSON, validated here). */
  readonly mlFeatures?: readonly F[] | null | undefined;
  /** Fill for an ML field, e.g. its `cropColor`; only plain hex colours reach the markup. */
  readonly mlFillOf?: ((feature: F) => string | null) | undefined;
  /** Analysis grid cells drawn over the crop basemap. */
  readonly cells?: readonly GridAnalysisFeature[] | null | undefined;
  /** Fill for a cell; only plain hex colours reach the markup (anything else is the no-data fill). */
  readonly cellFillOf?: ((cell: GridAnalysisFeature) => string | null) | undefined;
  /** The whole farm boundary, drawn thick on top of everything so it stays easy to see. */
  readonly farm?: FarmFeatureCollection | null | undefined;
  /**
   * Optional raster basemap (e.g. terrain shading) drawn first, under everything, at
   * `opacity="0.55"`, stretched over `bounds` (`[minLng, minLat, maxLng, maxLat]`). The caller
   * must validate `href` (only trusted URLs such as png data URLs reach here); the helper still
   * attribute-escapes it, and folds the bounds into the projection fit.
   */
  readonly background?: {
    readonly href: string;
    readonly bounds: readonly [number, number, number, number];
  } | null;
  /**
   * Optional projection bounds (`[minLng, minLat, maxLng, maxLat]`). When valid (4 finite,
   * ordered numbers) the projection fits exactly these bounds instead of the union of the
   * background, ML fields, cells and farm outline; the background `<image>` rect is still
   * computed from its full bounds and may extend beyond the viewBox (the SVG clips it).
   * Invalid values are ignored, leaving the union fit unchanged.
   */
  readonly viewBounds?: readonly [number, number, number, number] | null;
  /** Accessible description of what the map shows, as plain text (escaped by this helper). */
  readonly label: string;
  /** Draw a north arrow (default true). */
  readonly north?: boolean;
  /**
   * Extra marks (e.g. zone letters) drawn after the farm outline, on this map's projection:
   * the callback receives a `[longitude, latitude]` projector in map units and returns trusted
   * SVG markup (the caller escapes any text it includes).
   */
  readonly markers?:
    | ((project: (longitude: number, latitude: number) => readonly [number, number]) => string)
    | undefined;
}

/**
 * An inline SVG layering an optional raster basemap under the ML crop-type fields and an
 * analysis map: a `background` raster first, stretched over its bounds at `opacity="0.55"`,
 * then the ML polygons at `fill-opacity="0.35"` in their crop colour, then the grid cells at
 * `fill-opacity="0.8"` in their class colour (white 0.6 cell strokes up to `BORDER_CELL_LIMIT`
 * cells, then none, as in `fieldMapSvg`), then the whole farm boundary as a thick dark outline
 * (`stroke-width="2.2"`) on top of everything, then any marker marks, with a north arrow. The
 * projection fits the union of the background bounds, the ML features, the cells and the farm
 * boundary, so an oversized background (or farm outline, or cell grid) always stays inside the
 * map — unless valid `viewBounds` are given, in which case the projection fits exactly those
 * bounds and the background rect (still computed from the full background bounds) may extend
 * beyond the viewBox, where the SVG clips it. Geometries are validated before they reach the
 * markup and only plain hex fills are emitted; the background `href` is the caller's
 * responsibility (trusted URLs only) and is attribute-escaped here. With no cells and no ML
 * features it draws the farm boundary (over the background, when given) only. Returns null
 * when there is nothing to draw.
 */
export function cropBaseOverlaySvg<F extends { readonly geometry?: unknown }>({
  mlFeatures,
  mlFillOf,
  cells,
  cellFillOf,
  farm,
  background,
  viewBounds,
  label,
  north: showNorth = true,
  markers,
}: CropBaseOverlayOptions<F>): string | null {
  const parsedMl = (mlFeatures ?? []).flatMap((feature) => {
    const polygons = polygonsOfLoose(feature.geometry);
    return polygons.length === 0 ? [] : [{ feature, polygons }];
  });
  const farmPolygons = (farm?.features ?? []).map((feature) => polygonsOf(feature.geometry));
  const cellList = cells ?? [];
  // Only a background with finite, ordered bounds is drawn and folded into the fit.
  const validBackground =
    background !== null &&
    background !== undefined &&
    background.bounds.every((value) => Number.isFinite(value)) &&
    background.bounds[0] <= background.bounds[2] &&
    background.bounds[1] <= background.bounds[3]
      ? background
      : null;
  const backgroundRing: Ring =
    validBackground === null
      ? []
      : [
          [validBackground.bounds[0], validBackground.bounds[1]],
          [validBackground.bounds[2], validBackground.bounds[3]],
        ];
  // A valid viewBounds (4 finite, ordered numbers) replaces the union fit entirely; anything
  // else (null, a short/non-finite array from a loose caller, reversed bounds) is ignored.
  const rawViewBounds = viewBounds as readonly unknown[] | null | undefined;
  let validViewBounds: readonly [number, number, number, number] | null = null;
  if (
    rawViewBounds?.length === 4 &&
    rawViewBounds.every((value) => typeof value === 'number' && Number.isFinite(value))
  ) {
    const [minLng, minLat, maxLng, maxLat] = rawViewBounds;
    if (
      typeof minLng === 'number' &&
      typeof minLat === 'number' &&
      typeof maxLng === 'number' &&
      typeof maxLat === 'number' &&
      minLng <= maxLng &&
      minLat <= maxLat
    ) {
      validViewBounds = [minLng, minLat, maxLng, maxLat];
    }
  }
  const hasContent =
    parsedMl.length > 0 ||
    cellList.length > 0 ||
    farmPolygons.some((polygons) => polygons.length > 0) ||
    validBackground !== null;
  if (!hasContent) return null;
  const bounds =
    validViewBounds !== null
      ? boundsOf([
          [
            [validViewBounds[0], validViewBounds[1]],
            [validViewBounds[2], validViewBounds[3]],
          ],
        ])
      : boundsOf([
          backgroundRing,
          ...parsedMl.flatMap((entry) => entry.polygons.flat()),
          ...farmPolygons.flatMap((polygons) => polygons.flat()),
          ...cellList.flatMap((cell) => polygonsOf(cell.geometry).flat()),
        ]);
  if (bounds === null) return null;
  const projection = projectionFor(bounds);

  let backgroundSvg = '';
  if (validBackground !== null) {
    const [minLng, minLat, maxLng, maxLat] = validBackground.bounds;
    const [x1, y1] = projection.project([minLng, maxLat]);
    const [x2, y2] = projection.project([maxLng, minLat]);
    backgroundSvg =
      `<image href="${escapeAttribute(validBackground.href)}" x="${fmt(x1)}" y="${fmt(y1)}" ` +
      `width="${fmt(x2 - x1)}" height="${fmt(y2 - y1)}" preserveAspectRatio="none" opacity="0.55"/>`;
  }

  const mlPaths = parsedMl
    .map(
      (entry) =>
        `<path d="${pathOf(entry.polygons, projection)}" fill="${safeHexFill(mlFillOf?.(entry.feature))}" fill-opacity="0.35" stroke="#0e2a30" stroke-width="0.7" stroke-linejoin="round"/>`,
    )
    .join('');
  const cellStroke =
    cellList.length <= BORDER_CELL_LIMIT
      ? ' stroke="#ffffff" stroke-width="0.6"'
      : ' stroke="none"';
  const cellPaths = cellList
    .map(
      (cell) =>
        `<path d="${pathOf(polygonsOf(cell.geometry), projection)}" fill="${safeHexFill(cellFillOf?.(cell))}" fill-opacity="0.8"${cellStroke}/>`,
    )
    .join('');
  const outlinePaths = farmPolygons
    .map(
      (polygons) =>
        `<path d="${pathOf(polygons, projection)}" fill="none" stroke="#0e2a30" stroke-width="2.2" stroke-linejoin="round"/>`,
    )
    .join('');
  const markerSvg =
    markers === undefined
      ? ''
      : markers((longitude, latitude) => projection.project([longitude, latitude]));
  const markersBlock = markerSvg === '' ? '' : `<g aria-hidden="true">${markerSvg}</g>`;
  const north = !showNorth ? '' : northArrow();
  return (
    `<svg class="field-map" viewBox="0 0 ${String(WIDTH)} ${String(HEIGHT)}" role="img" aria-label="${escapeAttribute(label)}">` +
    `${backgroundSvg}<g fill-rule="evenodd">${mlPaths}${cellPaths}</g>${outlinePaths}${markersBlock}${north}</svg>`
  );
}
