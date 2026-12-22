import type { TodoCategory } from './model';

/**
 * Reads the backend's advisory sentences (docs/summary-report-spec.md Part A, sections 0, 2 and 4):
 * tells routine ones from real jobs, sorts a job into a category by keyword, and rewrites it in
 * plain words (pounds per acre to kilograms per hectare, no jargon). Pure functions on text only.
 */

/** 1 lb/ac = 1.12 kg/ha. */
export const KG_HA_PER_LB_AC = 1.12;
const CM_PER_INCH = 2.54;

/** Metrics that are never a farm job: accumulated weather and heat units. */
export const NOT_A_FARM_ACTION: ReadonlySet<string> = new Set(['crti', 'gdd', 'rwi']);

/** Metrics the backend has dropped. An older server may still send them; they are ignored. */
export const RETIRED_METRICS: ReadonlySet<string> = new Set(['payout']);

// ---------------------------------------------------------------------------------------------
// Routine texts
// ---------------------------------------------------------------------------------------------

const ROUTINE_STARTS: readonly RegExp[] = [
  /^(maintain|monitor|routine|standard|continue|review|flourishing|excellent|adequate|healthy)\b/,
  /^(normal|keep|prepare|optimal|stable|good|ideal)\b/,
  // Stage notes from the server ("No sowing action: crop is at the vegetative stage") are information, not jobs.
  /^no (change|action|further|thermal|drought|insurance|sowing|nitrogen)\b/,
  /^high (yield|transpiration|quality)\b/,
  /^check\b.*\b(daily|weekly)\b/,
  /^irrigate when\b/,
];

/** Words that make a clause a job. A text with none of them only describes the field. */
const ACTION_WORDS =
  /\b(apply|irrigat\w*|spray\w*|scout\w*|check|assess|identify|stop|clear|drain\w*|pump|hold|delay|wait|reduce|increase|add|initiate|execute|trigger|activate|allocate|adjust|cool\w*|prune|re-?sow\w*|reseed\w*|broadcast|inoculate|maximi[sz]e|verify|evaluate|consider|document|topdress\w*|foliar|folair|rescue|emergency|mist\w*|supplement\w*|inspect|ground-?truth|fix|plant\w*|sow\w*|water\w*|fertili[sz]\w*|mulch|provide|protect|avoid|remove|limit|boost|spot|vra|feed\w*|fungicide|ventilat\w*)\b/i;

/** A clause that opens with an index name only describes the reading ("SWDI exceeds the trigger"). */
const READING_CLAUSE =
  /^(SWDI|RFDI|DPSVI|DPRVI|RVI|CSI|SAR|GDD|CRTI|RWI|NDVI|NDRE|SAVI|CMI|SPEI|SPI|NDMI|EVI)\b/;

const isDoing = (clause: string): boolean =>
  ACTION_WORDS.test(clause) && !READING_CLAUSE.test(clause);

const clausesOf = (text: string): string[] =>
  text
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part !== '');

/**
 * True for advice that asks for no job: "Maintain current irrigation", "Routine scout ...",
 * "Standard ...", "No change", "Monitor ...", "Check ... daily", "Flourishing ...", "High yield ...",
 * and texts that only describe the field. Such texts feed "How the field is doing", never the to-do list.
 */
export function isRoutineAdvice(text: string): boolean {
  const clauses = clausesOf(text.toLowerCase());
  if (clauses.length === 0) return true;
  if (clauses.some((clause) => ROUTINE_STARTS.some((pattern) => pattern.test(clause)))) return true;
  return !clauses.some((clause) => ACTION_WORDS.test(clause));
}

// ---------------------------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------------------------

const DRAIN =
  /\b(drain\w*|waterlogg\w*|pump out|saturat\w*|surplus|excess (moisture|water|rain)|hold irrigation)\b|\bstop\b[^;]*\b(water|irrigation)\b|\bclear\b[^;]*\bdrains?\b/i;
const FOLIAR = /\b(foliar|folair)\b/i;
/** Walk-and-look texts name possible causes ("water, nutrients, pests"); they are checks, not jobs. */
const SCOUT_PHRASE =
  /\b(walk (this|the) (area|field|spot)|look for the cause|satellite cannot tell|show a sample to your kvk)\b/i;
