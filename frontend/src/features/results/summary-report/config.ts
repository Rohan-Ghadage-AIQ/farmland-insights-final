/**
 * Every cut-off the short "Summary and action report" uses that is NOT already in the app's code.
 *
 * PROPOSALS: the remote sensing and farm experts suggested these numbers (docs/summary-report-spec.md,
 * decision 6 and flags F1 to F7). None is validated against field data yet. They live here, and only
 * here, so they are easy to find and change. Nothing else in `summary-report/` hard-codes them.
 *
 * Cut-offs that already exist elsewhere are reused from there, never copied:
 * the Good / Medium / Bad bands of each index (`report-indices.ts`), the rating bands of the area
 * scores (`ratings.ts`) and the "a few spots / parts / most" shares of `summary.ts` (repeated below
 * as named constants only because `summary.ts` keeps them inline; do not change them on their own).
 */

// ---------------------------------------------------------------------------------------------
// Shares of the field (same values as `summarizeFarm` in summary.ts: 25% and 75%)
// ---------------------------------------------------------------------------------------------

/** From this share of Bad area on, an index is lowered one band ("parts of the field are bad"). */
export const BAD_SHARE_LOWERS_BAND = 0.25;

/** From this share of Bad area on, the whole field counts as bad ("most of the field"). */
export const ALL_BAD_SHARE = 0.75;

// ---------------------------------------------------------------------------------------------
// How much of the field must be mapped for a figure to be shown (spec section 5)
// ---------------------------------------------------------------------------------------------

/** PROPOSAL. An item that covers less of the field than this is "partly hidden" and gets no band. */
export const PARTLY_HIDDEN_BELOW_COVERAGE = 0.5;

/** PROPOSAL. An item that covers less of the field than this is treated as not available. */
export const NOT_AVAILABLE_BELOW_COVERAGE = 0.2;

// ---------------------------------------------------------------------------------------------
// Confidence (spec Part B section 3). Start High; lower one step for each reason.
// ---------------------------------------------------------------------------------------------

/** PROPOSAL. More than this share of the field hidden by cloud lowers confidence one step. */
export const CLOUD_LOWERS_CONFIDENCE = 0.2;

/** PROPOSAL. More than this share hidden by cloud makes the confidence Low. */
export const CLOUD_MAKES_LOW = 0.5;

/** PROPOSAL. A satellite picture older than this many days lowers confidence one step. */
export const STALE_PICTURE_DAYS = 30;

/** PROPOSAL. A field smaller than this (hectares) lowers confidence one step. */
export const SMALL_FIELD_HA = 0.5;

/** The most pictures the backend averages when no single pass is chosen (composite). */
export const COMPOSITE_MAX_SCENES = 12;

// ---------------------------------------------------------------------------------------------
// Tiny fields (spec Part B section 5)
// ---------------------------------------------------------------------------------------------

/** PROPOSAL. Below this area (hectares) the field is tiny: no zone table, no terrain. */
export const TINY_FIELD_HA = 1;

/** PROPOSAL. This many cells or fewer is a tiny field whatever its area. */
export const TINY_FIELD_CELLS = 3;

// ---------------------------------------------------------------------------------------------
// Anomaly: "below usual" (flag F5)
// ---------------------------------------------------------------------------------------------

/** PROPOSAL. "Below usual" needs the z-score at or under this ... */
export const BELOW_USUAL_Z = -1;

/** PROPOSAL. ... AND the NDVI difference from usual at or under this (the z-score alone is noisy). */
export const BELOW_USUAL_DIFFERENCE = -0.05;

/** The comparison with earlier years needs at least this many earlier years. */
export const HISTORY_MIN_YEARS = 3;

// ---------------------------------------------------------------------------------------------
// Water and radar soil moisture
// ---------------------------------------------------------------------------------------------

/** PROPOSAL. Above this mean NDVI a dense crop hides the radar soil signal (the note is added). */
export const DENSE_CROP_NDVI = 0.6;

/** PROPOSAL. At least this share of the field wet is worth saying ("wet", never "good"). */
export const WET_NOTE_SHARE = 0.25;

// ---------------------------------------------------------------------------------------------
// Vigour and chlorophyll side notes
// ---------------------------------------------------------------------------------------------

/** PROPOSAL. Below this mean NDVI bare soil shows, so the soil-corrected reading is mentioned. */
export const BARE_SOIL_NDVI = 0.3;

/** PROPOSAL. From this mean NDVI on, NDVI levels off and leaf chlorophyll is the better check. */
export const NDVI_LEVELS_OFF = 0.8;

/** PROPOSAL. From this mean NDVI on, the unrated chlorophyll index adds its "relatively lower" area. */
export const DENSE_CANOPY_NDVI = 0.6;

/** PROPOSAL. The "relatively lower" area of the unrated index is the weakest quarter of the cells. */
export const RELATIVELY_LOWER_SHARE = 0.25;

// ---------------------------------------------------------------------------------------------
// Terrain (flag F6)
// ---------------------------------------------------------------------------------------------

/** PROPOSAL. A cell is a "low spot" only when it sits this many metres (or more) below its surroundings. */
export const TERRAIN_LOW_SPOT_M = -2;

/** PROPOSAL. A mean slope of this many degrees or more is "sloping"; below it the ground is "flat". */
export const TERRAIN_SLOPING_DEG = 2;

// ---------------------------------------------------------------------------------------------
// Map and zones (spec Part B section 2)
// ---------------------------------------------------------------------------------------------

/** PROPOSAL. The print-safe mark inside Bad cells is drawn only for this many cells or fewer. */
export const MARK_BAD_CELLS_MAX = 200;

/** PROPOSAL. A zone must hold at least this share of the field. */
export const ZONE_MIN_SHARE = 0.05;

/** PROPOSAL. At most this many zones are listed; the rest become "scattered spots". */
export const MAX_ZONES = 3;

/** PROPOSAL. Bad area outside the zones is mentioned as "scattered spots" from this share of the field. */
export const SCATTERED_MIN_SHARE = 0.01;

/** PROPOSAL. A flag (dry, below usual, pale leaves) is shown for a zone when this share of it has a reading. */
export const ZONE_FLAG_COVERAGE = 0.5;

/** PROPOSAL. A patch spanning this share of the field's width or height is called a "strip". */
export const STRIP_SPAN = 2 / 3;

/** PROPOSAL. A weak area counts as "the same area as zone A" when this share of it lies in that zone. */
export const SAME_AREA_OVERLAP = 0.5;

/** PROPOSAL. Two cells touch when their corners are closer than this (degrees, about 0.1 m). */
export const TOUCH_TOLERANCE_DEG = 1e-6;

// ---------------------------------------------------------------------------------------------
// Radar and optical disagreeing about crop cover
// ---------------------------------------------------------------------------------------------

/**
 * PROPOSAL. Radar and the optical picture "disagree" about crop cover when one reads Good and the
 * other Bad on at least this share of the field each (radar crop index against NDVI). Typical case:
 * radar sees dense stubble or weeds (Good) while the optical picture sees bare, pale ground (Bad).
 */
export const RADAR_OPTICAL_DISAGREE_SHARE = 0.5;
