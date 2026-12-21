import type { ApiClient } from './client';
import {
  analysisResponseSchema,
  authTokenResponseSchema,
  farmCollectionSchema,
  forecastResponseSchema,
  healthResponseSchema,
  historyBuildResponseSchema,
  historyInfoSchema,
  mlClusterResultSchema,
  mlHeatmapsSchema,
  mlMetaSchema,
  mlPredictionResultSchema,
  mlReportSchema,
  satelliteDatesResponseSchema,
  whoAmIResponseSchema,
  type AnalysisRequest,
  type AnalysisResponse,
  type AuthTokenResponse,
  type FarmCollection,
  type ForecastRequest,
  type ForecastResponse,
  type HealthResponse,
  type HistoryBuildResponse,
  type HistoryInfo,
  type HistoryRequest,
  type MlClusterResult,
  type MlHeatmapsResult,
  type MlMeta,
  type MlPredictionResult,
  type MlReport,
  type RegisterRequest,
  type SatelliteDatesRequest,
  type SatelliteDatesResponse,
  type TokenRequest,
  type WhoAmIResponse,
} from './schemas';

/**
 * /analyze fans out to Open-Meteo and Earth Engine, and its real latency is UNVERIFIED
 * (API_CONTRACT section 7). Three minutes is a deliberately generous ceiling; the UI shows
 * elapsed time and a Cancel button rather than pretending to know progress.
 */
export const ANALYZE_TIMEOUT_MS = 180_000;
/**
 * Auth requests share the default client timeout, but while the backend is busy (ML cluster
 * identification / torch warm-up) the dev token endpoint can exceed 30s, surfacing as a
 * spurious "request took too long" on sign-in. Two minutes covers a cold, busy backend.
 */
export const AUTH_TIMEOUT_MS = 120_000;
/** Listing passes is one Earth Engine query, but cold starts can take a while. */
export const SATELLITE_DATES_TIMEOUT_MS = 60_000;
/** One weather request; Open-Meteo answers in a second or two. */
export const FORECAST_TIMEOUT_MS = 30_000;
/** History status and build requests only touch the database. */
export const HISTORY_TIMEOUT_MS = 30_000;
/** ML report/meta are local reads; the demo prediction loads the ensemble on first use. */
export const ML_TIMEOUT_MS = 180_000;
/** Clustering extracts a full season for every farm, so it runs for minutes, not seconds. */
export const ML_CLUSTER_TIMEOUT_MS = 900_000;

export interface Endpoints {
  health(signal?: AbortSignal): Promise<HealthResponse>;
  register(body: RegisterRequest, signal?: AbortSignal): Promise<AuthTokenResponse>;
  token(body: TokenRequest, signal?: AbortSignal): Promise<AuthTokenResponse>;
  whoami(signal?: AbortSignal): Promise<WhoAmIResponse>;
  analyze(body: AnalysisRequest, signal?: AbortSignal): Promise<AnalysisResponse>;
  satelliteDates(
    body: SatelliteDatesRequest,
    signal?: AbortSignal,
  ): Promise<SatelliteDatesResponse>;
  /** 7-day forecast, the past 5 days and the irrigation / spray advice (own endpoint, refreshes alone). */
  forecast(body: ForecastRequest, signal?: AbortSignal): Promise<ForecastResponse>;
  /** State of the field's NDVI history, behind the NDVI anomaly. */
  historyStatus(body: HistoryRequest, signal?: AbortSignal): Promise<HistoryInfo>;
  /** Queue the build of the field's NDVI history; a separate worker does the reading. */
  historyBuild(body: HistoryRequest, signal?: AbortSignal): Promise<HistoryBuildResponse>;
  /** ML crop-type ensemble: classes, season window, load status. */
  mlMeta(signal?: AbortSignal): Promise<MlMeta>;
  /** ML held-out test report data (metrics, confusion, signatures) for the ML report pages. */
  mlReport(signal?: AbortSignal): Promise<MlReport>;
  /** Live ensemble run on bundled held-out demo fields, with survey truth. */
  mlDemo(signal?: AbortSignal): Promise<MlPredictionResult>;
  /** Identify the crop of drawn field polygons via Earth Engine extraction + ensemble. */
  mlGeojson(geojson: unknown, signal?: AbortSignal): Promise<MlPredictionResult>;
  /** Identify and cluster many farms by crop over a Rabi season window. */
  mlCluster(
    geojson: unknown,
    opts?: { seasonStart?: string; seasonEnd?: string; includePixels?: boolean },
    signal?: AbortSignal,
  ): Promise<MlClusterResult>;
  /** Delineate field boundaries inside an AOI polygon, then identify each field's crop. */
  mlDelineate(
    geojson: unknown,
    opts?: {
      seasonStart?: string;
      seasonEnd?: string;
      includePixels?: boolean;
      targetFieldHa?: number;
    },
    signal?: AbortSignal,
  ): Promise<MlClusterResult>;
  /** The bundled sample farms (Dhandhuka, 451 polygons) to identify and cluster. */
  mlSampleFarms(signal?: AbortSignal): Promise<FarmCollection>;
  /** Season heatmap PNGs (per spectral index) for a farm GeoJSON, over the season window. */
  mlHeatmaps(
    geojson: unknown,
    opts?: { seasonStart?: string; seasonEnd?: string },
    signal?: AbortSignal,
  ): Promise<MlHeatmapsResult>;
}

/** Spreads `signal` only when defined (exactOptionalPropertyTypes). */
function withSignal(signal: AbortSignal | undefined): { signal?: AbortSignal } {
  return signal === undefined ? {} : { signal };
}

