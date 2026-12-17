import {
  getMetric,
  gridIdOf,
  groupAdvisories,
  hasClusterData,
  isMetricKey,
  type AdvisoryItem,
  type ClusterKey,
  type GridAnalysisFeature,
} from '@/domain';
import type { ReportInput } from '../report';
import { priorityOf } from '../summary';
import {
  NOT_A_FARM_ACTION,
  RETIRED_METRICS,
  STAGE_CAVEAT,
  STAND_CHECK_TEXT,
  classifyAdvice,
  isFoliar,
  isHoldNutrient,
  isRoutineAdvice,
  isStageSpecific,
  plainActionText,
  shareWords,
} from './advice-text';
import {
  addDays,
  dateLabel,
  forecastFacts,
  hourLabel,
  type ForecastFacts,
  type SpraySlot,
} from './forecast-facts';
import { bboxOf, centroidOf, type Bbox } from './geometry';
import type { Priority, TodoCategory, TodoItem, WatchItem, When } from './model';
import { vigourFacts } from './vigour';
import { youngCropOf } from './young-crop';

export interface TodoPlan {
  readonly doFirst: readonly TodoItem[];
  readonly thisWeek: readonly TodoItem[];
  readonly nothingUrgentText: string | null;
  readonly watch: readonly WatchItem[];
}

// ---------------------------------------------------------------------------------------------
// Rules from docs/summary-report-spec.md Part A (named so they are easy to find and change)
// ---------------------------------------------------------------------------------------------

/** The list never has more than this many items, and never more than `MAX_FARM_LEVEL` farm-level ones. */
export const MAX_ITEMS = 7;
export const MAX_FARM_LEVEL = 2;
/** Items 1 to 3 are boxed as "Do this first". */
export const MAX_DO_FIRST = 3;
/** "Mostly the north-east part" is said when this share of the flagged cells sits in one third or quadrant. */
export const REGION_SHARE = 0.6;
/** From this share of the field on, the problem is "nearly all of the field": no part is named, no "scattered". */
const NEARLY_ALL_SHARE = 0.75;
/** Needing water AND needing drainage on this share of the cells each: the readings disagree. */
export const CONFLICT_SHARE = 0.3;
/** Water and drainage advised on this share of the field at the same cells: one hand check replaces both. */
export const CONFLICT_OVERLAP_SHARE = 0.25;
/** Crop cover Bad on this share of the mapped area: the field is mostly bare, check the stand before feeding or spraying. */
export const BARE_FIELD_SHARE = 0.5;
/** A grid with fewer cells than this also shows cell counts, because one cell is 10% or more. */
export const SMALL_GRID_CELLS = 10;
/** Too few cells to say which part of the field is meant. */
const TINY_GRID_CELLS = 4;
/** A cell centre on the line between two parts counts in the east or north one; this absorbs rounding noise. */
const EDGE_TOLERANCE = 1e-9;
/** A forecast with less rain than this (mm over its days) is "dry"; a farm-level drainage text then goes to Watch. */
export const DRY_FORECAST_MM = 5;
/** A forecast day with at least this much rain is mentioned under Watch. */
export const RAIN_DAY_MM = 5;
/** Latest hour a spray window may end for "irrigate after the spray hours" to still make sense. */
const LATE_SPRAY_END_HOUR = 20;
const WARM_SEASON: ReadonlySet<string> = new Set([
  'cereals_c4_tropical',
  'cereals_paddy_rice',
  'fruits_tropical',
  'legumes_warm_season',
  'oilseeds_warm',
  'tubers_tropical',
  'vegetables_warm',
]);

const CLUSTER_PHRASE: Readonly<Record<ClusterKey, string>> = {
  Structural: 'crop cover is thin',
  Chlorophyll: 'leaves are pale',
  Water_Drought: 'signs of water stress',
  Environmental: 'air and soil conditions',
  Agro_Meteo: 'rain and weather balance',
};

const SATELLITE_CLUSTERS: readonly ClusterKey[] = ['Structural', 'Chlorophyll', 'Water_Drought'];

