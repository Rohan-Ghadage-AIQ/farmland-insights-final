import type { FarmFeatureCollection, GridAnalysisFeature, PaletteMode } from '@/domain';
import { escapeHtml } from '../report-html';
import { MAP_HEIGHT, MAP_WIDTH, NO_DATA_FILL, fieldMapSvg, mapProjector } from '../report-map';
import type { CellClass, MapSpec } from './model';
import { ratingColours } from './style';

/**
 * The static field map of the short report: `fieldMapSvg` filled by class (Good / Medium / Bad /
 * no data), plus a print-safe mark in every Bad cell and a letter on every zone. The marks use the
 * projection `fieldMapSvg` itself draws with (`mapProjector`), so they always sit on their cells.
 * Only numbers, fixed colours and escaped text reach the markup.
 */

export interface MapGeometry {
  readonly cells: readonly GridAnalysisFeature[];
  readonly farm?: FarmFeatureCollection | null | undefined;
}

/** Dry, adequate and wet are states, not grades: brown to blue, which stays apart for every viewer. */
const RSM_COLOURS = { bad: '#8c5a1a', medium: '#c9d6dc', good: '#2f6fa8' } as const;

/** The fill (and legend swatch) colour of a class on the chosen layer and palette. */
export function classFill(cls: CellClass, layer: MapSpec['layer'], mode: PaletteMode): string {
  if (cls === 'nodata') return NO_DATA_FILL;
  if (layer === 'rsm') return RSM_COLOURS[cls];
  return ratingColours(mode)[cls];
}

/** Dark or white text, whichever reads better on a `#rrggbb` fill (for the symbol on a swatch). */
export function inkOn(fill: string): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(fill);
  if (m === null) return '#10272b';
  const [r = 0, g = 0, b = 0] = [m[1], m[2], m[3]].map((h) => {
    const c = parseInt(h ?? '0', 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.3 ? '#10272b' : '#ffffff';
}

type Position = readonly number[];
type CellGeometry = GridAnalysisFeature['geometry'];
type Project = (longitude: number, latitude: number) => readonly [number, number];

function polygonsOf(geometry: CellGeometry): readonly (readonly (readonly Position[])[])[] {
  return geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
}

const r1 = (value: number): string => (Math.round(value * 10) / 10).toString();

/** Centre and the smaller side (in map units) of a cell's projected bounding box. */
function cellBox(
  cell: GridAnalysisFeature,
  project: Project,
): { x: number; y: number; size: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const polygon of polygonsOf(cell.geometry)) {
    for (const ring of polygon) {
      for (const [lng, lat] of ring) {
        if (lng === undefined || lat === undefined) continue;
        const [px, py] = project(lng, lat);
        minX = Math.min(minX, px);
        minY = Math.min(minY, py);
        maxX = Math.max(maxX, px);
        maxY = Math.max(maxY, py);
      }
    }
  }
  if (!(minX <= maxX)) return null;
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2, size: Math.min(maxX - minX, maxY - minY) };
}

const MAX_MARKED_CELLS = 200;

function badMarks(
  spec: MapSpec,
  geometry: MapGeometry,
  classes: ReadonlyMap<string, CellClass>,
  project: Project,
  mode: PaletteMode,
): string {
  if (!spec.markBadCells || geometry.cells.length > MAX_MARKED_CELLS) return '';
  const symbol = (spec.legend.find((entry) => entry.cls === 'bad')?.symbol ?? '×').slice(0, 2);
  const markInk = inkOn(classFill('bad', spec.layer, mode));
  return geometry.cells
    .map((cell) => {
      if (classes.get(String(cell.properties.grid_id)) !== 'bad') return '';
      const box = cellBox(cell, project);
      if (box === null) return '';
      const size = Math.min(12, Math.max(5, box.size * 0.7));
      return (
        `<text x="${r1(box.x)}" y="${r1(box.y)}" font-size="${r1(size)}" font-weight="800" fill="${markInk}" ` +
        `text-anchor="middle" dominant-baseline="central">${escapeHtml(symbol)}</text>`
      );
    })
    .join('');
}

function zoneLetters(spec: MapSpec, project: Project): string {
  return spec.zones
    .map((zone) => {
      const [lng, lat] = zone.centroid;
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) return '';
      const [px, py] = project(lng, lat);
      const x = Math.min(MAP_WIDTH - 12, Math.max(12, px));
      const y = Math.min(MAP_HEIGHT - 12, Math.max(12, py));
      return (
        `<g><circle cx="${r1(x)}" cy="${r1(y)}" r="9" fill="#ffffff" stroke="#10272b" stroke-width="1.5"/>` +
        `<text x="${r1(x)}" y="${r1(y)}" font-size="11" font-weight="800" fill="#10272b" text-anchor="middle" dominant-baseline="central">${escapeHtml(zone.letter.slice(0, 2))}</text></g>`
      );
    })
    .join('');
}

/** The inline map SVG, or null when there is nothing to draw (no layer, no geometry). */
export function summaryMapSvg(
  spec: MapSpec,
  geometry: MapGeometry | undefined,
  mode: PaletteMode,
): string | null {
  if (spec.layer === 'none' || geometry === undefined || geometry.cells.length === 0) return null;
  const classes = new Map<string, CellClass>();
  for (const cell of spec.cells) classes.set(String(cell.id), cell.cls);

  const zoneText = spec.zones.map((zone) => `${zone.letter}: ${zone.name}`).join('; ');
  const label = escapeHtml(
    `Map of the field. ${spec.caption}${zoneText === '' ? '' : ` Zones: ${zoneText}.`}`,
  );
  const svg = fieldMapSvg({
    cells: geometry.cells,
    farm: geometry.farm,
    fillOf: (cell) => {
      const cls = classes.get(String(cell.properties.grid_id));
      return cls === undefined || cls === 'nodata' ? null : classFill(cls, spec.layer, mode);
    },
    label,
  });
  if (svg === null) return null;

  const project = mapProjector(geometry.cells, geometry.farm);
  if (project === null) return svg;
  const overlay = `<g aria-hidden="true">${badMarks(spec, geometry, classes, project, mode)}${zoneLetters(spec, project)}</g>`;
  return svg
    .replace(/^(<svg[^>]*>)/, `$1<title>${label}</title>`)
    .replace(/<\/svg>$/, `${overlay}</svg>`);
}
