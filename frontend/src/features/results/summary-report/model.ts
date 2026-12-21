import type { FarmStatus } from '../summary';
import type { FarmerGuide } from './farmer-guide';

/**
 * The contract between the content engine (`build.ts`) and the page renderer (`render.ts`) of the
 * short "Summary and action report". Everything here is already in plain words: the renderer only
 * lays it out and never decides what to say. See docs/summary-report-spec.md.
 */

export type Priority = 'high' | 'medium' | 'low';
export type TodoCategory = 'irrigate' | 'drain' | 'spray' | 'nutrient' | 'scout' | 'other';
export type When = 'today' | 'within_3_days' | 'this_week' | 'next_2_weeks';

/** A rating shown as a word and a symbol (never colour alone). */
export interface Rated {
  /** "Good" / "Medium" / "Bad" for scored items; "Dry" / "Adequate" / "Wet" for radar soil moisture. */
  readonly word: string;
  readonly symbol: string;
  readonly band: 'good' | 'medium' | 'bad' | 'dry' | 'adequate' | 'wet' | 'expected' | 'none';
}

export interface SummaryHeader {
  readonly title: string;
  /** Crop in English and its local name, e.g. "Wheat (Gehu)"; null when no request is known. */
  readonly crop: string | null;
  readonly cropCategory: string | null;
  readonly areaHa: number | null;
  readonly cellCount: number;
  readonly gridSizeM: number | null;
  /** ISO dates (YYYY-MM-DD) or null. */
  readonly periodStart: string | null;
  readonly periodEnd: string | null;
  /** The sowing date given in setup (YYYY-MM-DD), or null when it was not given. */
  readonly sowingDate?: string | null;
  readonly satelliteDate: string | null;
  /**
   * Plain text for the "Satellite picture" fact when it is more than a date: "10 Feb (6 days old)",
   * "average of up to 12 pictures, 1 Nov to 1 Dec", "no usable picture (the 14 Nov pass was hidden
   * by cloud)". The renderer shows it instead of `satelliteDate` whenever it is set.
   */
  readonly satelliteText?: string | null;
  readonly forecastDate: string | null;
  /** One short line, e.g. "Day 45 after sowing: vegetative stage"; absent when there is nothing to say. */
  readonly stageText?: string | null;
  /** One line on the ML crop identification, when the user ran it in the panel; else absent. */
  readonly mlLine?: string | null;
  readonly generatedAt: string;
}

export interface BottomLine {
  readonly status: FarmStatus;
  /** "Healthy" / "Mostly healthy, a few spots to check" / "Mixed" / "Needs attention" / "Not enough data". */
  readonly statusLabel: string;
  /** One or two plain sentences. */
  readonly sentences: readonly string[];
}

export interface TodoItem {
  readonly id: string;
  readonly category: TodoCategory;
  /** One plain sentence: what to do. */
  readonly action: string;
  /** "about 1 in 3 of the field, mostly the north-east part" / "whole field" / "scattered". */
  readonly where: string;
  /** One short phrase from the data, e.g. "leaves look pale". */
  readonly why: string;
  readonly when: When;
  /** "Today" / "Within 3 days (by Wed 2 Dec)" / "This week" / "Next 2 weeks". */
  readonly whenLabel: string;
  readonly priority: Priority;
  /** Distinct cells the item applies to, and all rated cells (for "3 of 8 cells" on small grids). */
  readonly cellCount: number;
  readonly totalCells: number;
}

export interface WatchItem {
  readonly text: string;
}

export interface DayCell {
  readonly label: string; // "Mon 30 Nov"
  readonly tmaxC: number | null;
  readonly tminC: number | null;
  readonly rainMm: number | null;
  readonly windKmh: number | null;
  /** Short word for the day: "Dry", "Rain", "Hot", "Cold nights", "Windy" or "" . */
  readonly flag: string;
}