/** Said after a feed or spray on a mostly bare field. */
const AFTER_STAND_CHECK = 'after you confirm the crop is there';
/** Replaced by " (item N)" once the final order is known. */
const DRAIN_ITEM_TOKEN = '{item:drain}';

// ---------------------------------------------------------------------------------------------
// Step 1: advisories to groups (one per category; a foliar feed is its own group)
// ---------------------------------------------------------------------------------------------

type GroupKey = TodoCategory | 'foliar';

interface Group {
  readonly key: GroupKey;
  readonly category: TodoCategory;
  /** Every advisory behind it is a farm-wide reading (the same value in each cell). */
  readonly farmLevel: boolean;
  readonly cells: ReadonlySet<string>;
  /** The widest-coverage advisory text, in the backend's words. */
  readonly text: string;
  readonly why: string;
  /** Set when the action is fixed text and not the advisory's own. */
  readonly fixedAction?: string;
  /** Irrigation that leaves out the wet spots (item with the drainage advice). */
  readonly exceptWet?: boolean;
  /** Drainage advice given while the rest of the field is told to irrigate. */
  readonly withIrrigation?: boolean;
  /** The "is the crop there?" walk of a mostly bare field; always first. */
  readonly standCheck?: boolean;
  /** The stand check of a young crop: low cover is expected, so it is never High. */
  readonly youngCrop?: boolean;
}

interface Candidate {
  readonly item: AdvisoryItem;
  readonly key: GroupKey;
  readonly category: TodoCategory;
  readonly farmLevel: boolean;
}

function candidatesOf(cells: readonly GridAnalysisFeature[]): Candidate[] {
  const grouped = groupAdvisories(cells);
  const items = [...grouped.clusters.flatMap((group) => group.items), ...grouped.other];
  const out: Candidate[] = [];
  for (const item of items) {
    if (RETIRED_METRICS.has(item.metric)) continue;
    let farmLevel = false;
    if (isMetricKey(item.metric)) {
      if (NOT_A_FARM_ACTION.has(item.metric)) continue;
      const meta = getMetric(item.metric);
      if (meta.scaleUnverified) continue;
      farmLevel = meta.scope === 'farm';
    }
    if (isRoutineAdvice(item.text)) continue;
    const category = classifyAdvice(item.text);
    // A foliar feed is sprayed (wind and rain rules), so it is its own item beside a soil feed.
    const key: GroupKey = category === 'nutrient' && isFoliar(item.text) ? 'foliar' : category;
    out.push({ item, key, category, farmLevel });
  }
  return out;
}

function reasonOf(members: readonly Candidate[], category: TodoCategory): string {
  const phrases: string[] = [];
  const ordered = [...members].sort((a, b) => b.item.cellCount - a.item.cellCount);
  for (const { item } of ordered) {
    if (item.cluster === null) continue;
    const phrase =
      category === 'drain' && item.cluster === 'Water_Drought'
        ? 'the soil looks too wet'
        : CLUSTER_PHRASE[item.cluster];
    if (!phrases.includes(phrase)) phrases.push(phrase);
  }
  return phrases.length === 0 ? 'the data flags this area' : phrases.slice(0, 2).join(' and ');
}

/** One group per category and level: the union of the cells (never a sum) and the widest text. */
function mergeByKey(candidates: readonly Candidate[], farmLevel: boolean): Map<GroupKey, Group> {
  const byKey = new Map<GroupKey, Candidate[]>();
  for (const candidate of candidates) {
    if (candidate.farmLevel !== farmLevel) continue;
    byKey.set(candidate.key, [...(byKey.get(candidate.key) ?? []), candidate]);
  }
  const groups = new Map<GroupKey, Group>();
  for (const [key, members] of byKey) {
    const cells = new Set(members.flatMap(({ item }) => item.cellIds));
    let widest = members[0];
    for (const member of members) {
      if (widest === undefined || member.item.cellCount > widest.item.cellCount) widest = member;
    }
    if (widest === undefined) continue;
    groups.set(key, {
      key,
      category: widest.category,
      farmLevel,
      cells,
      text: widest.item.text,
      why: reasonOf(members, widest.category),
    });
  }
  return groups;
}

