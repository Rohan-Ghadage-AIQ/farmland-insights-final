import type { MlClusterResult } from '@/api';
import { mlCropSummaries, mlFieldCount, safeCropColor } from '../ml-crops';
import type { Rated, SummaryModel, TodoItem } from '../summary-report/model';
import type { FieldMaps } from './layers';
import type {
  ActionIcon,
  FarmerAction,
  FarmerMap,
  FarmerMlSection,
  FarmerTile,
  FarmerDay,
  FarmerReportModel,
  FarmerStatus,
  FarmerWeather,
} from './model';

export const MAX_ACTIONS = 3;
export const MAX_ADVICE_LINES = 3;
const MAX_ACTION_WORDS = 12;
const MAX_SPRAY_DAYS = 3;
/** Daily rain (mm) from which a day is not suggested for spraying. */
const RAINY_DAY_MM = 1;
const WINDY_KMH = 20;
const ACRES_PER_HA = 2.47;

const STATUS: Readonly<Record<FarmerStatus['word'], FarmerStatus>> = {
  Good: { word: 'Good', tone: 'good' },
  'Good for crop age': { word: 'Good for crop age', tone: 'good' },
  'Needs a look': { word: 'Needs a look', tone: 'amber' },
  'Check now': { word: 'Check now', tone: 'red' },
  'No clear picture': { word: 'No clear picture', tone: 'grey' },
};

/** The farmer word for a rating band (spec table). */
export function statusOfBand(band: Rated['band'] | 'nodata'): FarmerStatus {
  switch (band) {
    case 'good':
    case 'adequate':
      return STATUS.Good;
    case 'expected':
      return STATUS['Good for crop age'];
    case 'medium':
      return STATUS['Needs a look'];
    case 'bad':
    case 'dry':
    case 'wet':
      return STATUS['Check now'];
    default:
      return STATUS['No clear picture'];
  }
}

/** The worst band of the field, from the bottom-line status. */
function bandOfStatus(status: SummaryModel['bottomLine']['status']): Rated['band'] | 'nodata' {
  switch (status) {
    case 'healthy':
    case 'minor':
      return 'good';
    case 'mixed':
      return 'medium';
    case 'attention':
      return 'bad';
    default:
      return 'nodata';
  }
}