const SCOUT_START = /^(scout|check|assess|identify|ground-?truth|inspect|verify|evaluate|test)\b/i;
const SPRAY = /\b(spray\w*|fungicide|pesticide|herbicide|blight|sclerotinia|prophylactic\w*)\b/i;
const IRRIGATE_STRICT = /\birrigat\w*/i;
const NUTRIENT =
  /\b(urea|topdress\w*|fertili[sz]\w*|sulfur|sulphur|zinc|micronutrient\w*|nutrient\w*|nitrogen|biostimulant\w*|inoculate|feeding)\b|\bN\b|\bn-(apps?|feed|rescue)\b/i;
const IRRIGATE_LOOSE =
  /\b(water\w*|drip|mist\w*|cool(ing)?|moisture|hydration|supplement\w*|rain shortfall)\b/i;
const SCOUT_LOOSE = /\b(scout\w*|ground-?truth|identify|assess|inspect|verify|evaluate|check)\b/i;

/** The kind of job a (non-routine) advisory text is, by keyword. */
export function classifyAdvice(text: string): TodoCategory {
  const clauses = clausesOf(text);
  // Judge the clauses that say what to do; a first clause such as "Saturation risk" only describes.
  const doing = clauses.filter(isDoing);
  const subject = (doing.length > 0 ? doing : clauses).join('; ');
  if (DRAIN.test(subject)) return 'drain';
  if (SCOUT_PHRASE.test(text)) return 'scout';
  if (FOLIAR.test(subject)) return 'nutrient';
  if (SCOUT_START.test(subject)) return 'scout';
  if (SPRAY.test(subject)) return 'spray';
  if (IRRIGATE_STRICT.test(subject)) return 'irrigate';
  if (NUTRIENT.test(subject)) return 'nutrient';
  if (IRRIGATE_LOOSE.test(subject)) return 'irrigate';
  if (SCOUT_LOOSE.test(subject)) return 'scout';
  return 'other';
}

/** A foliar feed is sprayed, so it follows the same spray-hours rule as a spray. */
export function isFoliar(text: string): boolean {
  return FOLIAR.test(text);
}

/** Texts that hold, delay or cut back a feed instead of adding one ("Stop further N applications"). */
export function isHoldNutrient(text: string): boolean {
  return /^(stop|delay|reduce|no|prune|wait)\b/i.test(text.trim());
}

const STAGE_WORDS =
  /\b(sow\w*|re-?sow\w*|late[- ]season|early season|pollen|grain fill|flower\w*|blossom\w*|seeding|prune|pruning|bloom|pod|plant(ing)?|germination|seedling|emergence|tuberization|fruit set)\b/i;

/** Advice that only fits one growth stage. The app does not know the stage, so a caveat is added. */
export function isStageSpecific(text: string): boolean {
  return STAGE_WORDS.test(text) && !/\b(stage|if the crop)\b/i.test(text);
}

export const STAGE_CAVEAT = 'only if your crop is at this stage';

// ---------------------------------------------------------------------------------------------
// Plain words
// ---------------------------------------------------------------------------------------------

const capitalise = (text: string): string =>
  text === '' ? text : text.charAt(0).toUpperCase() + text.slice(1);

const kgPerHa = (lbPerAcre: number): string =>
  `${String(Math.round(lbPerAcre * KG_HA_PER_LB_AC))} kg/ha`;

function convertUnits(text: string): string {
  return (
    text
      // 15 lb/ac, 15 lb per acre, and a bare "15 lb" or "(10lb)" (the advice means per acre)
      .replace(/(\d+(?:\.\d+)?)\s*lb\s*(?:\/\s*ac(?:re)?|per acre)?(?![\w/])/gi, (_m, n: string) =>
        kgPerHa(Number(n)),
      )
      .replace(
        /(\d+(?:\.\d+)?)\s*inch(?:es)?\b/gi,
        (_m, n: string) => `${String(Math.round(Number(n) * CM_PER_INCH))} cm`,
      )
      .replace(/(\d)(mm|cm|m)\b/g, '$1 $2')
  );
}

