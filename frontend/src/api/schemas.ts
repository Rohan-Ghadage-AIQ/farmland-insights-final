import { z } from 'zod';
import type { components } from './generated/openapi';

/**
 * Runtime validation for every backend response. Shapes follow `generated/openapi.d.ts` and
 * the notes in docs/API_CONTRACT.md; `schemas.types.test.ts` fails the type check if the two
 * drift apart. Optional/nullable fields are normalised with `.default(...)` so consumers
 * never see `undefined`.
 */

export const healthResponseSchema = z.object({ status: z.literal('ok') });

export const authTokenResponseSchema = z.object({
  user_id: z.string(),
  email: z.string(),
  access_token: z.string().min(1),
  token_type: z.string().default('bearer'),
  expires_in_minutes: z.number().positive(),
});

export const whoAmIResponseSchema = z.object({
  user_id: z.string(),
  email: z.string().nullable().default(null),
  active_org_id: z.string().nullable().default(null),
});

const positionSchema = z.union([
  z.tuple([z.number(), z.number()]),
  z.tuple([z.number(), z.number(), z.number()]),
]);

const polygonSchema = z.object({
  type: z.literal('Polygon'),
  coordinates: z.array(z.array(positionSchema)),
});

const multiPolygonSchema = z.object({
  type: z.literal('MultiPolygon'),
  coordinates: z.array(z.array(z.array(positionSchema))),
});

/** Grid cells are clipped to the farm outline, so edge cells can be multi-part (section 1). */
const cellGeometrySchema = z.discriminatedUnion('type', [polygonSchema, multiPolygonSchema]);

/** `Structural`..`Agro_Meteo` are always all present; a missing input scores 0.0, never null. */
const cpiScoresSchema = z.object({
  Structural: z.number(),
  Chlorophyll: z.number(),
  Water_Drought: z.number(),
  Environmental: z.number(),
  Agro_Meteo: z.number(),
});

export const gridFeatureSchema = z.object({
  type: z.literal('Feature'),
  id: z.union([z.string(), z.number()]).nullable().default(null),
  geometry: cellGeometrySchema,
  properties: z.object({
    // Section 4.6: the backend can send an int or a string.
    grid_id: z.union([z.string(), z.number()]),
    // Measured AND derived indices (section 4.1); farm-level weather repeats across cells (4.4).
    raw_metrics: z.record(z.string(), z.number()).default({}),
    cpi_scores: cpiScoresSchema,
    // Can contain entries for metrics with no value (section 4.3); the domain layer filters.
    advisories: z.record(z.string(), z.string()).default({}),
  }),
});

const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** Which satellite passes the per-cell indices came from; null when every pass was combined. */
export const imageryInfoSchema = z.object({
  image_date: isoDateSchema.nullable().default(null),
  optical_date: isoDateSchema.nullable().default(null),
  radar_date: isoDateSchema.nullable().default(null),
});

/** A small picture (RGB, enhanced RGB or DEM) with the map bounds to place it. */
export const imageLayerSchema = z.object({
  id: z.enum(['rgb', 'rgb_enhanced', 'dem']),
  date: isoDateSchema.nullable().default(null),
  /** `[west, south, east, north]` in longitude/latitude. */
  bounds: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  width: z.number(),
  height: z.number(),
  /** The PNG file, base64 encoded, without a `data:` prefix. */
  png_base64: z.string(),
  legend_min: z.number().nullable().default(null),
  legend_max: z.number().nullable().default(null),
  legend_unit: z.string().nullable().default(null),
  description: z.string().nullable().default(null),
});

/** What the radar soil moisture (RSM) values rest on. */
export const radarInfoSchema = z.object({
  date: isoDateSchema.nullable().default(null),
  orbit: z.number().nullable().default(null),
  reference_passes: z.number().default(0),
  reference_months: z.number().default(0),
  confidence: z.enum(['normal', 'low', 'unavailable']).default('unavailable'),
  reasons: z.array(z.string()).default([]),
});

/** State of the field's NDVI history, behind the NDVI anomaly. */
export const historyInfoSchema = z.object({
  status: z.enum(['ready', 'building', 'not_started', 'unavailable']).default('unavailable'),
  field_key: z.string().nullable().default(null),
  years_used: z.number().default(0),
  observations: z.number().default(0),
  window_days: z.number().default(0),
  baseline_ndvi: z.number().nullable().default(null),
  baseline_sd: z.number().nullable().default(null),
  assumption: z.string().nullable().default(null),
  reasons: z.array(z.string()).default([]),
});

/** Whether per-cell terrain numbers are given for this field. */
export const terrainInfoSchema = z.object({
  field_area_ha: z.number(),
  min_field_area_ha: z.number(),
  per_cell_available: z.boolean(),
  dem_resolution_m: z.number().default(30),
  source: z.string().default('Copernicus DEM GLO-30 (surface model)'),
  note: z.string().nullable().default(null),
});

/** The crop category keys, including the model's `fibre_cash_crops` (crop-type responses only). */
const CROP_CATEGORY_VALUES = [
  'cereals_c3_temperate',
  'cereals_c4_tropical',
  'fibre_cash_crops',
  'fruits_orchard',
  'fruits_tropical',
  'legumes_cool_season',
  'legumes_warm_season',
  'oilseeds_cool',
  'oilseeds_warm',
  'tubers_temperate',
  'tubers_tropical',
  'vegetables_cool',
  'vegetables_warm',
] as const;

/** One crop class and the model's probability for it. */
export const cropProbabilitySchema = z.object({
  crop: z.string(),
  /** Null for the model's 'Other' class. */
  crop_category: z.enum(CROP_CATEGORY_VALUES).nullable().default(null),
  probability: z.number(),
});