// ---------------------------------------------------------------------------------------------
// Step 2: "where". This is the only place that puts cell counts into the text.
// ---------------------------------------------------------------------------------------------

interface Where {
  readonly total: number;
  readonly bbox: Bbox | null;
  readonly centroids: ReadonlyMap<string, readonly [number, number] | null>;
}

const cellsWord = (count: number): string => (count === 1 ? 'cell' : 'cells');

interface Sector {
  readonly name: string;
  readonly fieldShare: number;
  readonly has: (fx: number, fy: number) => boolean;
}

/** Quadrants (a quarter of the box) first, then thirds, so the most specific name wins. */
const SECTORS: readonly Sector[] = [
  { name: 'north-east part', fieldShare: 0.25, has: (x, y) => x >= 0.5 && y >= 0.5 },
  { name: 'north-west part', fieldShare: 0.25, has: (x, y) => x < 0.5 && y >= 0.5 },
  { name: 'south-east part', fieldShare: 0.25, has: (x, y) => x >= 0.5 && y < 0.5 },
  { name: 'south-west part', fieldShare: 0.25, has: (x, y) => x < 0.5 && y < 0.5 },
  { name: 'northern part', fieldShare: 1 / 3, has: (_x, y) => y >= 2 / 3 },
  { name: 'southern part', fieldShare: 1 / 3, has: (_x, y) => y < 1 / 3 },
  { name: 'eastern part', fieldShare: 1 / 3, has: (x) => x >= 2 / 3 },
  { name: 'western part', fieldShare: 1 / 3, has: (x) => x < 1 / 3 },
];

/** The part of the field that holds at least REGION_SHARE of the flagged centroids, or null. */
function concentration(
  ids: ReadonlySet<string>,
  where: Where,
): { name: string; fraction: number } | null {
  const { bbox } = where;
  if (bbox === null || where.total < TINY_GRID_CELLS) return null;
  const [west, south, east, north] = bbox;
  if (!(east > west) || !(north > south)) return null;
  const points: [number, number][] = [];
  for (const id of ids) {
    const c = where.centroids.get(id);
    if (c !== null && c !== undefined) {
      points.push([
        (c[0] - west) / (east - west) + EDGE_TOLERANCE,
        (c[1] - south) / (north - south) + EDGE_TOLERANCE,
      ]);
    }
  }
  if (points.length < 2) return null;
  let best: { name: string; fraction: number; fieldShare: number } | null = null;
  for (const sector of SECTORS) {
    const inside = points.filter(([x, y]) => sector.has(x, y)).length;
    const fraction = inside / points.length;
    if (fraction < REGION_SHARE) continue;
    if (
      best === null ||
      sector.fieldShare < best.fieldShare ||
      (sector.fieldShare === best.fieldShare && fraction > best.fraction)
    ) {
      best = { name: sector.name, fraction, fieldShare: sector.fieldShare };
    }
  }
  return best === null ? null : { name: best.name, fraction: best.fraction };
}

function whereText(group: Group, cells: ReadonlySet<string>, where: Where): string {
  const total = where.total;
  const small = total < SMALL_GRID_CELLS;
  const whole = small ? `whole field (all ${String(total)} ${cellsWord(total)})` : 'whole field';
  if (group.farmLevel || cells.size >= total) return whole;
  const count = cells.size;
  const share = total === 0 ? 0 : count / total;
  const counted = `${String(count)} of ${String(total)} ${cellsWord(total)}`;
  // Nearly everywhere: say so, and do not name a part or "scatter" it.
  if (!small && share >= NEARLY_ALL_SHARE) return 'nearly all of the field';
  const lead = small ? counted : shareWords(share);
  const region = share < NEARLY_ALL_SHARE ? concentration(cells, where) : null;
  if (region !== null) {
    return region.fraction >= 0.999
      ? `${lead}, all in the ${region.name}`
      : `${lead}, mostly the ${region.name}`;
  }
  const hasPlaces = count > 1 && total >= TINY_GRID_CELLS;
  if (!hasPlaces) return lead;
  // "about 1 in 3 of the field, scattered" already says "the field"; a cell count needs it said.
  return small ? `${lead}, scattered across the field` : `${lead}, scattered`;
}