/** True when the crop-cover reading is "expected for crop age" (a young crop). */
export function isYoungCrop(model: SummaryModel): boolean {
  return model.findings.some(
    (f) => (f.id === 'vigour' || f.id === 'chlorophyll') && f.rated.band === 'expected',
  );
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-12-10" or a full ISO time -> "10 Dec 2026"; null when it is not a date. */
export function longDate(iso: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  if (m === null) return null;
  const month = MONTHS[Number(m[2]) - 1];
  if (month === undefined) return null;
  return `${String(Number(m[3]))} ${month} ${m[1] ?? ''}`;
}

/** "Wheat (Gehu)" -> "Wheat". */
function commonName(crop: string | null): string | null {
  if (crop === null) return null;
  const name = crop.replace(/\s*\(.*\)\s*$/, '').trim();
  return name === '' ? null : name;
}

function areaText(ha: number | null): string | null {
  if (ha === null || !Number.isFinite(ha) || ha <= 0) return null;
  return `${String(Math.round(ha * ACRES_PER_HA))} acres (${ha.toFixed(1)} ha)`;
}

/** "Day 45 after sowing: vegetative stage" -> "Day 45 after sowing", or "Crop 45 days old" next to a sowing date. */
function cropAgeText(stageText: string | null | undefined, sown: boolean): string | null {
  const m = /day\s+(\d+)\s+after sowing/i.exec(stageText ?? '');
  if (m === null) return null;
  const days = m[1] ?? '';
  return sown ? `Crop ${days} days old` : `Day ${days} after sowing`;
}

const words = (text: string): string[] => text.split(/\s+/).filter((w) => w !== '');

/** Most words a place name (where / zone) may have, so page 1 never overflows. */
export const MAX_PLACE_WORDS = 6;

/** Keeps the first `max` words of a place name. */
export function capWords(text: string, max: number): string {
  const w = words(text);
  return w.length <= max ? text : w.slice(0, max).join(' ');
}

/** A sentence the farmer can read: no index names, decimals, percentages, at most 12 words. */
function isPlain(sentence: string): boolean {
  return (
    words(sentence).length <= 12 &&
    !/\b(NDVI|NDRE|NDMI|SAVI|EVI|radar|cells?|score)\b/i.test(sentence) &&
    !/\d\.\d|%|percent/i.test(sentence)
  );
}

function statusSentences(status: FarmerStatus): string[] {
  switch (status.word) {
    case 'Good for crop age':
      return [
        'Your crop is young. Light colours on the map are normal now.',
        'Walk the field: look for empty patches or yellow plants.',
      ];
    case 'Good':
      return ['Your field looks good.', 'Keep walking the field once a week.'];
    case 'Needs a look':
      return ['Some parts of your field need a look.', 'Start with the marked zones on the map.'];
    case 'Check now':
      return ['Parts of your field need care now.', 'Go and check the marked zones first.'];
    default:
      return [
        'The satellite could not see your field clearly.',
        'Walk the field and check it yourself.',
      ];
  }
}

/**
 * Shortens an action to its first sentence, without brackets, doses or "in the flagged zones".
 * A long first sentence is cut at its first comma only, never in the middle of a phrase.
 */
export function shortAction(action: string): string {
  const firstSentence = action.replace(/\s*\([^)]*\)/g, '').split(/(?<=[.!?])\s/)[0] ?? action;
  const clean = firstSentence
    .replace(/when\s+\d+(?:\.\d+)?%\s+of[^.]*?\bis used\b/gi, 'when much usable soil water is used')
    .replace(/\d+(?:\.\d+)?\s*%/g, '')
    .replace(/\b\d+(\.\d+)?\s*(kg|g|l|ml)\b[^,.;]*/gi, '')
    .replace(/\d+\.\d+/g, (match) => String(Math.round(parseFloat(match))))
    .replace(/\s+in the flagged (zones|areas|parts)\b/gi, '')
    .replace(/,\s*best on\b.*$/i, '')
    .replace(/[.!?]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean === '') return 'Ask KVK for the right feed amount.';
  if (words(clean).length <= MAX_ACTION_WORDS) return clean;
  const head = (clean.split(',')[0] ?? clean).trim();
  return words(head).length <= MAX_ACTION_WORDS ? head : capWords(head, MAX_ACTION_WORDS);
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** "About 1 in 4 of the field, mostly the north-east part" -> "North-east part". */
export function shortWhere(where: string): string {
  const cleaned = where
    .replace(/\(all \d+ cells\)/gi, '')
    .replace(/\d+ of \d+ cells?/gi, 'some parts');
  const mostly = /mostly (?:the )?(.+)$/i.exec(cleaned);
  const part = mostly?.[1] ?? cleaned.split(',')[0] ?? cleaned;
  return capWords(capital(part.replace(/\.$/, '').trim()) || 'Whole field', MAX_PLACE_WORDS);
}

/** "Within 3 days (by Fri 4 Dec)" -> "By Fri 4 Dec"; "Today" stays. */
export function shortWhen(label: string): string {
  const by = /\(by ([^)]+)\)/i.exec(label);
  return by?.[1] === undefined ? label : `By ${by[1]}`;
}

/** Only one job can be "Do first"; any later urgent job reads "Soon", so the order is clear. */
export function oneDoFirst(actions: readonly FarmerAction[]): FarmerAction[] {
  let seen = false;
  return actions.map((a) => {
    if (a.priority !== 'high') return a;
    if (!seen) {
      seen = true;
      return a;
    }
    return { ...a, priority: 'medium' };
  });
}

const ICON: Readonly<Record<TodoItem['category'], ActionIcon>> = {
  irrigate: 'water',
  drain: 'drain',
  spray: 'spray',
  nutrient: 'feed',
  scout: 'walk',
  other: 'other',
};

