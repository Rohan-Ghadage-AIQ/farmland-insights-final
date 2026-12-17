import { describe, expect, it } from 'vitest';
import { createFieldContext } from './field-data';
import { buildHeader, cropNames } from './header';
import { GENERATED, HEALTHY, REQUEST, makeForecast, makeInput } from './satellite-test-support';

type Options = Parameters<typeof makeInput>[0];

const headerOf = (options: Options = {}) => buildHeader(createFieldContext(makeInput(options)));

describe('buildHeader', () => {
  it('names the category when the request carries only a category key (what the app sends)', () => {
    const header = headerOf();
    expect(header.title).toBe('Summary and action report');
    expect(header.crop).toBeNull();
    expect(header.cropCategory).toBe('Cereals (C3, temperate)');
    const warm = headerOf({
      input: { request: { ...REQUEST, crop_category: 'legumes_warm_season' } },
    });
    expect(warm.cropCategory).toBe('Legumes (warm season)');
  });

  it('copes with no request at all', () => {
    const header = headerOf({ input: { request: null } });
    expect(header.crop).toBeNull();
    expect(header.cropCategory).toBeNull();
    expect(header.gridSizeM).toBeNull();
    expect(header.periodStart).toBeNull();
    expect(header.periodEnd).toBeNull();
  });

  it('gives the area of the outline, the cell count and the grid size', () => {
    const header = headerOf();
    expect(header.areaHa).toBeGreaterThan(108);
    expect(header.areaHa).toBeLessThan(111);
    expect(header.cellCount).toBe(100);
    expect(header.gridSizeM).toBe(100);
  });

  it('falls back to the cells for the area when there is no outline', () => {
    const header = headerOf({ input: { farm: null } });
    expect(header.areaHa).toBeGreaterThan(108);
    expect(header.areaHa).toBeLessThan(111);
  });

  it('gives the period, the satellite date and the report time', () => {
    const header = headerOf();
    expect(header.periodStart).toBe('2024-01-01');
    expect(header.periodEnd).toBe('2024-02-15');
    expect(header.satelliteDate).toBe('2024-02-10');
    expect(header.generatedAt).toBe(GENERATED.toISOString());
  });

  it('has no satellite date for an average of passes, and none without imagery', () => {
    expect(
      headerOf({ input: { imagery: { image_date: null, optical_date: null } } }).satelliteDate,
    ).toBeNull();
    expect(headerOf({ input: { imagery: null } }).satelliteDate).toBeNull();
  });

  it('has no satellite date for a pass that cloud hid completely', () => {
    expect(headerOf({ base: { ...HEALTHY, ndvi: undefined } }).satelliteDate).toBeNull();
  });

  it('says in words what the satellite picture is', () => {
    expect(headerOf().satelliteText).toBe('10 Feb (6 days old)');
    expect(headerOf({ input: { imagery: null } }).satelliteText).toBe(
      'average of up to 12 pictures, 1 Jan to 15 Feb',
    );
    expect(headerOf({ base: { ...HEALTHY, ndvi: undefined } }).satelliteText).toBe(
      'no usable picture (the 10 Feb pass was hidden by cloud)',
    );
  });

  it('gives the forecast date only when there is a forecast', () => {
    expect(headerOf().forecastDate).toBeNull();
    expect(headerOf({ input: { forecast: makeForecast() } }).forecastDate).toBe('2024-02-16');
  });

  it('copes with no cells', () => {
    const header = headerOf({ input: { cells: [], farm: null } });
    expect(header.cellCount).toBe(0);
    expect(header.areaHa).toBeNull();
  });
});

describe('buildHeader crop name from the setup form', () => {
  it('names the picked crop when it is in the request crop group', () => {
    const header = headerOf({ input: { cropName: 'Wheat' } });
    expect(header.crop).toBe('Wheat (Gehu)');
    expect(header.cropCategory).toBe('Cereals (C3, temperate)');
  });

  it('ignores a picked crop from another crop group', () => {
    const header = headerOf({ input: { cropName: 'Rice' } });
    expect(header.crop).toBeNull();
    expect(header.cropCategory).toBe('Cereals (C3, temperate)');
  });
});

describe('buildHeader sowing date', () => {
  it('carries the sowing date from the request, or null', () => {
    const sown = makeInput();
    const withSowing = { ...sown, request: { ...REQUEST, sowing_date: '2024-01-05' } };
    expect(buildHeader(createFieldContext(withSowing)).sowingDate).toBe('2024-01-05');
    expect(headerOf().sowingDate).toBeNull();
    const bad = { ...sown, request: { ...REQUEST, sowing_date: '2026-13-40' } };
    expect(buildHeader(createFieldContext(bad)).sowingDate).toBeNull();
    const after = { ...sown, request: { ...REQUEST, sowing_date: '2099-01-01' } };
    expect(buildHeader(createFieldContext(after)).sowingDate).toBeNull();
    const noRequest = { ...sown, request: null };
    expect(buildHeader(createFieldContext(noRequest)).sowingDate).toBeNull();
  });
});

describe('cropNames', () => {
  it('gives the crop in English and its local name, with the category', () => {
    expect(cropNames('Wheat')).toEqual({
      crop: 'Wheat (Gehu)',
      category: 'Cereals (C3, temperate)',
    });
  });

  it('finds the crop from its local name, too', () => {
    expect(cropNames('Bajra')).toEqual({
      crop: 'Pearl Millet (Bajra)',
      category: 'Cereals (C4, tropical)',
    });
    expect(cropNames('  gehu ').crop).toBe('Wheat (Gehu)');
  });

  it('leaves out a local name that is the same word', () => {
    expect(cropNames('Triticale').crop).toBe('Triticale');
  });

  it('gives only the category for a category key', () => {
    expect(cropNames('legumes_warm_season')).toEqual({
      crop: null,
      category: 'Legumes (warm season)',
    });
  });

  it('keeps an unknown crop name as given, and nothing for a blank one', () => {
    expect(cropNames('Quinoa')).toEqual({ crop: 'Quinoa', category: null });
    expect(cropNames('  ')).toEqual({ crop: null, category: null });
  });
});

describe('buildHeader stage line', () => {
  it('words the day and stage when the run carried them', () => {
    const header = headerOf({
      input: {
        stage: { growth_stage: 'vegetative', days_after_sowing: 45, stage_note: 'A note.' },
        request: { ...REQUEST, sowing_date: '2024-01-01' },
      },
    });
    expect(header.stageText).toBe('Day 45 after sowing: vegetative stage');
  });

  it('says the advice is general when no sowing date was given', () => {
    const header = headerOf({
      input: { stage: { growth_stage: null, days_after_sowing: null, stage_note: null } },
    });
    expect(header.stageText).toBe('No sowing date given, so advice is general');
  });

  it('leaves it out when the run has no stage info (older servers)', () => {
    expect(headerOf().stageText).toBeNull();
  });
});