// ---------------------------------------------------------------------------------------------
// Step 3: from a group to an item, with the weather rules
// ---------------------------------------------------------------------------------------------

interface Draft {
  readonly key: GroupKey;
  readonly category: TodoCategory;
  /** The job, without the stage caveat and the same-day note (added last). */
  readonly action: string;
  readonly caveat: boolean;
  readonly where: string;
  readonly why: string;
  readonly when: When;
  /** Date in "by <date>"; null when none is known. */
  readonly by: string | null;
  readonly priority: Priority;
  readonly cellCount: number;
  readonly totalCells: number;
  readonly farmLevel: boolean;
  /** The forecast decided the timing or wording. */
  readonly weatherDriven: boolean;
  /** Always the first item (a mostly bare field asks for the stand check before anything else). */
  readonly first: boolean;
  /** Day the irrigation or the spray is set for, to keep them apart. */
  readonly irrigationDate: string | null;
  readonly sprayDate: string | null;
  /** Hour the spray hours of that day end. */
  readonly sprayEndHour: number | null;
}

const WHEN_RANK: Readonly<Record<When, number>> = {
  today: 0,
  within_3_days: 1,
  this_week: 2,
  next_2_weeks: 3,
};
const PRIORITY_RANK: Readonly<Record<Priority, number>> = { high: 0, medium: 1, low: 2 };

function baseWhen(category: TodoCategory, priority: Priority): When {
  switch (category) {
    case 'irrigate':
    case 'drain':
    case 'scout':
    case 'spray':
      return priority === 'high'
        ? 'within_3_days'
        : category === 'spray' || priority === 'medium'
          ? 'this_week'
          : 'next_2_weeks';
    case 'nutrient':
    case 'other':
      return priority === 'low' ? 'next_2_weeks' : 'this_week';
  }
}

function sprayHours(slots: readonly SpraySlot[]): string {
  const spans = slots
    .slice(0, 2)
    .map(
      (s) =>
        `${hourLabel(s.startHour)} and ${hourLabel(s.endHour)}${s.fromNow ? ' (from now on)' : ''}`,
    );
  return `between ${spans.join(' or ')}`;
}

interface Context {
  readonly facts: ForecastFacts;
  readonly where: Where;
  readonly total: number;
  /** Crop cover is Bad on at least half of the mapped area. */
  readonly bare: boolean;
}

