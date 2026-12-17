import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import type { FarmFeatureCollection } from '@/domain';
import { server } from '@/test/msw/server';
import { sampleForecast } from './test-support';
import { FORECAST_STALE_MS, useForecast } from './use-forecast';

const farm: FarmFeatureCollection = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [74.5, 17.4],
            [74.501, 17.4],
            [74.501, 17.401],
            [74.5, 17.401],
            [74.5, 17.4],
          ],
        ],
      },
      properties: {},
    },
  ],
};

function wrapperFor(client: QueryClient) {
  return function Wrapper({ children }: { readonly children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

const newClient = (): QueryClient =>
  new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });

describe('useForecast', () => {
  it('does nothing without a field', () => {
    let calls = 0;
    server.use(
      http.post('*/api/v1/forecast', () => {
        calls += 1;
        return HttpResponse.json(sampleForecast());
      }),
    );
    const { result } = renderHook(() => useForecast(null), { wrapper: wrapperFor(newClient()) });
    expect(result.current).toMatchObject({ status: 'idle', data: null, message: null });
    expect(calls).toBe(0);
  });

  it('loads the forecast for the field and sends the sanitised outline', async () => {
    let body: unknown = null;
    server.use(
      http.post('*/api/v1/forecast', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(sampleForecast());
      }),
    );
    const { result } = renderHook(() => useForecast(farm), { wrapper: wrapperFor(newClient()) });
    expect(result.current.status).toBe('loading');
    await waitFor(() => {
      expect(result.current.status).toBe('ready');
    });
    expect(result.current.data?.forecast).toHaveLength(7);
    expect(result.current.data?.past).toHaveLength(5);
    expect(body).toMatchObject({ farm_geojson: { type: 'FeatureCollection' } });
  });

  it('is good for about half an hour', () => {
    expect(FORECAST_STALE_MS).toBe(30 * 60 * 1000);
  });

  it('shares one request between components asking for the same field', async () => {
    let calls = 0;
    server.use(
      http.post('*/api/v1/forecast', () => {
        calls += 1;
        return HttpResponse.json(sampleForecast());
      }),
    );
    const client = newClient();
    const first = renderHook(() => useForecast(farm), { wrapper: wrapperFor(client) });
    await waitFor(() => {
      expect(first.result.current.status).toBe('ready');
    });
    const second = renderHook(() => useForecast(farm), { wrapper: wrapperFor(client) });
    expect(second.result.current.status).toBe('ready');
    expect(calls).toBe(1);
  });

  it('turns a failure into a message instead of throwing', async () => {
    server.use(
      http.post('*/api/v1/forecast', () =>
        HttpResponse.json({ detail: 'The weather service is not answering.' }, { status: 400 }),
      ),
    );
    const { result } = renderHook(() => useForecast(farm), { wrapper: wrapperFor(newClient()) });
    await waitFor(() => {
      expect(result.current.status).toBe('error');
    });
    expect(result.current.message).toBe('The weather service is not answering.');
    expect(result.current.data).toBeNull();
  });

  it('gives a plain message for a server error and can try again', async () => {
    let fail = true;
    server.use(
      http.post('*/api/v1/forecast', () =>
        fail
          ? HttpResponse.json({ error: 'internal_server_error' }, { status: 500 })
          : HttpResponse.json(sampleForecast()),
      ),
    );
    const { result } = renderHook(() => useForecast(farm), { wrapper: wrapperFor(newClient()) });
    // A server error is retried once, after the default one-second delay.
    await waitFor(
      () => {
        expect(result.current.status).toBe('error');
      },
      { timeout: 5000 },
    );
    expect(result.current.message).toMatch(/went wrong/i);
    fail = false;
    result.current.retry();
    await waitFor(() => {
      expect(result.current.status).toBe('ready');
    });
  });
});