/** "VRA ..." means "only on the weak zones". */
function expandVra(text: string): string {
  if (!/\bVRA\b/i.test(text)) return text;
  let s = text.replace(/^(?:targeted|execute|apply)\s+(?=VRA\b)/i, '');
  s = s.replace(/\bVRA\b[\s-]*/i, '');
  if (/^seeding check/i.test(s)) {
    s = 'Check seeding';
  } else {
    s = `Apply ${s}`.replace(/\bApply fertili[sz]ation\b/i, 'Apply fertiliser');
    s = s.replace(
      /\s+(?:to|for|in|on)\s+(?:the\s+)?[\w-]+(?:\s+[\w-]+)*?\s+(?:zones?|spots?)\b/i,
      '',
    );
  }
  return `${s} only on the weak zones`;
}

const INDEX_NAMES =
  /\b(SWDI|RFDI|DPSVI|DPRVI|RVI|CSI|SAR|GDD|CRTI|RWI|NDVI|NDRE|SAVI|CMI|SPEI|SPI|NDMI|EVI)\b/g;

/** The plain job for "is the crop there?" advice (and what a mostly bare field always asks for first). */
export const STAND_CHECK_TEXT = 'Walk the field and check how well the crop has come up';
const STAND_CHECK_LOWER = 'walk the field and check how well the crop has come up';

export const isStandCheck = (action: string): boolean => action.startsWith(STAND_CHECK_TEXT);

function expandJargon(text: string): string {
  return text
    .replace(/\bwhen MAD hits \d+%/gi, 'when much usable soil water is used')
    .replace(/\bMAD\b/g, 'the allowed water loss')
    .replace(/\bBER\b/g, 'fruit-end problem')
    .replace(/\bAWC\b/g, 'soil water holding capacity')
    .replace(/\bETc\b/g, 'crop water use')
    .replace(/\bVPD spikes?\b/gi, 'very dry air')
    .replace(/\bUAV\b/g, 'drone')
    .replace(/\bSCN\b/g, 'root problem')
    .replace(/\bFolair\b/gi, 'foliar')
    .replace(/\bN-apps?\b/gi, 'nitrogen applications')
    .replace(/\bN-(\w+)/g, 'nitrogen $1')
    .replace(/\bN\b/g, 'nitrogen')
    .replace(INDEX_NAMES, 'the satellite reading')
    .replace(/\bscout for establishment issues\b/gi, STAND_CHECK_LOWER)
    .replace(/\bverify crop (?:stand|establishment)\b/gi, STAND_CHECK_LOWER)
    .replace(
      /\bincrease (?:watering|irrigation) (?:cycles|frequency)\b/gi,
      'water more often than now',
    )
    .replace(/\bincrease drip frequency\b/gi, 'run the drip system more often')
    .replace(/\bmicronutrients? foliar\b/gi, 'micronutrient foliar spray');
}

/**
 * The job in plain words: only the clauses that say what to do, pounds per acre as kilograms per
 * hectare, jargon spelled out, one capital letter and no full stop at the end.
 */
export function plainActionText(text: string): string {
  const clauses = clausesOf(text);
  const doing = clauses.filter(isDoing);
  const kept = (doing.length > 0 ? doing : clauses).map((clause) =>
    /^(foliar|folair)\b/i.test(clause)
      ? `Apply ${clause.charAt(0).toLowerCase()}${clause.slice(1)}`
      : clause,
  );
  const joined = expandJargon(expandVra(convertUnits(kept.join('; '))));
  return capitalise(
    joined
      .replace(/\s+/g, ' ')
      .replace(/\s+([;,)])/g, '$1')
      .replace(/[.\s]+$/, '')
      .trim(),
  );
}

/**
 * A share of the field in plain words: "about 1 in 3 of the field", "nearly all of the field",
 * "a small part of the field (about 5%)". `who` is what the share is of ("the field", "your field").
 * Callers say "all" themselves for exactly 100%.
 */
export function shareWords(share: number, who = 'the field'): string {
  if (share >= 0.95) return `nearly all of ${who}`;
  if (share >= 0.825) return `about 9 in 10 of ${who}`;
  if (share >= 0.708) return `about 3 in 4 of ${who}`;
  if (share >= 0.583) return `about 2 in 3 of ${who}`;
  if (share >= 0.417) return `about half of ${who}`;
  if (share >= 0.292) return `about 1 in 3 of ${who}`;
  if (share >= 0.225) return `about 1 in 4 of ${who}`;
  if (share >= 0.15) return `about 1 in 5 of ${who}`;
  return `a small part of ${who} (about ${String(Math.max(1, Math.round(share * 100)))}%)`;
}