function draftOf(group: Group, ctx: Context): Draft {
  const { facts, total } = ctx;
  const cellCount = group.farmLevel ? total : group.cells.size;
  const counted = priorityOf({ cellCount, totalCells: total });
  const priority: Priority = group.youngCrop === true && counted === 'high' ? 'medium' : counted;
  let plain = group.fixedAction ?? plainActionText(group.text);
  const sprayLike = group.key === 'spray' || group.key === 'foliar';
  const feeding = group.category === 'nutrient';
  const lateJob = ctx.bare && (feeding || sprayLike);

  let when = baseWhen(group.category, priority);
  let by: string | null = null;
  let weatherDriven = false;
  let irrigationDate: string | null = null;
  let sprayDate: string | null = null;
  let sprayEndHour: number | null = null;
  let caveat = group.fixedAction === undefined && isStageSpecific(plain);
  let suffix = '';

  if (group.standCheck === true) {
    // Nothing else makes sense until the crop is seen.
    when = 'today';
  } else if (group.category === 'irrigate') {
    if (facts.hold) {
      const until = facts.holdUntil === null ? '' : ` (${dateLabel(facts.holdUntil)})`;
      plain = `Hold irrigation until after the rain${until}; then check the soil by hand before irrigating`;
      when = 'today';
      weatherDriven = true;
      caveat = false;
    } else {
      if (group.exceptWet === true) suffix += `, except the wet spots${DRAIN_ITEM_TOKEN}`;
      if (facts.available) {
        const first = facts.irrigationDates[0];
        if (first !== undefined) {
          const hot = facts.heatDates.some((d) => d >= first);
          suffix += `, best on ${dateLabel(first)}${facts.heatDates.includes(first) ? ', early morning or evening' : ''}`;
          weatherDriven = true;
          irrigationDate = first;
          if (priority === 'high') {
            if (first === facts.today && hot) when = 'today';
            else if (first <= addDays(facts.today, 3)) when = 'within_3_days';
            else when = 'this_week';
            by = when === 'within_3_days' ? first : null;
          }
        } else if (facts.heatDates.length > 0) {
          suffix += ', in the early morning or evening';
        }
      }
    }
  } else if (group.category === 'drain') {
    if (group.withIrrigation === true && !/\b(spots?|zones?)\b/i.test(plain)) {
      plain = `${plain} on the wet spots`;
    }
    if (facts.hold) {
      when = 'today';
      weatherDriven = true;
    } else if (group.withIrrigation === true && when === 'next_2_weeks') {
      // The rest of the field is told to irrigate, so the wet spots cannot wait two weeks.
      when = 'this_week';
    }
  } else if (sprayLike) {
    if (!facts.available) {
      suffix = ', only after checking the forecast for wind and rain';
    } else {
      // On a mostly bare field today is for the stand check: spray from tomorrow on.
      const windows = lateJob
        ? facts.sprayWindows.filter((s) => s.date > facts.today)
        : facts.sprayWindows;
      const first = windows[0];
      if (first === undefined) {
        const verb = group.key === 'spray' ? 'spray' : 'apply a foliar feed';
        plain = `No safe spray hours in the next ${String(facts.days.length)} days. Do not ${verb}; scout the zones and re-check the forecast`;
        caveat = false;
      } else {
        const slots = windows.filter((s) => s.date === first.date);
        suffix = `, only on ${dateLabel(first.date)} ${sprayHours(slots)}`;
        weatherDriven = true;
        sprayDate = first.date;
        sprayEndHour = Math.max(...slots.map((s) => s.endHour));
        by = first.date;
        if (first.date === facts.today) when = 'today';
        else if (first.date <= addDays(facts.today, 3)) when = 'within_3_days';
        else when = 'this_week';
      }
    }
  } else if (feeding && facts.hold && !isHoldNutrient(plain)) {
    const until =
      facts.holdUntil === null ? 'the rain' : `the rain (${dateLabel(facts.holdUntil)})`;
    suffix = `, but only after ${until}`;
    when = 'this_week';
    weatherDriven = true;
  }

  // Feeding and spraying a field that may be bare: after the stand check, never today.
  const planned = plain.startsWith('No safe spray hours');
  if (lateJob && !planned) suffix += `, ${AFTER_STAND_CHECK}`;
  if (lateJob && when === 'today') {
    when = 'within_3_days';
  }
  // A "within 3 days" job whose date is today is a "today" job.
  if (when === 'within_3_days' && by !== null && by === facts.today) when = 'today';

  return {
    key: group.key,
    category: group.category,
    action: `${plain}${suffix}`,
    caveat,
    where: whereText(group, group.cells, ctx.where),
    why: group.why,
    when,
    by,
    priority,
    cellCount,
    totalCells: total,
    farmLevel: group.farmLevel,
    weatherDriven,
    first: group.standCheck === true,
    irrigationDate,
    sprayDate,
    sprayEndHour,
  };
}

function whenLabel(draft: Draft, facts: ForecastFacts): string {
  switch (draft.when) {
    case 'today':
      return 'Today';
    case 'within_3_days':
      // By-dates come from the forecast's clock, so without a forecast the label has none.
      return facts.available
        ? `Within 3 days (by ${dateLabel(draft.by ?? addDays(facts.today, 3))})`
        : 'Within 3 days';
    case 'this_week':
      return 'This week';
    case 'next_2_weeks':
      return 'Next 2 weeks';
  }
}

