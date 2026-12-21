import { describe, expect, it } from 'vitest';
import type { MlClusterResult } from '@/api';
import { ML_FALLBACK_COLOR } from '../ml-crops';
import { exampleSummaryModel } from '../summary-report/fixtures';
import { buildFarmerMlSection, buildFarmerModel } from './build';

function result(overrides: Partial<MlClusterResult>): MlClusterResult {
  return {
    seasonWindow: { start: '2025-09-01', end: '2026-04-30', periods: 24 },
    membersUsed: [],
    modelKind: null,
    clusters: [],
    crops: [],
    predictions: [],
    geojson: { type: 'FeatureCollection', features: [] },
    ...overrides,
  };
}

function features(count: number): MlClusterResult['geojson']['features'] {
  return Array.from({ length: count }, () => ({ type: 'Feature', properties: {} }));
}

function prediction(
  predicted: string,
  fieldId: string,
  cropColor: string | null = '#f2d13c',
): MlClusterResult['predictions'][number] {
  return {
    field_id: fieldId,
    predicted,
    confidence: 0.9,
    cluster: 'A',
    clusterCrop: null,
    color: null,
    cropColor,
    top: [],
  };
}

describe('buildFarmerMlSection', () => {
  it('is null without an ML result', () => {
    expect(buildFarmerMlSection(null)).toBeNull();
    expect(buildFarmerMlSection(undefined)).toBeNull();
  });

  it('is null when the result has no crops and no predictions', () => {
    expect(buildFarmerMlSection(result({ crops: [], predictions: [] }))).toBeNull();
  });

  it('summarises crops[] with whole acres, Other last and safe colours', () => {
    const section = buildFarmerMlSection(
      result({
        geojson: { type: 'FeatureCollection', features: features(44) },
        crops: [
          { crop: 'Wheat', cropColor: '#f2d13c', farms: 28, areaHa: 39.8, indices: {} },
          { crop: 'Cotton', cropColor: 'red', farms: 10, areaHa: 31.9, indices: {} },
          { crop: 'Other', cropColor: '#8a968d', farms: 6, areaHa: 21.7, indices: {} },
        ],
      }),
    );
    expect(section?.fields).toBe(44);
    expect(section?.crops).toEqual([
      { crop: 'Wheat', color: '#f2d13c', farms: 28, acres: 'about 98 acres' },
      { crop: 'Cotton', color: ML_FALLBACK_COLOR, farms: 10, acres: 'about 79 acres' },
      { crop: 'Other', color: '#8a968d', farms: 6, acres: 'about 54 acres' },
    ]);
    expect(section?.otherNote).toBe(true);
  });

  it('does not flag the Other note when there is no Other crop', () => {
    const section = buildFarmerMlSection(
      result({
        geojson: { type: 'FeatureCollection', features: features(38) },
        crops: [
          { crop: 'Wheat', cropColor: '#f2d13c', farms: 28, areaHa: 39.8, indices: {} },
          { crop: 'Cotton', cropColor: '#7ac74f', farms: 10, areaHa: 31.9, indices: {} },
        ],
      }),
    );
    expect(section?.crops.map((c) => c.crop)).toEqual(['Wheat', 'Cotton']);
    expect(section?.otherNote).toBe(false);
  });

  it('aggregates predictions when crops[] is empty, Other last and acres unknown', () => {
    const section = buildFarmerMlSection(
      result({
        crops: [],
        predictions: [
          prediction('Other', 'f1', '#8a968d'),
          prediction('Wheat', 'f2'),
          prediction('Other', 'f3', '#8a968d'),
          prediction('Wheat', 'f4'),
          prediction('Cotton', 'f5', '#7ac74f'),
        ],
      }),
    );
    expect(section?.fields).toBe(5);
    expect(section?.crops).toEqual([
      { crop: 'Wheat', color: '#f2d13c', farms: 2, acres: null },
      { crop: 'Cotton', color: '#7ac74f', farms: 1, acres: null },
      { crop: 'Other', color: '#8a968d', farms: 2, acres: null },
    ]);
    expect(section?.otherNote).toBe(true);
  });
});

describe('buildFarmerModel ml section', () => {
  const ml = buildFarmerMlSection(
    result({
      geojson: { type: 'FeatureCollection', features: features(44) },
      crops: [
        { crop: 'Wheat', cropColor: '#f2d13c', farms: 28, areaHa: 39.8, indices: {} },
        { crop: 'Other', cropColor: '#8a968d', farms: 6, areaHa: 21.7, indices: {} },
      ],
    }),
  );

  it('carries the ML section on the model when given one', () => {
    expect(ml).not.toBeNull();
    const model = buildFarmerModel(
      exampleSummaryModel,
      { health: null, water: null, change: null },
      ml,
    );
    expect(model.ml).toEqual(ml);
  });

  it('leaves the ML section null by default', () => {
    expect(buildFarmerModel(exampleSummaryModel).ml).toBeNull();
  });
});
