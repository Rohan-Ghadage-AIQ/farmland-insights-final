import type { GridAnalysisFeature } from '@/domain';

/** [west, south, east, north] */
export type Bbox = readonly [number, number, number, number];

type Position = readonly number[];
type Ring = readonly Position[];

const isFinitePosition = (p: Position): boolean =>
  p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);

/** The polygons of a cell as lists of rings (first ring is the outline, the rest are holes). */
function polygonsOf(cell: GridAnalysisFeature): readonly (readonly Ring[])[] {
  const geometry = cell.geometry as { type?: string; coordinates?: unknown } | null | undefined;
  if (geometry == null || !Array.isArray(geometry.coordinates)) return [];
  if (geometry.type === 'Polygon') return [geometry.coordinates as Ring[]];
  if (geometry.type === 'MultiPolygon') return geometry.coordinates as Ring[][];
  return [];
}

/** The bounding box of all cells, or null when no cell has a usable position. */
export function bboxOf(cells: readonly GridAnalysisFeature[]): Bbox | null {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const cell of cells) {
    for (const rings of polygonsOf(cell)) {
      for (const ring of rings) {
        for (const p of ring) {
          if (!isFinitePosition(p)) continue;
          const [lng = 0, lat = 0] = p;
          west = Math.min(west, lng);
          east = Math.max(east, lng);
          south = Math.min(south, lat);
          north = Math.max(north, lat);
        }
      }
    }
  }
  return Number.isFinite(west) ? [west, south, east, north] : null;
}

interface RingMoment {
  /** Signed area (shoelace), with the origin moved to the first point for accuracy. */
  readonly area: number;
  readonly cx: number;
  readonly cy: number;
}

/** Area and centroid of one ring, relative to (ox, oy). */
function ringMoment(ring: Ring, ox: number, oy: number): RingMoment {
  let twiceArea = 0;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < ring.length - 1; i += 1) {
    const a = ring[i];
    const b = ring[i + 1];
    if (a === undefined || b === undefined) continue;
    const x0 = (a[0] ?? 0) - ox;
    const y0 = (a[1] ?? 0) - oy;
    const x1 = (b[0] ?? 0) - ox;
    const y1 = (b[1] ?? 0) - oy;
    const cross = x0 * y1 - x1 * y0;
    twiceArea += cross;
    sx += (x0 + x1) * cross;
    sy += (y0 + y1) * cross;
  }
  if (twiceArea === 0) return { area: 0, cx: 0, cy: 0 };
  return { area: twiceArea / 2, cx: sx / (3 * twiceArea), cy: sy / (3 * twiceArea) };
}

/**
 * The centre [lng, lat] of one cell polygon: the area-weighted centroid (holes subtracted, every
 * polygon of a multi-polygon counted by its area). A shape with no area falls back to the mean of
 * its corners. Null when the cell has no usable position.
 */
export function centroidOf(cell: GridAnalysisFeature): readonly [number, number] | null {
  const polygons = polygonsOf(cell).map((rings) =>
    rings.map((ring) => ring.filter(isFinitePosition)).filter((ring) => ring.length > 0),
  );
  const first = polygons.flat().flat().at(0);
  if (first === undefined) return null;
  const ox = first[0] ?? 0;
  const oy = first[1] ?? 0;

  let weight = 0;
  let sx = 0;
  let sy = 0;
  for (const rings of polygons) {
    rings.forEach((ring, index) => {
      const m = ringMoment(ring, ox, oy);
      // Orientation differs between sources, so the outline always counts as positive and every
      // hole as negative, whatever the winding. The centroid of a ring does not depend on it.
      const area = Math.abs(m.area) * (index === 0 ? 1 : -1);
      weight += area;
      sx += area * m.cx;
      sy += area * m.cy;
    });
  }
  if (Number.isFinite(weight) && weight > 0) return [ox + sx / weight, oy + sy / weight];

  // No area (a line or a single point): the mean of the outline's corners.
  const outline = polygons.flatMap((rings) => rings.slice(0, 1)).flat();
  const closed =
    outline.length > 1 &&
    outline[0]?.[0] === outline.at(-1)?.[0] &&
    outline[0]?.[1] === outline.at(-1)?.[1];
  const corners = closed ? outline.slice(0, -1) : outline;
  if (corners.length === 0) return null;
  const lng = corners.reduce((sum, p) => sum + (p[0] ?? 0), 0) / corners.length;
  const lat = corners.reduce((sum, p) => sum + (p[1] ?? 0), 0) / corners.length;
  return [lng, lat];
}

const REGION_NAMES: readonly (readonly [string, string, string])[] = [
  // north row, middle row, south row; each west, centre, east
  ['north-west part', 'northern part', 'north-east part'],
  ['western part', 'central part', 'eastern part'],
  ['south-west part', 'southern part', 'south-east part'],
];

/** 0, 1 or 2: which third of the box a value falls in (1 when the box has no size). */
function third(value: number, low: number, high: number): 0 | 1 | 2 {
  const span = high - low;
  if (!(span > 0)) return 1;
  const share = (value - low) / span + 1e-9; // absorbs rounding noise on a boundary
  if (share < 1 / 3) return 0;
  return share < 2 / 3 ? 1 : 2;
}

/**
 * Names where a point sits in a 3x3 split of the box, north up:
 * "north-west part", "northern part", ..., "central part", ..., "south-east part".
 */
export function regionName(point: readonly [number, number], bbox: Bbox): string {
  const [west, south, east, north] = bbox;
  const col = third(point[0], west, east);
  // Row 0 is the northern third, so the latitude third is counted from the north.
  const row = 2 - third(point[1], south, north);
  const names = REGION_NAMES[row] ?? REGION_NAMES[1];
  return names?.[col] ?? 'central part';
}