// ---------------------------------------------------------------------------------------------
// Step 4: Watch lines
// ---------------------------------------------------------------------------------------------

function listDates(dates: readonly string[]): string {
  const labels = dates.slice(0, 3).map(dateLabel);
  const more = dates.length > 3 ? ` and ${String(dates.length - 3)} more days` : '';
  return labels.length <= 1
    ? `${labels.join('')}${more}`
    : `${labels.slice(0, -1).join(', ')} and ${labels.at(-1) ?? ''}${more}`;
}

const round1 = (value: number): string => String(Math.round(value * 10) / 10);

function weatherWatch(
  input: ReportInput,
  facts: ForecastFacts,
  hasIrrigateItem: boolean,
): { heat: string[]; cold: string[]; hold: string[]; rain: string[] } {
  const heat: string[] = [];
  const cold: string[] = [];
  const hold: string[] = [];
  const rain: string[] = [];
  if (!facts.available) return { heat, cold, hold, rain };

  if (facts.heatDates.length > 0) {
    const highs = facts.days
      .filter((d) => facts.heatDates.includes(d.date))
      .flatMap((d) => (d.temp_max_c === null ? [] : [d.temp_max_c]));
    const peak = highs.length === 0 ? '' : ` (up to ${round1(Math.max(...highs))} °C)`;
    heat.push(
      `Very hot days expected on ${listDates(facts.heatDates)}${peak}. Irrigate early morning or evening; do not spray.`,
    );
  }
  if (facts.coldDates.length > 0) {
    const lows = facts.days
      .filter((d) => facts.coldDates.includes(d.date))
      .flatMap((d) => (d.temp_min_c === null ? [] : [d.temp_min_c]));
    const floor = lows.length === 0 ? '' : ` (down to ${round1(Math.min(...lows))} °C)`;
    const category = input.request?.crop_category;
    // "Protect" wording only for warm-season crops; for the others the fact is enough.
    const protect =
      category !== undefined && WARM_SEASON.has(category)
        ? ' Protect young or sensitive plants.'
        : '';
    cold.push(`Cold nights expected on ${listDates(facts.coldDates)}${floor}.${protect}`);
  }
  if (facts.hold && !hasIrrigateItem) {
    const until = facts.holdUntil === null ? '' : ` until after ${dateLabel(facts.holdUntil)}`;
    hold.push(`Heavy rain is expected, so hold irrigation${until}.`);
  }
  const rainy = facts.days.filter((d) => d.rain_mm !== null && d.rain_mm >= RAIN_DAY_MM);
  if (rainy.length > 0) {
    const parts = rainy
      .slice(0, 3)
      .map((d) => `${dateLabel(d.date)} (${round1(d.rain_mm ?? 0)} mm)`);
    rain.push(`Rain expected on ${parts.join(', ')}.`);
  }
  return { heat, cold, hold, rain };
}

// ---------------------------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------------------------

const NO_DATA_TEXT =
  'No jobs can be worked out without satellite data. Check the field on foot and a local forecast.';

function routineItem(total: number): TodoItem {
  return {
    id: 'todo-routine',
    category: 'scout',
    action:
      'Walk the field and look at a few spots in each part, to confirm what the satellite shows',
    where: 'whole field',
    why: 'routine check',
    when: 'this_week',
    whenLabel: 'This week',
    priority: 'low',
    cellCount: total,
    totalCells: total,
  };
}

function compare(a: Draft, b: Draft): number {
  return (
    Number(b.first) - Number(a.first) ||
    WHEN_RANK[a.when] - WHEN_RANK[b.when] ||
    Number(b.weatherDriven) - Number(a.weatherDriven) ||
    Number(a.farmLevel) - Number(b.farmLevel) ||
    PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
    b.cellCount - a.cellCount
  );
}

const intersect = (a: ReadonlySet<string>, b: ReadonlySet<string>): string[] =>
  [...a].filter((id) => b.has(id));

