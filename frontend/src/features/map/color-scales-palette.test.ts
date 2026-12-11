import { describe, expect, it } from 'vitest';
import { scaleColours } from '@/domain';
import { getColorScale, sampleScale, type ScaleKind } from './color-scales';
import { deltaE2000, hexToLab, lightness, simulateColorVision } from './color-math';
import { getEmptyLayerModel, getLayerModel } from './layer-model';
import type { AnalysisResponse, GridCellFeature, LayerSpec, Theme } from './types';

const THEMES: readonly Theme[] = ['light', 'dark'];
const SEQUENTIAL: readonly ScaleKind[] = ['cpi', 'metric'];

describe('the standard palette is exactly what it always was', () => {
  for (const theme of THEMES) {
    for (const kind of ['cpi', 'metric', 'diverging'] as const) {
      it(`${kind}/${theme}: asking for the standard palette equals the default call`, () => {
        expect(getColorScale(kind, theme, 'standard')).toEqual(getColorScale(kind, theme));
      });
    }
  }

  it('keeps the viridis CPI and cividis metric anchors', () => {
    expect(getColorScale('cpi', 'light').stops[0]?.color).toBe('#440154');
    expect(getColorScale('metric', 'light').stops[0]?.color).toBe('#00224e');
  });
});

describe('the colour-blind palette', () => {
  const palette = scaleColours('colourblind');

  for (const theme of THEMES) {
    for (const kind of SEQUENTIAL) {
      const scale = getColorScale(kind, theme, 'colourblind');

      it(`${kind}/${theme}: is built from the shared colour-blind palette`, () => {
        for (const stop of scale.stops) expect(palette).toContain(stop.color);
        expect(scale.stops[0]?.offset).toBe(0);
        expect(scale.stops[scale.stops.length - 1]?.offset).toBe(1);
      });

      it(`${kind}/${theme}: gets lighter from the low end to the high end`, () => {
        const series = scale.stops.map((stop) => lightness(stop.color));
        for (let i = 1; i < series.length; i++) {
          expect(series[i] ?? 0).toBeGreaterThan(series[i - 1] ?? 0);
        }
      });

      it(`${kind}/${theme}: runs the whole ramp, dark purple at the low end to yellow at the high end`, () => {
        expect(scale.stops).toHaveLength(palette.length);
        expect(scale.stops[0]?.color).toBe(palette[0]);
        expect(scale.stops[scale.stops.length - 1]?.color).toBe(palette[palette.length - 1]);
        expect(palette[0]).toBe('#440154');
        expect(palette[palette.length - 1]).toBe('#fde725');
      });

      it(`${kind}/${theme}: is clearly different from the default ${theme} scale`, () => {
        const standard = getColorScale(kind, theme, 'standard');
        expect(scale.stops).not.toEqual(standard.stops);
        // One end of the bar at least has to be a different hue family, not a shade of the same.
        const ends = [0, 1].map((t) =>
          deltaE2000(
            hexToLab(sampleScale(scale, 2)[t] ?? '#000000'),
            hexToLab(sampleScale(standard, 2)[t] ?? '#000000'),
          ),
        );
        expect(Math.max(...ends)).toBeGreaterThanOrEqual(25);
      });

      for (const vision of ['protanopia', 'deuteranopia'] as const) {
        it(`${kind}/${theme}: six classes stay apart for ${vision}`, () => {
          const classes = sampleScale(scale, 6).map((hex) => simulateColorVision(hex, vision));
          let min = Infinity;
          for (let i = 1; i < classes.length; i++) {
            min = Math.min(
              min,
              deltaE2000(hexToLab(classes[i - 1] ?? '#000000'), hexToLab(classes[i] ?? '#000000')),
            );
          }
          expect(min).toBeGreaterThanOrEqual(3);
        });
      }
    }
  }

  it('gives both themes the same full ramp', () => {
    for (const kind of SEQUENTIAL) {
      expect(getColorScale(kind, 'light', 'colourblind').stops).toEqual(
        getColorScale(kind, 'dark', 'colourblind').stops,
      );
    }
  });

  it('leaves the blue-to-orange diverging scale as it is: it is already colour-vision safe', () => {
    for (const theme of THEMES) {
      expect(getColorScale('diverging', theme, 'colourblind')).toEqual(
        getColorScale('diverging', theme),
      );
    }
  });
});

describe('layer models by palette', () => {
  const cell = (id: number, ndvi: number): GridCellFeature => ({
    type: 'Feature',
    id,
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [id, 0],
          [id + 1, 0],
          [id + 1, 1],
          [id, 1],
          [id, 0],
        ],
      ],
    },
    properties: {
      grid_id: id,
      raw_metrics: { ndvi },
      cpi_scores: {
        Structural: 0.5,
        Chlorophyll: 0.5,
        Water_Drought: 0.5,
        Environmental: 0.5,
        Agro_Meteo: 0.5,
      },
      advisories: {},
    },
  });
  const response: AnalysisResponse = {
    type: 'FeatureCollection',
    features: [cell(1, 0.2), cell(2, 0.6)],
  };
  const ndvi: LayerSpec = { kind: 'metric', metric: 'ndvi' };

  it('the standard model is the default one, and is cached separately from the colour-blind one', () => {
    const standard = getLayerModel(response, ndvi, 'light');
    expect(getLayerModel(response, ndvi, 'light', 'standard')).toBe(standard);
    const blind = getLayerModel(response, ndvi, 'light', 'colourblind');
    expect(blind).not.toBe(standard);
    expect(getLayerModel(response, ndvi, 'light', 'colourblind')).toBe(blind);
    expect(blind.scale.stops).not.toEqual(standard.scale.stops);
    // Same data and domain: only the colours differ.
    expect(blind.data).toBe(standard.data);
    expect(blind.domain).toEqual(standard.domain);
  });

  it('uses the colour-blind palette for CPI layers too', () => {
    const cpi: LayerSpec = { kind: 'cpi', cluster: 'Structural', clusterMetricKeys: ['ndvi'] };
    const model = getLayerModel(response, cpi, 'dark', 'colourblind');
    expect(model.scale.stops).toEqual(getColorScale('cpi', 'dark', 'colourblind').stops);
  });

  it('the empty model follows the palette and is stable', () => {
    expect(getEmptyLayerModel('light')).toBe(getEmptyLayerModel('light', 'standard'));
    expect(getEmptyLayerModel('light', 'colourblind')).toBe(
      getEmptyLayerModel('light', 'colourblind'),
    );
    expect(getEmptyLayerModel('light', 'colourblind').scale.stops).toEqual(
      getColorScale('cpi', 'light', 'colourblind').stops,
    );
  });
});