export interface WeatherSummary {
  readonly available: boolean;
  readonly days: readonly DayCell[];
  readonly pastRainMm: number | null;
  readonly nextRainMm: number | null;
  /** The app's own "good days to irrigate" and "good hours to spray" lines, or null. */
  readonly irrigationLine: string | null;
  readonly sprayLine: string | null;
  /** The forecast's advice messages verbatim. */
  readonly adviceLines: readonly string[];
  /** Shown instead of the strip when `available` is false. */
  readonly unavailableText: string | null;
}

export interface Finding {
  readonly id: 'vigour' | 'vs_usual' | 'water' | 'chlorophyll' | 'terrain';
  readonly title: string;
  /** The one plain sentence from the spec's templates. */
  readonly sentence: string;
  readonly rated: Rated;
  readonly available: boolean;
}

export interface AreaScore {
  /** Plain name: "Crop cover", "Leaf health", "Water", "Weather on the farm", "Rain and heat". */
  readonly name: string;
  readonly rated: Rated;
  /** "0.52" or "–" */
  readonly scoreText: string;
  readonly isFieldWide: boolean;
}

export type CellClass = 'good' | 'medium' | 'bad' | 'nodata';

export interface Zone {
  readonly letter: string; // "A", "B", "C"
  readonly name: string; // "North-east part"
  readonly areaHa: number | null;
  readonly sharePct: number;
  /** What is low there, as words with symbols: "Low crop cover ×", "Dry ○", "Below usual ×". */
  readonly flags: readonly string[];
  /** [lng, lat] of the zone, for placing the letter on the map. */
  readonly centroid: readonly [number, number];
}

export interface MapLegendEntry {
  readonly cls: CellClass;
  readonly symbol: string;
  readonly label: string; // "Good (NDVI 0.6 or more)"
}

export interface MapSpec {
  /** Which layer is drawn; 'none' when nothing can be drawn (the map block is then left out). */
  readonly layer: 'ndvi' | 'rsm' | 'none';
  readonly caption: string;
  /** One entry per grid cell, keyed by the cell's `grid_id` (same order as the analysis). */
  readonly cells: readonly { readonly id: number | string; readonly cls: CellClass }[];
  readonly legend: readonly MapLegendEntry[];
  /** Print-safe mark inside Bad cells (set only when there are 200 cells or fewer). */
  readonly markBadCells: boolean;
  readonly zones: readonly Zone[];
  /** "Scattered spots (6% of the field)" or null. */
  readonly scatteredNote: string | null;
}

export interface NotChecked {
  readonly what: string;
  readonly reason: string;
}

export interface Confidence {
  readonly level: 'High' | 'Medium' | 'Low';
  /** "Confidence: Medium. One clear picture from 20 Nov (10 days old); 12% hidden by cloud." */
  readonly line: string;
  /** Always the "satellite sees leaf colour and soil wetness only" sentence. */
  readonly limit: string;
}

export interface NextCheck {
  /** ISO date or null. */
  readonly date: string | null;
  readonly text: string;
}

export interface SummaryModel {
  readonly header: SummaryHeader;
  readonly bottomLine: BottomLine;
  /** Items 1 to 3 (boxed "Do this first"), then 4 to 7 ("This week"). Same order as the spec. */
  readonly doFirst: readonly TodoItem[];
  readonly thisWeek: readonly TodoItem[];
  /** Shown when there is nothing urgent, in place of the to-do boxes. */
  readonly nothingUrgentText: string | null;
  readonly watch: readonly WatchItem[];
  readonly weather: WeatherSummary;
  readonly findings: readonly Finding[];
  readonly areaScores: readonly AreaScore[];
  readonly map: MapSpec;
  readonly notChecked: readonly NotChecked[];
  readonly confidence: Confidence;
  readonly nextCheck: NextCheck;
  readonly glossary: readonly { readonly term: string; readonly meaning: string }[];
  readonly disclaimer: string;
  /** From `index_mode`: set when the reference-platform method was used. */
  readonly methodNote: string | null;
  /** "How to read this report", printed after the two main pages; left out when absent. */
  readonly guide?: FarmerGuide | null;
}