/**
 * Water and drainage advice that meet on the same ground. Returns the groups to use: the wet spots
 * leave the irrigation set ("except the wet spots"), or, when the overlap is large, both become
 * one "check the soil by hand" item.
 */
function reconcileWater(groups: Map<GroupKey, Group>, allIds: ReadonlySet<string>): void {
  const water = groups.get('irrigate');
  const wet = groups.get('drain');
  if (water === undefined || wet === undefined) return;
  const total = allIds.size;
  const waterCells = water.farmLevel ? allIds : water.cells;
  const wetCells = wet.farmLevel ? allIds : wet.cells;
  const shared = intersect(waterCells, wetCells);
  const bothWide =
    waterCells.size / total >= CONFLICT_SHARE && wetCells.size / total >= CONFLICT_SHARE;
  if (bothWide || shared.length / total >= CONFLICT_OVERLAP_SHARE) {
    groups.delete('drain');
    groups.set('irrigate', {
      key: 'irrigate',
      category: 'irrigate',
      farmLevel: water.farmLevel && wet.farmLevel,
      cells: new Set([...waterCells, ...wetCells]),
      text: water.text,
      why: 'some readings say dry and others say wet',
      fixedAction: 'Check soil moisture by hand (dig 15 cm) in the flagged zones before watering',
    });
    return;
  }
  if (shared.length === 0) return;
  // The same ground must not be told to take more water and to hold water.
  const rest = new Set([...waterCells].filter((id) => !wetCells.has(id)));
  if (rest.size === 0) {
    groups.delete('irrigate');
  } else {
    groups.set('irrigate', { ...water, farmLevel: false, cells: rest, exceptWet: true });
  }
  groups.set('drain', { ...wet, withIrrigation: rest.size > 0 });
}

/**
 * The prioritised to-do list. See docs/summary-report-spec.md Part A. `now` is the only clock: it
 * decides what "today" is and which forecast days and spray hours are still ahead.
 */
