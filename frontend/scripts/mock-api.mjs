// Local stand-in for the FastAPI backend, for running the UI without PropelAuth or Earth Engine
// credentials. Every number it returns is synthetic. Never deploy this.
import { createServer } from 'node:http';

const PORT = Number(process.env.MOCK_API_PORT ?? 8000);
const MAX_CELLS = 5000;
const MIN_TERRAIN_HA = 1;

const send = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

const readJson = (req) =>
  new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (error) {
        reject(error);
      }
    });
  });

function outerRings(farm) {
  const rings = [];
  for (const feature of farm?.features ?? []) {
    const geometry = feature.geometry;
    if (geometry?.type === 'Polygon') rings.push(geometry.coordinates[0]);
    if (geometry?.type === 'MultiPolygon') for (const p of geometry.coordinates) rings.push(p[0]);
  }
  return rings;
}

function inRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// A valid 1 x 1 PNG; the picture layers are placeholders that stretch over the field.
const TINY_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/** Field area in hectares from the outer rings (shoelace on a local metre grid). */
function areaHectares(rings) {
  let total = 0;
  for (const ring of rings) {
    const lat0 = (ring.reduce((sum, p) => sum + p[1], 0) / ring.length) * (Math.PI / 180);
    const pts = ring.map(([x, y]) => [x * 111_320 * Math.cos(lat0), y * 111_320]);
    let twice = 0;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      twice += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
    }
    total += Math.abs(twice) / 2;
  }
  return total / 10_000;
}

// Smooth pseudo-random field in 0..1, so neighbouring cells look related.
const field = (x, y, seed) =>
  0.5 + 0.25 * Math.sin(x * 9000 + seed) + 0.25 * Math.cos(y * 11000 + seed * 1.7);

/** Mirrors the backend's sowing-date rules: not after the end, not over 400 days before it. */
function sowingProblem(body) {
  if (!body.sowing_date) return null;
  const sow = Date.parse(`${body.sowing_date}T00:00:00Z`);
  const end = Date.parse(`${body.end_date}T00:00:00Z`);
  if (!Number.isFinite(sow) || !Number.isFinite(end)) return 'Invalid sowing date.';
  if (sow > end) return 'The sowing date cannot be after the end date.';
  if ((end - sow) / 86_400_000 > 400) return 'The sowing date is too long before the end date.';
  return null;
}

/** Growth stage fields for the response, from the sowing date (nulls when none was given). */
function stageFields(body) {
  if (!body.sowing_date) return { growth_stage: null, days_after_sowing: null, stage_note: null };
  const days = Math.round(
    (Date.parse(`${body.end_date}T00:00:00Z`) - Date.parse(`${body.sowing_date}T00:00:00Z`)) /
      86_400_000,
  );
  const stage =
    days < 20
      ? 'establishment'
      : days < 60
        ? 'vegetative'
        : days < 100
          ? 'reproductive'
          : 'maturity';
  return {
    growth_stage: stage,
    days_after_sowing: days,
    stage_note: `The crop is in its ${stage} stage, so the advice is tuned for that.`,
  };
}

