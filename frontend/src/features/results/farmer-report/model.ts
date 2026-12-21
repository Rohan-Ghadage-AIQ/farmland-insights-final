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

/** One of three plain classes on a picture map: a = best, b = middle, c = needs care. */
export type MapClass = 'a' | 'b' | 'c';

export interface FarmerMap {
  readonly id: 'health' | 'water' | 'change';
  /** Radar water maps are a rough guide: they never turn the water box red. */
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
  readonly nothingUrgentText: string;
  readonly weather: FarmerWeather;
  readonly remember: readonly string[];
}
