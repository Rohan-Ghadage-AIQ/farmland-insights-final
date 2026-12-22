/**
 * The 2-page "Farmer report" (docs/farmer-report-2page-spec.md): field condition, what to do and
 * the weather, in simple words. Built from the `SummaryModel`; the renderer only lays it out.
 */

/** The only status words the farmer sees, plus grey for "no clear picture". */
export type FarmerTone = 'good' | 'amber' | 'red' | 'grey';

export interface FarmerStatus {
  readonly word: 'Good' | 'Good for crop age' | 'Needs a look' | 'Check now' | 'No clear picture';
  readonly tone: FarmerTone;
}

export interface FarmerHeader {
  readonly title: string;
  readonly crop: string | null;
  /** "38 acres (15.4 ha)" or null. */
  readonly area: string | null;
  /** "15 Nov 2026" (the sowing date given in setup) or null. */
  readonly sown: string | null;
  /** "Day 25 after sowing" or null. */
  readonly cropAge: string | null;
  /** "10 Dec 2026" or "10 Dec 2026 (latest clear picture)" or null. */
  readonly picture: string | null;
  readonly reportDate: string | null;
}

/** The picture shown next to a job. */
export type ActionIcon = 'water' | 'drain' | 'spray' | 'feed' | 'walk' | 'other';

export interface FarmerAction {
  readonly icon: ActionIcon;
  readonly what: string;
  readonly where: string;
  readonly byWhen: string;
  readonly priority: 'high' | 'medium' | 'low';
}

export interface FarmerDay {
  /** "Fri 11 Dec" */
  readonly label: string;
  readonly high: number | null;
  readonly low: number | null;
  /** Whole millimetres; 0 means no rain. */
  readonly rainMm: number | null;
  readonly windy: boolean;
}

export interface FarmerWeather {
  readonly available: boolean;
  readonly days: readonly FarmerDay[];
  /** At most 3 lines. */
  readonly advice: readonly string[];
  /** "Frost risk on Mon: ..." when a night of 4 °C or less is forecast, else null. */
  readonly frost?: string | null;
  readonly unavailableText: string;
}

/**
 * One of three plain classes on a picture map: a = top end of each map's scale, b =
 * middle, c = bottom end. Top means healthiest for health/water, but merely wettest
 * (not "best") for soil.
 */
export type MapClass = 'a' | 'b' | 'c';

/**
 * Plant/layman one-liners per map page (health, soil, water). Shown when that page's map
 * could not be drawn (not seen), so each page still answers its question in words.
 */
export interface FarmerPageInsights {
  readonly health: readonly string[];
  readonly soil: readonly string[];
  readonly water: readonly string[];
}

export interface FarmerMap {
  /**
   * Which picture page this is. `soil` is the radar soil-moisture page (RSM, relative to
   * this field's own past two years); `water` is now leaf water only (NDMI). `change` is
   * kept in the union for compatibility: it is no longer a farmer page (see `layers.ts`).
   */
  readonly id: 'health' | 'soil' | 'water' | 'change';
  /**
   * Radar soil maps are a rough guide: they never turn the water box red. Only `soil`
   * is drawn from radar now; health, water and change are optical.
   */
  readonly source: 'optical' | 'radar';
  readonly title: string;
  /** The farmer's question the map answers. */
  readonly question: string;
  /** Class of each cell, keyed by `grid_id`; missing cells are drawn as "not seen". */
  readonly cells: Readonly<Record<string, MapClass>>;
  readonly legend: readonly {
    readonly cls: MapClass;
    readonly word: string;
    readonly fill: string;
    /** 0 to 1 of the whole field (cloud-covered land counts as not seen). */
    readonly share: number;
    /** "27 acres" or null without a field size. */
    readonly acres: string | null;
  }[];
  /** Acres hidden by cloud or without data ("3 acres"), or null without a field size. */
  readonly unseenAcres: string | null;
  readonly markers: readonly {
    readonly text: string;
    readonly centroid: readonly [number, number];
  }[];
  readonly note: string;
}

/** A big traffic-light box at the top of page 1. */
export interface FarmerTile {
  readonly id: 'crop' | 'water' | 'weather';
  readonly title: string;
  readonly word: string;
  readonly tone: FarmerTone;
  readonly line: string;
}

export interface FarmerMlCropRow {
  readonly crop: string;
  readonly color: string;
  readonly farms: number;
  readonly acres: string | null;
}

export interface FarmerMlSection {
  readonly fields: number;
  readonly crops: readonly FarmerMlCropRow[];
  readonly otherNote: boolean;
  /**
   * One short line when the satellite's dominant crop differs from the crop chosen in setup
   * for checking, e.g. "You chose Cotton for checking. Satellite found Wheat in most parts.";
   * null when they match, when no setup crop was given, or when only "Other" was found.
   */
  readonly compareLine: string | null;
}

export interface FarmerReportModel {
  readonly ml: FarmerMlSection | null;
  readonly tiles: readonly FarmerTile[];
  /** True when the crop health map could not be drawn (too little NDVI). */
  readonly cropUnseen: boolean;
  readonly maps: readonly FarmerMap[];
  readonly header: FarmerHeader;
  readonly status: FarmerStatus;
  /** One or two short sentences. */
  readonly sentences: readonly string[];
  readonly youngCrop: boolean;
  /** At most 3. */
  readonly actions: readonly FarmerAction[];
  /** The first (highest-priority) action, or null when no action is needed. */
  readonly topAction: FarmerAction | null;
  /** One-liners for the health / soil / water pages, used when a page's map is missing. */
  readonly pageInsights: FarmerPageInsights;
  /**
   * The plain page-1 "next check" line, e.g. "Next check: 8 Dec 2026" (at most 12 words),
   * or null when the summary gives neither a usable date nor a short plain text.
   */
  readonly nextCheckText: string | null;
  /**
   * The plain location line for page 1's map, e.g. "Location: 22.4936 N, 72.0047 E"
   * (the farm bbox centre at 4 decimal places, so it can be copied into phone maps),
   * or null when the farm has no usable coordinates.
   */
  readonly locationText: string | null;
  readonly nothingUrgentText: string;
  readonly weather: FarmerWeather;
}