function analyze(body) {
  const rings = outerRings(body.farm_geojson);
  if (rings.length === 0) return null;
  const points = rings.flat();
  const minX = Math.min(...points.map((p) => p[0]));
  const maxX = Math.max(...points.map((p) => p[0]));
  const minY = Math.min(...points.map((p) => p[1]));
  const maxY = Math.max(...points.map((p) => p[1]));

  let size = Math.max(1, Number(body.grid_size) || 50);
  const latRad = (((minY + maxY) / 2) * Math.PI) / 180;
  const cells = () => {
    const dy = size / 111_320;
    const dx = size / (111_320 * Math.cos(latRad));
    return { dx, dy, count: Math.ceil((maxX - minX) / dx) * Math.ceil((maxY - minY) / dy) };
  };
  while (cells().count > MAX_CELLS) size *= 1.5;
  const { dx, dy } = cells();

  const fieldHa = areaHectares(rings);
  const hasTerrain = fieldHa >= MIN_TERRAIN_HA;
  const features = [];
  let gridId = 1;
  for (let y = minY; y < maxY; y += dy) {
    for (let x = minX; x < maxX; x += dx) {
      const centre = [x + dx / 2, y + dy / 2];
      if (!rings.some((ring) => inRing(centre, ring))) continue;
      const ndvi = 0.2 + 0.65 * field(x, y, 1);
      const soil = 0.08 + 0.3 * field(x, y, 4);
      const round = (value) => Math.round(value * 1000) / 1000;
      const advisories = {};
      if (ndvi < 0.45)
        advisories.ndvi = 'Low vigour: scout this cell for pests or nutrient stress.';
      if (soil < 0.18) advisories.soil_moist = 'Irrigate within 2 days.';
      features.push({
        type: 'Feature',
        id: gridId,
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [x, y],
              [x + dx, y],
              [x + dx, y + dy],
              [x, y + dy],
              [x, y],
            ],
          ],
        },
        properties: {
          grid_id: gridId,
          raw_metrics: {
            ndvi: round(ndvi),
            evi: round(ndvi * 0.7),
            savi: round(ndvi * 0.8),
            ndre: round(ndvi * 0.5),
            ndmi: round(soil * 1.5),
            ndwi: round(-0.2 - ndvi * 0.5),
            ndwi_farmonaut: round(0.1 + ndvi * 0.4),
            rvi: round(0.3 + 0.5 * field(x, y, 3)),
            rsm: round(field(x, y, 5)),
            msavi2: round(ndvi * 0.75),
            cire: round(0.5 + ndvi * 4 * field(x, y, 7)),
            ndvi_anomaly: round((field(x, y, 9) - 0.5) * 0.4),
            ndvi_anomaly_z: round((field(x, y, 9) - 0.5) * 5),
            ...(hasTerrain
              ? {
                  elevation_m: round(500 + 12 * field(x, y, 10)),
                  slope_deg: round(6 * field(x, y, 11)),
                  relative_elevation_m: round((field(x, y, 10) - 0.5) * 4),
                }
              : {}),
            et_actual: 0.17,
            t2m: 26.4,
            soil_moist: round(soil),
          },
          cpi_scores: {
            Structural: round(field(x, y, 1)),
            Chlorophyll: round(field(x, y, 2)),
            Water_Drought: round(field(x, y, 4)),
            Environmental: round(field(x, y, 6)),
            Agro_Meteo: round(field(x, y, 8)),
          },
          advisories,
        },
      });
      gridId += 1;
    }
  }
  if (features.length === 0) return null;
  const bounds = [minX - 0.0015, minY - 0.0015, maxX + 0.0015, maxY + 0.0015];
  const picture = (id, extra = {}) => ({
    id,
    date: null,
    bounds,
    width: 1,
    height: 1,
    png_base64: TINY_PNG,
    legend_min: null,
    legend_max: null,
    legend_unit: null,
    description: null,
    ...extra,
  });
  return {
    type: 'FeatureCollection',
    features,
    // The terrain picture comes for every field; per-cell terrain numbers only from the minimum size.
    layers: [
      picture('rgb'),
      picture('rgb_enhanced'),
      picture('dem', { legend_min: -3, legend_max: 3, legend_unit: 'm' }),
    ],
    radar: {
      date: null,
      orbit: 136,
      reference_passes: 56,
      reference_months: 24,
      confidence: 'normal',
      reasons: [],
    },
    history: historyInfo('ready'),
    terrain: {
      field_area_ha: Math.round(fieldHa * 100) / 100,
      min_field_area_ha: MIN_TERRAIN_HA,
      per_cell_available: hasTerrain,
      dem_resolution_m: 30,
      source: 'Copernicus DEM GLO-30 (surface model)',
      note: hasTerrain
        ? null
        : 'The field is smaller than 1 ha, so the 30 m terrain data cannot give numbers for its cells. The picture shows the surroundings.',
    },
  };
}

/** Synthetic NDVI-history state for a field. */
function historyInfo(status) {
  const ready = status === 'ready';
  return {
    status,
    field_key: 'mock-field',
    years_used: ready ? 4 : 0,
    observations: ready ? 88 : 0,
    window_days: 15,
    baseline_ndvi: ready ? 0.52 : null,
    baseline_sd: ready ? 0.07 : null,
    assumption: 'Assumes the same crop was grown in this field in earlier years.',
    reasons: ready ? [] : ['The history is built in the background and is not ready yet.'],
  };
}

const isoDay = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

/** Synthetic weather: 7 days ahead and the past 5 days, plus the advice that would follow. */
function forecast(body) {
  const rings = outerRings(body.farm_geojson);
  if (rings.length === 0) return null;
  const points = rings.flat();
  const lon = points.reduce((sum, p) => sum + p[0], 0) / points.length;
  const lat = points.reduce((sum, p) => sum + p[1], 0) / points.length;
  const day = (offset) => {
    const wave = Math.sin(offset * 1.3);
    const rain = wave > 0.6 ? Math.round(wave * 12 * 10) / 10 : 0;
    return {
      date: isoDay(offset),
      temp_min_c: Math.round((18 + 2 * wave) * 10) / 10,
      temp_max_c: Math.round((32 + 4 * wave) * 10) / 10,
      rain_mm: rain,
      rain_probability_max: offset >= 0 ? (rain > 0 ? 70 : 15) : null,
      humidity_mean_pct: Math.round(60 + 15 * wave),
      wind_max_kmh: Math.round(12 + 6 * Math.abs(wave)),
      wind_gust_max_kmh: Math.round(22 + 8 * Math.abs(wave)),
      et0_mm: Math.round((4.5 + wave) * 10) / 10,
      soil_moisture_m3m3: Math.round((0.2 + 0.03 * wave) * 1000) / 1000,
      weather_code: rain > 0 ? 61 : 2,
      summary: rain > 0 ? 'Rain showers' : 'Partly cloudy',
    };
  };
  return {
    latitude: Math.round(lat * 1000) / 1000,
    longitude: Math.round(lon * 1000) / 1000,
    timezone: 'Asia/Kolkata',
    generated_at: new Date().toISOString(),
    forecast: Array.from({ length: 7 }, (_, i) => day(i)),
    past: Array.from({ length: 5 }, (_, i) => day(i - 5)),
    advice: [
      {
        rule: 'irrigation_window',
        severity: 'advice',
        message: 'Irrigate on the days with less than 1 mm of rain, calmest wind first.',
        dates: [isoDay(0), isoDay(1)],
      },
      {
        rule: 'heat_warning',
        severity: 'warning',
        message: 'Highest temperature of 38 C or more is not expected in the next 7 days.',
        dates: [],
      },
    ],
    spray_windows: [
      { date: isoDay(1), start_hour: 6, end_hour: 9 },
      { date: isoDay(2), start_hour: 6, end_hour: 8 },
    ],
    rules: { spray_max_wind_kmh: 15 },
  };
}