/** Every route in API_CONTRACT section 1, typed and validated. */
export function createEndpoints(client: ApiClient): Endpoints {
  return {
    health: (signal) =>
      client.request({
        path: '/health',
        schema: healthResponseSchema,
        auth: false,
        ...withSignal(signal),
      }),
    register: (body, signal) =>
      client.request({
        method: 'POST',
        path: '/api/v1/auth/register',
        body,
        schema: authTokenResponseSchema,
        auth: false,
        timeoutMs: AUTH_TIMEOUT_MS,
        ...withSignal(signal),
      }),
    token: (body, signal) =>
      client.request({
        method: 'POST',
        path: '/api/v1/auth/token',
        body,
        schema: authTokenResponseSchema,
        auth: false,
        timeoutMs: AUTH_TIMEOUT_MS,
        ...withSignal(signal),
      }),
    whoami: (signal) =>
      client.request({
        path: '/api/v1/auth/whoami',
        schema: whoAmIResponseSchema,
        timeoutMs: AUTH_TIMEOUT_MS,
        ...withSignal(signal),
      }),
    analyze: (body, signal) =>
      client.request({
        method: 'POST',
        path: '/api/v1/analyze',
        body,
        schema: analysisResponseSchema,
        timeoutMs: ANALYZE_TIMEOUT_MS,
        ...withSignal(signal),
      }),
    satelliteDates: (body, signal) =>
      client.request({
        method: 'POST',
        path: '/api/v1/satellite-dates',
        body,
        schema: satelliteDatesResponseSchema,
        timeoutMs: SATELLITE_DATES_TIMEOUT_MS,
        ...withSignal(signal),
      }),
    forecast: (body, signal) =>
      client.request({
        method: 'POST',
        path: '/api/v1/forecast',
        body,
        schema: forecastResponseSchema,
        timeoutMs: FORECAST_TIMEOUT_MS,
        ...withSignal(signal),
      }),
    historyStatus: (body, signal) =>
      client.request({
        method: 'POST',
        path: '/api/v1/history/status',
        body,
        schema: historyInfoSchema,
        timeoutMs: HISTORY_TIMEOUT_MS,
        ...withSignal(signal),
      }),
    historyBuild: (body, signal) =>
      client.request({
        method: 'POST',
        path: '/api/v1/history/build',
        body,
        schema: historyBuildResponseSchema,
        timeoutMs: HISTORY_TIMEOUT_MS,
        ...withSignal(signal),
      }),
    mlMeta: (signal) =>
      client.request({
        path: '/api/v1/ml/meta',
        schema: mlMetaSchema,
        timeoutMs: ML_TIMEOUT_MS,
        ...withSignal(signal),
      }),
    mlReport: (signal) =>
      client.request({
        path: '/api/v1/ml/report',
        schema: mlReportSchema,
        timeoutMs: ML_TIMEOUT_MS,
        ...withSignal(signal),
      }),
    mlDemo: (signal) =>
      client.request({
        method: 'POST',
        path: '/api/v1/ml/predict-demo',
        schema: mlPredictionResultSchema,
        timeoutMs: ML_TIMEOUT_MS,
        ...withSignal(signal),
      }),
    mlGeojson: (geojson, signal) =>
      client.request({
        method: 'POST',
        path: '/api/v1/ml/predict-geojson',
        body: { geojson },
        schema: mlPredictionResultSchema,
        timeoutMs: ML_TIMEOUT_MS,
        ...withSignal(signal),
      }),
    mlCluster: (geojson, opts, signal) =>
      client.request({
        method: 'POST',
        path: '/api/v1/ml/cluster-geojson',
        body: {
          geojson,
          seasonStart: opts?.seasonStart ?? '2025-09-01',
          seasonEnd: opts?.seasonEnd ?? '2026-04-30',
          includePixels: opts?.includePixels ?? false,
          topK: 3,
        },
        schema: mlClusterResultSchema,
        timeoutMs: ML_CLUSTER_TIMEOUT_MS,
        ...withSignal(signal),
      }),
    mlDelineate: (geojson, opts, signal) =>
      client.request({
        method: 'POST',
        path: '/api/v1/ml/delineate-identify',
        body: {
          geojson,
          seasonStart: opts?.seasonStart ?? '2025-09-01',
          seasonEnd: opts?.seasonEnd ?? '2026-04-30',
          includePixels: opts?.includePixels ?? false,
          targetFieldHa: opts?.targetFieldHa ?? 1,
          topK: 3,
        },
        schema: mlClusterResultSchema,
        timeoutMs: ML_CLUSTER_TIMEOUT_MS,
        ...withSignal(signal),
      }),
    mlSampleFarms: (signal) =>
      client.request({
        path: '/api/v1/ml/sample-farms',
        schema: farmCollectionSchema,
        timeoutMs: ML_TIMEOUT_MS,
        ...withSignal(signal),
      }),
    mlHeatmaps: (geojson, opts, signal) =>
      client.request({
        method: 'POST',
        path: '/api/v1/ml/heatmaps',
        body: {
          geojson,
          ...(opts?.seasonStart ? { seasonStart: opts.seasonStart } : {}),
          ...(opts?.seasonEnd ? { seasonEnd: opts.seasonEnd } : {}),
        },
        schema: mlHeatmapsSchema,
        timeoutMs: ML_CLUSTER_TIMEOUT_MS,
        ...withSignal(signal),
      }),
  };
}
