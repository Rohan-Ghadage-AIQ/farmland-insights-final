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
  const north = !showNorth
    ? ''
    : `<g transform="translate(${String(WIDTH - 22)} 16)" aria-hidden="true">` +
      '<path d="M0 -10L5 4L0 1L-5 4Z" fill="#0e2a30"/>' +
      '<text x="0" y="16" text-anchor="middle" font-size="9" font-weight="700" fill="#0e2a30">N</text></g>';
  return (
    `<svg class="field-map" viewBox="0 0 ${String(WIDTH)} ${String(HEIGHT)}" role="img" aria-label="${label}">` +
    `<g fill-rule="evenodd">${cellPaths}</g>${outline}${north}</svg>`
  );
}

// ---------------------------------------------------------------------------------------------
// ML delineated fields
// ---------------------------------------------------------------------------------------------

const HEX_FILL = /^#[0-9A-Fa-f]{3,8}$/;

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
 * so loose server GeoJSON cannot inject attributes.
 */
export function mlFieldsSvg<F extends { readonly geometry?: unknown }>(
  features: readonly F[],
  fillOf: (feature: F) => string | null,
  /** Accessible description of what the map shows. Must already be HTML-escaped. */
  label: string,
): string | null {
  const parsed = features.flatMap((feature) => {
    const polygons = polygonsOfLoose(feature.geometry);
    return polygons.length === 0 ? [] : [{ feature, polygons }];
  });
  if (parsed.length === 0) return null;
  const bounds = boundsOf(parsed.flatMap((entry) => entry.polygons.flat()));
  if (bounds === null) return null;
  const projection = projectionFor(bounds);
  const paths = parsed
    .map((entry) => {
      const fill = fillOf(entry.feature);
      const safeFill = fill !== null && HEX_FILL.test(fill) ? fill : NO_DATA_FILL;
      return `<path d="${pathOf(entry.polygons, projection)}" fill="${safeFill}" stroke="#0e2a30" stroke-width="0.7" stroke-linejoin="round"/>`;
    })
    .join('');
  const north =
    `<g transform="translate(${String(WIDTH - 22)} 16)" aria-hidden="true">` +
    '<path d="M0 -10L5 4L0 1L-5 4Z" fill="#0e2a30"/>' +
    '<text x="0" y="16" text-anchor="middle" font-size="9" font-weight="700" fill="#0e2a30">N</text></g>';
  return (
    `<svg class="field-map" viewBox="0 0 ${String(WIDTH)} ${String(HEIGHT)}" role="img" aria-label="${label}">` +
    `<g fill-rule="evenodd">${paths}</g>${north}</svg>`
  );
}