/** Synthetic passes: Sentinel-2 every 5 days, Sentinel-1 every 6, newest first. */
function satelliteDates(body) {
  const start = Date.parse(`${body.start_date}T00:00:00Z`);
  const end = Math.min(Date.parse(`${body.end_date}T00:00:00Z`), Date.now());
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const DAY = 86_400_000;
  const dates = [];
  for (let t = end; t >= start; t -= DAY) {
    const n = Math.floor(t / DAY);
    const optical = n % 5 === 0;
    const radar = n % 6 === 0;
    if (!optical && !radar) continue;
    dates.push({
      date: new Date(t).toISOString().slice(0, 10),
      optical,
      cloud_cover: optical ? Math.round(((n * 37) % 100) * 10) / 10 : null,
      radar,
      clear_fraction: optical ? Math.round((1 - ((n * 37) % 100) / 100) * 100) / 100 : null,
      cloud_basis: optical ? 'field' : null,
      optical_usable: optical ? (n * 37) % 100 <= 30 : null,
      usable: optical ? (n * 37) % 100 <= 30 : radar,
      sensors: [...(optical ? ['Sentinel-2'] : []), ...(radar ? ['Sentinel-1'] : [])],
    });
  }
  return { dates };
}

// The mock builds a history instantly: the first status call says not started, later ones say ready.
let historyBuilt = false;

const session = (email) => ({
  user_id: 'u_mock',
  email,
  access_token: 'mock-token',
  token_type: 'bearer',
  expires_in_minutes: 480,
});

createServer(async (req, res) => {
  const route = `${req.method} ${new URL(req.url, 'http://x').pathname}`;
  try {
    if (route === 'GET /health') return send(res, 200, { status: 'ok' });
    if (route === 'POST /api/v1/auth/token' || route === 'POST /api/v1/auth/register') {
      const body = await readJson(req);
      return send(res, 200, session(body.email ?? 'dev@example.com'));
    }
    if (route === 'GET /api/v1/auth/whoami') {
      return send(res, 200, { user_id: 'u_mock', email: 'dev@example.com', active_org_id: null });
    }
    if (route === 'POST /api/v1/satellite-dates') {
      const result = satelliteDates(await readJson(req));
      return result ? send(res, 200, result) : send(res, 400, { detail: 'Invalid period.' });
    }
    if (route === 'POST /api/v1/analyze') {
      const body = await readJson(req);
      const problem = sowingProblem(body);
      if (problem) return send(res, 400, { detail: problem });
      const result = analyze(body);
      if (result) Object.assign(result, stageFields(body));
      if (result && body.image_date) {
        result.imagery = {
          image_date: body.image_date,
          optical_date: body.image_date,
          radar_date: body.image_date,
        };
        result.radar.date = body.image_date;
      }
      await new Promise((resolve) => setTimeout(resolve, 1200));
      return result
        ? send(res, 200, result)
        : send(res, 400, { detail: 'The field produced no grid cells.' });
    }
    if (route === 'POST /api/v1/forecast') {
      const result = forecast(await readJson(req));
      await new Promise((resolve) => setTimeout(resolve, 400));
      return result ? send(res, 200, result) : send(res, 400, { detail: 'No farm outline.' });
    }
    if (route === 'POST /api/v1/history/status') {
      await readJson(req);
      return send(res, 200, historyInfo(historyBuilt ? 'ready' : 'not_started'));
    }
    if (route === 'POST /api/v1/history/build') {
      await readJson(req);
      historyBuilt = true;
      return send(res, 200, {
        field_key: 'mock-field',
        status: 'queued',
        message: 'Mock: the history is ready on the next status call.',
      });
    }
    return send(res, 404, { detail: 'Not Found' });
  } catch {
    return send(res, 400, { detail: 'Malformed request body.' });
  }
}).listen(PORT, '127.0.0.1', () => {
  console.log(`MOCK Farmland API (synthetic data) on http://127.0.0.1:${PORT}`);
});
