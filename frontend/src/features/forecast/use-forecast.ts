import { useQuery } from '@tanstack/react-query';
import { endpoints, isApiError, userMessage, type ForecastResponse } from '@/api';
import { shouldRetryQuery } from '@/features/auth';
import { farmGeometryHash, sanitizeFeatureCollection, type FarmFeatureCollection } from '@/domain';

export type ForecastStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface UseForecastResult {
  /** `idle` while there is no field. */
  readonly status: ForecastStatus;
  /** The last forecast received, kept on screen while a refresh runs or fails. */
  readonly data: ForecastResponse | null;
  /** A plain-language reason when the forecast could not be loaded; null otherwise. */
  readonly message: string | null;
  readonly retry: () => void;
}

/** A forecast is good for about half an hour; asking again sooner would give the same answer. */
export const FORECAST_STALE_MS = 30 * 60 * 1000;

/**
 * The 7-day forecast, the past 5 days and the advice for the field (POST /forecast). It runs as
 * soon as a field exists and does not depend on the satellite analysis, so it refreshes on its
 * own. A failure is returned as a message for the panel to show; it never throws.
 */
export function useForecast(farm: FarmFeatureCollection | null): UseForecastResult {
  const query = useQuery<ForecastResponse>({
    queryKey: ['forecast', farm === null ? null : farmGeometryHash(farm)],
    queryFn: ({ signal }) => {
      // `enabled` guarantees a farm; the guard keeps the types honest.
      if (farm === null) throw new Error('No field to forecast for.');
      return endpoints.forecast({ farm_geojson: sanitizeFeatureCollection(farm) }, signal);
    },
    enabled: farm !== null,
    staleTime: FORECAST_STALE_MS,
    retry: shouldRetryQuery,
  });

  const retry = (): void => {
    void query.refetch();
  };
  const data = farm === null ? null : (query.data ?? null);

  if (farm === null) return { status: 'idle', data: null, message: null, retry };
  if (query.isError) {
    const message = isApiError(query.error)
      ? userMessage(query.error)
      : 'The forecast could not be loaded. Please try again.';
    return { status: 'error', data, message, retry };
  }
  if (data !== null) return { status: 'ready', data, message: null, retry };
  return { status: 'loading', data: null, message: null, retry };
}
