import { RATING_SYMBOLS } from '@/domain';
import type { GridAnalysisFeature } from '@/domain';
import { bandOf } from '../report-indices';
import {
  ALL_BAD_SHARE,
  MAX_ZONES,
  NOT_AVAILABLE_BELOW_COVERAGE,
  SCATTERED_MIN_SHARE,
  STRIP_SPAN,
  TOUCH_TOLERANCE_DEG,
  ZONE_FLAG_COVERAGE,
  ZONE_MIN_SHARE,
} from './config';
import {
  NEUTRAL_SYMBOLS,
  areaOf,
  bandsOfIndex,
  capitalise,
  coverageOf,
  isBelowUsual,
  pct,
  shareWhere,
  snap,
  weightedMean,
  type FieldContext,
  type Reading,
} from './field-data';
import { bboxOf, regionName } from './geometry';
import type { Zone } from './model';

/**
 * Where the problems are: the weakest crop-vigour cells that touch each other form patches; the
 * (up to) three biggest patches that hold at least 5% of the field become lettered zones. Anything
 * smaller is summed up as "scattered spots".
 */

/** A zone with the cells it is made of (used to relate the other findings to it). */
export interface ZoneInfo {
  readonly zone: Zone;
  readonly members: readonly Reading[];
}

export interface ZonesResult {
  readonly zones: readonly ZoneInfo[];
  /** Bad cells that belong to no zone. */
  readonly scattered: readonly Reading[];
  readonly scatteredNote: string | null;
}

const NO_ZONES: ZonesResult = { zones: [], scattered: [], scatteredNote: null };

/** The name of a patch that spans most of the field both ways. */
export const LARGE_AREA_NAME = 'Large area across the field';

const LETTERS = ['A', 'B', 'C', 'D', 'E'] as const;

// The ring coordinates of a cell, whatever its geometry type.
function verticesOf(cell: GridAnalysisFeature): readonly (readonly [number, number])[] {
  const polygons =
    cell.geometry.type === 'Polygon' ? [cell.geometry.coordinates] : cell.geometry.coordinates;
  const points: [number, number][] = [];
  for (const polygon of polygons) {
    for (const ring of polygon) {
      for (const [x, y] of ring) {
        if (Number.isFinite(x) && Number.isFinite(y)) {
          points.push([x, y]);
        }
      }
    }
  }
  return points;
}

/** Groups cells that touch (share at least one corner) into patches. */
function patchesOf(members: readonly Reading[]): Reading[][] {
  const parent = members.map((_, i) => i);
  const find = (i: number): number => {
    let root = i;
    while ((parent[root] ?? root) !== root) root = parent[root] ?? root;
    // Path compression.
    let node = i;
    while ((parent[node] ?? node) !== root) {
      const next = parent[node] ?? root;
      parent[node] = root;
      node = next;
    }
    return root;
  };
  const owner = new Map<string, number>();
  members.forEach((member, i) => {
    for (const [x, y] of verticesOf(member.cell)) {
      const key = `${String(Math.round(x / TOUCH_TOLERANCE_DEG))}|${String(Math.round(y / TOUCH_TOLERANCE_DEG))}`;
      const other = owner.get(key);
      if (other === undefined) owner.set(key, i);
      else parent[find(i)] = find(other);
    }
  });
  const groups = new Map<number, Reading[]>();
  members.forEach((member, i) => {
    const root = find(i);
    const group = groups.get(root);
    if (group === undefined) groups.set(root, [member]);
    else group.push(member);
  });
  return [...groups.values()];
}

/** "Northern strip" / "Western strip" for a patch that runs across the field, else a region name. */
function nameOf(
  ctx: FieldContext,
  members: readonly Reading[],
  centre: readonly [number, number] | null,
): string {
  const bbox = ctx.bbox;
  if (bbox === null || centre === null) return 'Part of the field';
  const patch = bboxOf(members.map((m) => m.cell));
  const fieldWidth = bbox[2] - bbox[0];
  const fieldHeight = bbox[3] - bbox[1];
  if (patch !== null && fieldWidth > 0 && fieldHeight > 0) {
    const wide = (patch[2] - patch[0]) / fieldWidth >= STRIP_SPAN;
    const tall = (patch[3] - patch[1]) / fieldHeight >= STRIP_SPAN;
    const middleX = (bbox[0] + bbox[2]) / 2;
    const middleY = (bbox[1] + bbox[3]) / 2;
    const asStrip = (text: string): string => capitalise(text.replace(/\s*part$/, '')) + ' strip';
    if (wide && tall) return LARGE_AREA_NAME;
    if (wide) return asStrip(regionName([middleX, centre[1]], bbox));
    if (tall) return asStrip(regionName([centre[0], middleY], bbox));
  }
  return capitalise(regionName(centre, bbox));
}