function toAction(item: TodoItem): FarmerAction {
  return {
    icon: ICON[item.category],
    what: shortAction(item.action),
    where: shortWhere(item.where),
    byWhen: shortWhen(item.whenLabel),
    priority: item.priority,
  };
}

const DAY_DATE = /\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{1,2} [A-Z][a-z]{2}\b/g;
const DAY_NAME = /\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/g;

/**
 * The days named in a forecast line, as full labels ("Fri 11 Dec") when the line has dates.
 * Only the part before any bracket is read, so conditions like "(no rain Mon)" are not days.
 */
function dayLabels(line: string | null): string[] {
  if (line === null) return [];
  const head = line.split('(')[0] ?? '';
  const full = head.match(DAY_DATE);
  return [...new Set(full ?? head.match(DAY_NAME) ?? [])];
}

const shortDay = (label: string): string => label.slice(0, 3);

const orList = (names: readonly string[]): string =>
  names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} or ${names.at(-1) ?? ''}`;

const whole = (value: number | null): number | null =>
  value === null || !Number.isFinite(value) ? null : Math.round(value);

function buildWeather(model: SummaryModel): FarmerWeather {
  const w = model.weather;
  const unavailableText = w.unavailableText ?? 'No weather forecast is available for this report.';
  if (!w.available || w.days.length === 0) {
    return { available: false, days: [], advice: [], frost: null, unavailableText };
  }
  const days: FarmerDay[] = w.days.slice(0, 7).map((d) => ({
    label: d.label,
    high: whole(d.tmaxC),
    low: whole(d.tminC),
    rainMm: whole(d.rainMm),
    windy: d.windKmh !== null && d.windKmh > WINDY_KMH,
  }));
  // Never suggest spraying on a day with rain forecast: the spray washes off.
  const rainy = days
    .filter((d) => d.rainMm !== null && d.rainMm >= RAINY_DAY_MM)
    .map((d) => d.label);
  const isRainy = (label: string): boolean =>
    rainy.some((r) => (label.length > 3 ? r === label : shortDay(r) === label));
  const advice: string[] = [];
  // A total over days with missing rain data would read as "no rain": say nothing instead.
  const total = days.some((d) => d.rainMm === null) ? null : whole(w.nextRainMm);
  if (total !== null) {
    advice.push(
      total === 0
        ? 'No rain expected this week.'
        : total < 10
          ? `Little rain this week: about ${String(total)} mm in total.`
          : `Rain this week: about ${String(total)} mm in total.`,
    );
  }
  const irrigate = [...new Set(dayLabels(w.irrigationLine).map(shortDay))];
  if (irrigate.length > 0)
    advice.push(`Irrigate only if soil is dry: ${orList(irrigate.slice(0, 3))}.`);
  const spray = [
    ...new Set(
      dayLabels(w.sprayLine)
        .filter((label) => !isRainy(label))
        .map(shortDay),
    ),
  ].slice(0, MAX_SPRAY_DAYS);
  if (spray.length > 0) {
    advice.push(`Spray early morning only, in calm dry weather. Best days: ${spray.join(', ')}.`);
  }
  return {
    available: true,
    days,
    advice: advice.slice(0, MAX_ADVICE_LINES),
    frost: null,
    unavailableText,
  };
}

/** Share of the field from which the water box turns red / amber. */
const DRY_RED_SHARE = 0.25;
const DRY_AMBER_SHARE = 0.1;
const GETTING_DRY_AMBER_SHARE = 0.4;
/** Rain (mm) in the next 3 days that is enough to wait instead of irrigating. */
const RAIN_WAIT_MM = 10;
const RAINY_WEEK_MM = 25;

const shareOf = (map: FarmerMap, cls: 'a' | 'b' | 'c'): number =>
  map.legend.find((l) => l.cls === cls)?.share ?? 0;

const amountOf = (map: FarmerMap, cls: 'a' | 'b' | 'c'): string => {
  const entry = map.legend.find((l) => l.cls === cls);
  return entry?.acres ?? 'some parts';
};

function rainSum(weather: FarmerWeather, days: number): number | null {
  const slice = weather.days.slice(0, days);
  if (!weather.available || slice.length === 0 || slice.some((d) => d.rainMm === null)) return null;
  return slice.reduce((sum, d) => sum + (d.rainMm ?? 0), 0);
}

/** Least share of the field that must be seen before the water box turns orange or red. */
const MIN_SEEN_FOR_WATER = 0.6;

export function waterTile(map: FarmerMap | null, weather: FarmerWeather): FarmerTile {
  const base = { id: 'water', title: 'Water' } as const;
  if (map === null) {
    return { ...base, word: 'Not seen', tone: 'grey', line: 'Check the soil by hand.' };
  }
  const dry = shareOf(map, 'c');
  const drying = shareOf(map, 'b');
  const seen = map.legend.reduce((sum, l) => sum + l.share, 0);
  if (seen < MIN_SEEN_FOR_WATER) {
    return {
      ...base,
      word: 'Partly seen',
      tone: 'grey',
      line: 'Cloud hid much of the field. Check the soil by hand.',
    };
  }
  const rain3 = rainSum(weather, 3);
  const dryAmount = capital(amountOf(map, 'c'));
  if (dry < DRY_AMBER_SHARE && drying < GETTING_DRY_AMBER_SHARE) {
    return { ...base, word: 'Enough water', tone: 'good', line: 'No irrigation needed now.' };
  }
  if (rain3 !== null && rain3 >= RAIN_WAIT_MM) {
    return {
      ...base,
      word: 'Rain coming',
      tone: 'amber',
      line: `${dryAmount} look dry. Rain coming: wait, then check.`,
    };
  }
  // Radar alone is a rough guide: it can say "check", never "water now".
  if (dry >= DRY_RED_SHARE && map.source === 'optical') {
    return {
      ...base,
      word: 'Some parts dry',
      tone: 'red',
      line: `${dryAmount} look dry: check soil there, then water.`,
    };
  }
  return {
    ...base,
    word: 'Check soil',
    tone: 'amber',
    line:
      dry >= DRY_AMBER_SHARE
        ? `${dryAmount} look dry: check soil there.`
        : 'Some parts are drying: check soil there.',
  };
}

const MAX_PAGE_INSIGHT_LINES = 3;

function pageLines(candidates: readonly (string | null | undefined)[]): string[] {
  const lines: string[] = [];
  for (const candidate of candidates) {
    if (lines.length >= MAX_PAGE_INSIGHT_LINES) break;
    if (candidate === null || candidate === undefined || candidate === '') continue;
    if (!isPlain(candidate) || lines.includes(candidate)) continue;
    lines.push(candidate);
  }
  return lines;
}

function findingBand(
  model: SummaryModel,
  id: SummaryModel['findings'][number]['id'],
): Rated['band'] | null {
  const finding = model.findings.find((f) => f.id === id);
  return finding?.available === false ? null : (finding?.rated.band ?? null);
}

function healthInsights(input: {
  model: SummaryModel;
  cropUnseen: boolean;
  young: boolean;
  status: FarmerStatus;
  sentences: readonly string[];
  cropLine: string;
}): string[] {
  const zone = input.model.map.zones[0] ?? null;
  const zoneName = zone?.name.trim() ?? '';
  const zoneLine =
    zone !== null && zoneName !== '' && words(zoneName).length <= 4
      ? `Walk ${zoneName} first: look for yellow or thin crop.`
      : null;
  const firstSentence = input.sentences[0] ?? '';
  const line1 = input.cropUnseen
    ? 'Satellite could not see your crop clearly.'
    : isPlain(input.cropLine)
      ? input.cropLine
      : isPlain(firstSentence)
        ? firstSentence
        : statusSentences(input.status)[0];
  const line2 = input.cropUnseen
    ? 'Walk the field and check it yourself.'
    : input.young
      ? (input.sentences[1] ?? statusSentences(input.status)[1] ?? zoneLine)
      : (zoneLine ?? 'Walk the lightest parts first.');
  const vsUsual = findingBand(input.model, 'vs_usual');
  const line3 =
    vsUsual === 'bad' || vsUsual === 'medium'
      ? 'This part is weaker than usual for this time.'
      : null;
  return pageLines([line1, line2, line3]);
}

function soilInsights(soil: FarmerMap | null): string[] {
  if (soil === null) {
    return pageLines([
      'Satellite could not check soil wetness clearly.',
      'Press soil with your hand before watering.',
    ]);
  }
  const dryShare = shareOf(soil, 'c');
  const dryingShare = shareOf(soil, 'b');
  const seen = soil.legend.reduce((sum, l) => sum + l.share, 0);
  const dryAcres = soil.legend.find((l) => l.cls === 'c')?.acres ?? null;
  const amount = dryAcres === null || /\d\.\d/.test(dryAcres) ? null : amountOf(soil, 'c');
  const dryLine =
    seen < MIN_SEEN_FOR_WATER
      ? 'Satellite could only see part of the soil.'
      : dryShare >= DRY_AMBER_SHARE
        ? amount !== null
          ? `${capital(amount)} of soil ${amount.endsWith('acres') ? 'look' : 'looks'} dry.`
          : dryShare >= DRY_RED_SHARE
            ? 'Much of the soil looks dry.'
            : 'Some soil looks dry.'
        : dryingShare >= GETTING_DRY_AMBER_SHARE
          ? 'Some soil is drying.'
          : 'Soil has enough water.';
  const marked =
    seen >= MIN_SEEN_FOR_WATER && dryShare >= DRY_AMBER_SHARE
      ? 'Water only marked parts, after the soil check.'
      : null;
  return pageLines([dryLine, 'Press soil from finger depth: if it crumbles, water.', marked]);
}

function waterInsights(model: SummaryModel, waterMap: FarmerMap | null, young: boolean): string[] {
  const youngLine = young ? 'Young crop: bare soil can also look dry.' : null;
  if (waterMap === null) {
    return pageLines(['Satellite could not see leaf water clearly.', youngLine]);
  }
  const seen = waterMap.legend.reduce((sum, l) => sum + l.share, 0);
  if (seen < MIN_SEEN_FOR_WATER) {
    return pageLines(['Satellite could not see leaf water clearly.', youngLine]);
  }
  const band = findingBand(model, 'water');
  const dryByMap =
    shareOf(waterMap, 'c') >= DRY_AMBER_SHARE || shareOf(waterMap, 'b') >= GETTING_DRY_AMBER_SHARE;
  const dryByFinding = band === 'dry' || band === 'bad' || band === 'medium';
  const dry = dryByMap || dryByFinding;
  return pageLines([
    dry ? 'Crop leaves look dry in some parts.' : 'Crop leaves have enough water.',
    dry ? 'Water only the marked parts, if soil is also dry.' : null,
    youngLine,
  ]);
}

/** Days after sowing for wheat's first irrigation (crown root initiation, about 3 weeks). */
const CRI_FROM_DAY = 18;
const CRI_TO_DAY = 30;
const FROST_LOW_C = 4;
const MAX_TILE_WORDS = 16;

function daysAfterSowing(stageText: string | null | undefined): number | null {
  const m = /day\s+(\d+)\s+after sowing/i.exec(stageText ?? '');
  return m === null ? null : Number(m[1]);
}

/** The first-irrigation job for wheat at 18 to 30 days after sowing, unless good rain is due. */
export function criAction(
  crop: string | null,
  days: number | null,
  weather: FarmerWeather,
): FarmerAction | null {
  if (crop === null || !/wheat/i.test(crop) || days === null) return null;
  if (days < CRI_FROM_DAY || days > CRI_TO_DAY) return null;
  const rain3 = rainSum(weather, 3);
  if (rain3 !== null && rain3 >= RAIN_WAIT_MM) return null;
  return {
    icon: 'water',
    what: `First irrigation is due (crop ${String(days)} days old). If not given yet, give a light watering`,
    where: 'Whole field. Do not let water stand',
    byWhen: 'Within 2 days',
    priority: 'high',
  };
}

/** "Frost risk on Mon, Tue. ..." when a night of 4 °C or less is forecast. */
export function frostLine(weather: FarmerWeather): string | null {
  const cold = weather.days
    .filter((d) => d.low !== null && d.low <= FROST_LOW_C)
    .map((d) => shortDay(d.label));
  if (cold.length === 0) return null;
  return `Frost risk on ${orList([...new Set(cold)].slice(0, 3))}. Light evening watering protects crop.`;
}

function weatherTile(weather: FarmerWeather): FarmerTile {
  const base = { id: 'weather', title: 'Weather' } as const;
  if (!weather.available)
    return {
      ...base,
      word: 'No forecast',
      tone: 'grey',
      line: capWords(weather.unavailableText, MAX_TILE_WORDS),
    };
  const total = rainSum(weather, 7);
  const windy = weather.days.filter((d) => d.windy).length;
  const line =
    total === null
      ? 'Rain amount not known.'
      : total < 1
        ? 'No rain this week.'
        : `About ${String(Math.round(total))} mm rain this week.`;
  if (total !== null && total >= RAINY_WEEK_MM)
    return { ...base, word: 'Rainy week', tone: 'amber', line };
  if (windy >= 3)
    return { ...base, word: 'Windy week', tone: 'amber', line: `${line} Spray only on calm days.` };
  return { ...base, word: 'Good for field work', tone: 'good', line };
}

export const NO_CROP_PICTURE =
  'No clear crop picture this time (cloud, or field too small). Walk the field to check.';

const NO_MAPS: FieldMaps = { health: null, soil: null, water: null, change: null };

/**
 * The ML crop-identification section, or null when no ML identification ran.
 * `compareLine` compares the satellite's dominant crop (the first non-"Other" crop, summaries
 * already listing "Other" last) with the crop chosen in setup (`setupCrop`, without any
 * parenthetical); it is null when they match, when no setup crop was given, or when only
 * "Other" was found.
 */
export function buildFarmerMlSection(
  mlResult: MlClusterResult | null | undefined,
  setupCrop: string | null = null,
): FarmerMlSection | null {
  if (mlResult === null || mlResult === undefined) return null;
  const summaries = mlCropSummaries(mlResult);
  if (summaries.length === 0) return null;
  const crops = summaries.map((s) => ({
    crop: s.crop,
    color: safeCropColor(s.cropColor),
    farms: s.farms,
    acres: s.areaHa !== null ? `about ${String(Math.round(s.areaHa * ACRES_PER_HA))} acres` : null,
  }));
  const setup = commonName(setupCrop);
  const dominant = summaries.find((s) => s.crop !== 'Other')?.crop ?? null;
  const compareLine =
    setup === null || dominant === null || dominant.toLowerCase() === setup.toLowerCase()
      ? null
      : `You chose ${setup} for checking. Satellite found ${dominant} in most parts.`;
  return {
    fields: mlFieldCount(mlResult),
    crops,
    otherNote: crops.some((c) => c.crop === 'Other'),
    compareLine,
  };
}

/**
 * The plain "next check" line for page 1, from the summary's next-check date/text (the summary
 * text already starts "Next check: on or after ...", plus reasons, so the date wins when usable).
 * Without a usable date a short plain text is reused — an existing "Next check:" prefix is not
 * repeated — capped so the whole line stays within 12 words. Null when neither gives a plain line.
 */
function farmerNextCheckText(model: SummaryModel): string | null {
  const byDate = longDate(model.nextCheck.date);
  if (byDate !== null) return `Next check: ${byDate}`;
  const raw: unknown = model.nextCheck.text;
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (text === '' || !isPlain(text)) return null;
  const body = text.replace(/^next check:\s*/i, '').trim();
  if (body === '') return null;
  return `Next check: ${capWords(body, 9)}`;
}

/** The farmer report's content, in simple words, from the detailed summary model. */
export function buildFarmerModel(
  model: SummaryModel,
  maps: FieldMaps = NO_MAPS,
  ml: FarmerMlSection | null = null,
  locationText: string | null = null,
): FarmerReportModel {
  const h = model.header;
  const crop = commonName(h.crop) ?? commonName(h.cropCategory);
  const young = isYoungCrop(model);
  const fieldBand = bandOfStatus(model.bottomLine.status);
  // A young crop reads "Good for crop age", unless part of the field is clearly weak.
  // No crop (NDVI) picture for most of the field: never call the crop good or weak.
  const cropUnseen = maps !== NO_MAPS && maps.health === null;
  const status = cropUnseen
    ? STATUS['No clear picture']
    : young && fieldBand !== 'nodata'
      ? statusOfBand(fieldBand === 'bad' ? 'medium' : 'expected')
      : statusOfBand(fieldBand);
  const fromModel = model.bottomLine.sentences.slice(0, 2).filter(isPlain);
  const sentences = cropUnseen
    ? [NO_CROP_PICTURE]
    : young
      ? status.word === 'Needs a look'
        ? [
            'Your crop is young, but some parts look weak.',
            'Walk the marked zones: look for empty patches or yellow plants.',
          ]
        : statusSentences(status)
      : fromModel.length > 0
        ? fromModel
        : statusSentences(status);

  const pictureDate = longDate(h.satelliteDate);
  const compositeDate = longDate(h.periodEnd);
  const picture =
    pictureDate ?? (compositeDate === null ? null : `${compositeDate} (latest clear picture)`);

  const built = buildWeather(model);
  const frost = frostLine(built);
  const weather: FarmerWeather = { ...built, frost };
  const water = waterTile(maps.water, weather);
  const doFirst = model.doFirst.map(toAction);
  const thisWeek = model.thisWeek.map(toAction);
  const cri = criAction(crop, daysAfterSowing(h.stageText), weather);
  // The first irrigation leads; the model's own water jobs then repeat it, so they are left out.
  let jobs =
    cri === null
      ? [...doFirst, ...thisWeek]
      : [cri, ...[...doFirst, ...thisWeek].filter((a) => a.icon !== 'water')];
  const shown = jobs.slice(0, MAX_ACTIONS);
  if (water.tone === 'red' && !shown.some((a) => a.icon === 'water')) {
    const irrigate: FarmerAction = {
      icon: 'water',
      what: 'Water the dry parts. First press soil from 5 cm deep: if it crumbles, water',
      where: 'Red parts of the water map',
      byWhen: 'Within 3 days',
      priority: doFirst.some((a) => a.priority === 'high') ? 'medium' : 'high',
    };
    // After the model's own urgent jobs, so it never pushes them down.
    const urgent = jobs.filter((a) => a.priority === 'high').length;
    jobs = [...jobs.slice(0, urgent), irrigate, ...jobs.slice(urgent)];
  }
  const actions = jobs;
  const finalActions = oneDoFirst(actions.slice(0, MAX_ACTIONS));
  const cropTile: FarmerTile = {
    id: 'crop',
    title: 'Crop health',
    word: status.word,
    tone: status.tone,
    line: capWords(sentences[0] ?? '', MAX_TILE_WORDS),
  };
  const soilMap: FarmerMap | null = maps.soil ?? null;
  const pageInsights = {
    health: healthInsights({
      model,
      cropUnseen,
      young,
      status,
      sentences,
      cropLine: cropTile.line,
    }),
    soil: soilInsights(soilMap),
    water: waterInsights(model, maps.water, young),
  };

  return {
    ml,
    tiles: [cropTile, water, weatherTile(weather)],
    cropUnseen,
    maps: [maps.health, soilMap, maps.water].filter((m): m is FarmerMap => m !== null),
    pageInsights,
    topAction: finalActions[0] ?? null,
    header: {
      title: 'My Field',
      crop,
      area: areaText(h.areaHa),
      sown: longDate(h.sowingDate),
      cropAge: cropAgeText(h.stageText, longDate(h.sowingDate) !== null),
      picture,
      reportDate: longDate(h.generatedAt),
    },
    status,
    sentences,
    nextCheckText: farmerNextCheckText(model),
    locationText,
    youngCrop: young,
    actions: finalActions,
    nothingUrgentText: model.nothingUrgentText ?? 'Nothing urgent this week.',
    weather,
  };
}