export function buildTodoPlan(input: ReportInput, now: Date): TodoPlan {
  const cells = input.cells;
  const total = cells.length;
  const facts = forecastFacts(input.forecast, now);

  const hasSatelliteData = cells.some((cell) =>
    SATELLITE_CLUSTERS.some((cluster) => hasClusterData(cell, cluster)),
  );
  if (total === 0 || !hasSatelliteData) {
    return { doFirst: [], thisWeek: [], nothingUrgentText: NO_DATA_TEXT, watch: [] };
  }

  const bbox = bboxOf(cells);
  const centroids = new Map(cells.map((cell) => [String(gridIdOf(cell)), centroidOf(cell)]));
  const vigour = vigourFacts(input);
  const bare =
    !vigour.unavailable &&
    !vigour.partlyHidden &&
    vigour.badShare !== null &&
    vigour.badShare >= BARE_FIELD_SHARE;
  const ctx: Context = { facts, total, where: { total, bbox, centroids }, bare };

  const candidates = candidatesOf(cells);
  const satellite = mergeByKey(candidates, false);
  const farm = mergeByKey(candidates, true);

  // One item per category: a satellite item wins over a farm-wide one of the same category.
  const groups = new Map<GroupKey, Group>(satellite);
  for (const [key, group] of farm) {
    if (!groups.has(key)) groups.set(key, group);
  }

  reconcileWater(groups, new Set(centroids.keys()));

  // Mostly bare: the first job is to see whether the crop is there at all.
  if (bare) {
    const young = youngCropOf(input) !== null;
    // On a young crop a "crop cover is thin" job says the same as the stand check: fold it in.
    const thin: string[] = [];
    if (young) {
      for (const [key, group] of groups) {
        if (key !== 'scout' && group.why === CLUSTER_PHRASE.Structural) {
          thin.push(...(group.farmLevel ? [] : group.cells));
          groups.delete(key);
        }
      }
    }
    const scout = groups.get('scout');
    groups.set('scout', {
      key: 'scout',
      category: 'scout',
      farmLevel: false,
      cells: new Set([...(scout?.cells ?? []), ...vigour.badCellIds, ...thin]),
      text: scout?.text ?? STAND_CHECK_TEXT,
      why: young ? 'young crop, cover is still thin' : 'crop cover is thin',
      fixedAction: STAND_CHECK_TEXT,
      standCheck: true,
      youngCrop: young,
    });
  }

  const drafts: Draft[] = [];
  const watch: string[] = [];
  const dry = facts.available && !facts.hold && (facts.nextRainMm ?? 0) < DRY_FORECAST_MM;
  for (const group of groups.values()) {
    const draft = draftOf(group, ctx);
    // A farm-wide "too wet" reading against a dry forecast: show the forecast, keep the text as a note.
    if (group.farmLevel && group.category === 'drain' && dry) {
      watch.push(
        `Weather readings say: ${draft.action.charAt(0).toLowerCase()}${draft.action.slice(1)}. The forecast is dry (${round1(facts.nextRainMm ?? 0)} mm in the next ${String(facts.days.length)} days), so check the soil by hand first.`,
      );
      continue;
    }
    drafts.push(draft);
  }

  drafts.sort(compare);
  const chosen: Draft[] = [];
  let farmLevelCount = 0;
  for (const draft of drafts) {
    if (chosen.length >= MAX_ITEMS) break;
    if (draft.farmLevel) {
      if (farmLevelCount >= MAX_FARM_LEVEL) continue;
      farmLevelCount += 1;
    }
    chosen.push(draft);
  }

  // Irrigating and spraying on the same day: irrigate once the spray hours are over.
  const sprayEnds = new Map(
    chosen.flatMap((d) =>
      d.sprayDate === null || d.sprayEndHour === null
        ? []
        : [[d.sprayDate, d.sprayEndHour] as const],
    ),
  );
  const drainIndex = chosen.findIndex((d) => d.key === 'drain');
  const drainRef = drainIndex === -1 ? '' : ` (item ${String(drainIndex + 1)})`;

  const items: TodoItem[] = chosen.map((draft) => {
    const sprayEnd =
      draft.irrigationDate === null ? undefined : sprayEnds.get(draft.irrigationDate);
    const sameDay =
      sprayEnd === undefined
        ? ''
        : sprayEnd <= LATE_SPRAY_END_HOUR
          ? `; on the spray day, irrigate after ${hourLabel(sprayEnd)}`
          : '; on the spray day, irrigate on another day';
    const caveat = draft.caveat ? `, ${STAGE_CAVEAT}` : '';
    return {
      id: `todo-${draft.key}`,
      category: draft.category,
      action: `${draft.action}${sameDay}${caveat}`.replace(DRAIN_ITEM_TOKEN, drainRef),
      where: draft.where,
      why: draft.why,
      when: draft.when,
      whenLabel: whenLabel(draft, facts),
      priority: draft.priority,
      cellCount: draft.cellCount,
      totalCells: draft.totalCells,
    };
  });

  const routineOnly = items.length === 0;
  const all = routineOnly ? [routineItem(total)] : items;
  // Low items and routine checks wait; they are never in the boxed "Do this first" list.
  const doFirst = routineOnly
    ? []
    : all.filter((item) => item.when !== 'next_2_weeks').slice(0, MAX_DO_FIRST);
  const thisWeek = all.filter((item) => !doFirst.includes(item));

  const weather = weatherWatch(
    input,
    facts,
    items.some((item) => item.category === 'irrigate'),
  );
  const staleNote = facts.stale
    ? ['The forecast is out of date. Check a local forecast before irrigating or spraying.']
    : [];
  const watchLines = [
    ...watch,
    ...weather.heat,
    ...weather.cold,
    ...weather.hold,
    ...weather.rain,
    ...staleNote,
  ].slice(0, 3);

  let nothingUrgentText: string | null = null;
  if (doFirst.length === 0) {
    nothingUrgentText = routineOnly
      ? 'Nothing urgent. Keep walking the field as usual.'
      : 'Nothing urgent. The jobs below can wait.';
  }

  return {
    doFirst,
    thisWeek,
    nothingUrgentText,
    watch: watchLines.map((text) => ({ text })),
  };
}