/** The crop-type model's answer for one field. */
export const cropTypeInfoSchema = z.object({
  predicted_crop: z.string(),
  /** Advisory category of the predicted crop; null for 'Other'. */
  predicted_crop_category: z.enum(CROP_CATEGORY_VALUES).nullable().default(null),
  confidence: z.number(),
  probabilities: z.array(cropProbabilitySchema).default([]),
  season_window_start: isoDateSchema,
  season_window_end: isoDateSchema,
  model_version: z.string(),
  field_key: z.string().nullable().default(null),
  notes: z.array(z.string()).default([]),
  reasons: z.array(z.string()).default([]),
});

export const analysisResponseSchema = z.object({
  type: z.literal('FeatureCollection'),
  features: z.array(gridFeatureSchema).min(1),
  imagery: imageryInfoSchema.nullable().default(null),
  /** How the optical indices were computed; null from servers that predate the option. */
  index_mode: z.enum(['standard', 'farmonaut']).nullable().default(null),
  /** Picture layers; empty from servers that predate them or when none could be made. */
  layers: z.array(imageLayerSchema).default([]),
  radar: radarInfoSchema.nullable().default(null),
  history: historyInfoSchema.nullable().default(null),
  terrain: terrainInfoSchema.nullable().default(null),
  crop_type: cropTypeInfoSchema.nullable().default(null),
  crop_type_reason: z.string().nullable().default(null),
});

/** One day of weather, forecast or observed. */
export const weatherDaySchema = z.object({
  date: isoDateSchema,
  temp_min_c: z.number().nullable().default(null),
  temp_max_c: z.number().nullable().default(null),
  rain_mm: z.number().nullable().default(null),
  rain_probability_max: z.number().nullable().default(null),
  humidity_mean_pct: z.number().nullable().default(null),
  wind_max_kmh: z.number().nullable().default(null),
  wind_gust_max_kmh: z.number().nullable().default(null),
  et0_mm: z.number().nullable().default(null),
  soil_moisture_m3m3: z.number().nullable().default(null),
  weather_code: z.number().nullable().default(null),
  summary: z.string().default(''),
});

export const sprayWindowSchema = z.object({
  date: isoDateSchema,
  start_hour: z.number(),
  end_hour: z.number(),
});

export const forecastAdviceSchema = z.object({
  rule: z.enum([
    'hold_irrigation',
    'irrigation_window',
    'spray_window',
    'heat_warning',
    'cold_warning',
  ]),
  severity: z.enum(['info', 'advice', 'warning']),
  message: z.string(),
  dates: z.array(isoDateSchema).default([]),
});

/** POST /forecast: 7 days ahead, the past 5 days, and the advice that follows. */
export const forecastResponseSchema = z.object({
  latitude: z.number(),
  longitude: z.number(),
  timezone: z.string(),
  generated_at: z.string(),
  forecast: z.array(weatherDaySchema).default([]),
  past: z.array(weatherDaySchema).default([]),
  advice: z.array(forecastAdviceSchema).default([]),
  spray_windows: z.array(sprayWindowSchema).default([]),
  rules: z.record(z.string(), z.number()).default({}),
});

export const historyBuildResponseSchema = z.object({
  field_key: z.string(),
  status: z.enum(['queued', 'building', 'ready', 'unavailable']),
  message: z.string().default(''),
});

/** One day a satellite photographed the farm (POST /satellite-dates). */
export const satellitePassSchema = z.object({
  date: isoDateSchema,
  optical: z.boolean(),
  /** Percent of the farm under cloud in the optical image; null when unknown or no optical image. */
  cloud_cover: z.number().nullable().default(null),
  radar: z.boolean(),
});

export const satelliteDatesResponseSchema = z.object({
  dates: z.array(satellitePassSchema).default([]),
});

export type HealthResponse = z.output<typeof healthResponseSchema>;
export type AuthTokenResponse = z.output<typeof authTokenResponseSchema>;
export type WhoAmIResponse = z.output<typeof whoAmIResponseSchema>;
export type GridFeature = z.output<typeof gridFeatureSchema>;
export type AnalysisResponse = z.output<typeof analysisResponseSchema>;
export type ImageryInfo = z.output<typeof imageryInfoSchema>;
export type ImageLayer = z.output<typeof imageLayerSchema>;
export type RadarInfo = z.output<typeof radarInfoSchema>;
export type HistoryInfo = z.output<typeof historyInfoSchema>;
export type TerrainInfo = z.output<typeof terrainInfoSchema>;
export type CropProbability = z.output<typeof cropProbabilitySchema>;
export type CropTypeInfo = z.output<typeof cropTypeInfoSchema>;
export type WeatherDay = z.output<typeof weatherDaySchema>;
export type SprayWindow = z.output<typeof sprayWindowSchema>;
export type ForecastAdvice = z.output<typeof forecastAdviceSchema>;
export type ForecastResponse = z.output<typeof forecastResponseSchema>;
export type HistoryBuildResponse = z.output<typeof historyBuildResponseSchema>;
export type SatellitePass = z.output<typeof satellitePassSchema>;
export type SatelliteDatesResponse = z.output<typeof satelliteDatesResponseSchema>;

// Request bodies are built by the app, so they use the generated types directly.
type Schemas = components['schemas'];
export type RegisterRequest = Schemas['RegisterUserRequest'];
export type TokenRequest = Schemas['GenerateTokenRequest'];
export type AnalysisRequest = Schemas['FarmAnalysisRequest'];
export type SatelliteDatesRequest = Schemas['SatelliteDatesRequest'];
export type ForecastRequest = Schemas['ForecastRequest'];
export type HistoryRequest = Schemas['HistoryRequest'];
export type CropCategory = Schemas['CropCategory'];