function flagsOf(ctx: FieldContext, members: readonly Reading[]): string[] {
  const indexes = new Set(members.map((m) => m.index));
  const inZone = (key: string): readonly Reading[] =>
    ctx.readings(key).filter((r) => indexes.has(r.index));
  const flags = [`Low crop cover ${RATING_SYMBOLS.bad}`];

  // Each extra flag needs the zone to be mostly covered by that metric.
  const zoneArea = areaOf(members);
  const covers = (readings: readonly Reading[]): boolean =>
    zoneArea > 0 && snap(areaOf(readings) / zoneArea) >= ZONE_FLAG_COVERAGE;

  const rsm = inZone('rsm');
  const rsmMean = weightedMean(rsm);
  if (covers(rsm) && rsmMean !== null && bandOf(bandsOfIndex('rsm'), rsmMean) === 'bad') {
    flags.push(`Dry ${NEUTRAL_SYMBOLS.dry}`);
  }

  const z = inZone('ndvi_anomaly_z');
  const zMean = weightedMean(z);
  if (covers(z) && zMean !== null) {
    const differenceMean = weightedMean(inZone('ndvi_anomaly'));
    if (isBelowUsual(zMean, differenceMean)) flags.push(`Below usual ${RATING_SYMBOLS.bad}`);
  }

  const ndre = inZone('ndre');
  const ndreMean = weightedMean(ndre);
  if (covers(ndre) && ndreMean !== null && bandOf(bandsOfIndex('ndre'), ndreMean) === 'bad') {
    flags.push(`Low leaf health ${RATING_SYMBOLS.bad}`);
  }
  return flags;
}

/** The crop-vigour readings the map and zones use, or none when too little of the field is covered. */
export function vigourReadings(ctx: FieldContext): readonly Reading[] {
  const readings = ctx.readings('ndvi');
  return coverageOf(ctx, readings) < NOT_AVAILABLE_BELOW_COVERAGE ? [] : readings;
}

export function buildZones(ctx: FieldContext): ZonesResult {
  const readings = vigourReadings(ctx);
  if (readings.length === 0 || ctx.tiny || ctx.totalArea === 0) return NO_ZONES;

  const bands = bandsOfIndex('ndvi');
  const bad = readings.filter((r) => bandOf(bands, r.value) === 'bad');
  if (bad.length === 0) return NO_ZONES;
  // Everything is bad: "all of the field", no zone list.
  if (shareWhere(readings, (v) => bandOf(bands, v) === 'bad') >= ALL_BAD_SHARE) return NO_ZONES;

  const patches = patchesOf(bad)
    .map((members) => ({ members, area: areaOf(members) }))
    .sort((a, b) => b.area - a.area);
  const kept = patches
    .filter((patch) => snap(patch.area / ctx.totalArea) >= ZONE_MIN_SHARE)
    .slice(0, MAX_ZONES);

  const zones: ZoneInfo[] = kept.map(({ members, area }, i): ZoneInfo => {
    const centre = ctx.centreOf(members);
    const hectares = Math.round((area / 10_000) * 100) / 100;
    return {
      members,
      zone: {
        letter: LETTERS[i] ?? String(i + 1),
        name: nameOf(ctx, members, centre),
        areaHa: hectares > 0 ? hectares : null,
        sharePct: Math.round((area / ctx.totalArea) * 1000) / 10,
        flags: flagsOf(ctx, members),
        centroid: centre ?? [0, 0],
      },
    };
  });

  const keptCells = new Set(zones.flatMap((z) => z.members.map((m) => m.index)));
  const scattered = bad.filter((r) => !keptCells.has(r.index));
  const scatteredShare = snap(areaOf(scattered) / ctx.totalArea);
  const scatteredNote =
    scatteredShare >= SCATTERED_MIN_SHARE
      ? `Scattered spots (${pct(scatteredShare)} of the field)`
      : null;
  return { zones, scattered, scatteredNote };
}
