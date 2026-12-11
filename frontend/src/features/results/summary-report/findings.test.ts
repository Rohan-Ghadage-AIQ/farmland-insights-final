import { describe, expect, it } from 'vitest';
import type { Finding } from './model';
import { makeCell, nth } from '../test-support';
import { createFieldContext } from './field-data';
import { buildFindings, type FindingsResult } from './findings';
import { buildZones } from './zones';
import { HEALTHY, box, layers, makeInput } from './satellite-test-support';

type Options = Parameters<typeof makeInput>[0];

function run(options: Options = {}): FindingsResult {
  const ctx = createFieldContext(makeInput(options));
  return buildFindings(ctx, buildZones(ctx).zones);
}

function find(result: FindingsResult, id: Finding['id']): Finding {
  const found = result.findings.find((f) => f.id === id);
  if (found === undefined) throw new Error(`No finding ${id}`);
  return found;
}

const has = (result: FindingsResult, id: Finding['id']): boolean =>
  result.findings.some((f) => f.id === id);

const TERRAIN = {
  field_area_ha: 109,
  min_field_area_ha: 1,
  per_cell_available: true,
  dem_resolution_m: 30,
  source: 'Copernicus DEM GLO-30 (surface model)',
};

const NE = (metrics: Record<string, number>) => box(0, 2, 7, 9, metrics);

describe('crop vigour', () => {
  it('is Good with no weak area, and still shows the lowest and highest value', () => {
    const vigour = find(run(), 'vigour');
    expect(vigour.available).toBe(true);
    expect(vigour.rated).toEqual({ word: 'Good', symbol: '✓', band: 'good' });
    expect(vigour.sentence).toBe(
      'Crop cover is Good (NDVI 0.72). No weak areas found (lowest 0.72, highest 0.72).',
    );
  });

  it('says how much is Bad and where, naming the biggest zone', () => {
    const vigour = find(run({ metrics: NE({ ndvi: 0.2 }) }), 'vigour');
    expect(vigour.sentence).toBe(
      'Crop cover is Good (NDVI 0.67). 9% of the field is Bad, mostly in the north-east part.',
    );
  });

  it('says "spread over a large area" when the weak patch spans most of the field both ways', () => {
    const vigour = find(run({ metrics: box(0, 6, 0, 9, { ndvi: 0.2 }) }), 'vigour');
    expect(vigour.sentence).toContain('70% of the field is Bad, spread over a large area.');
    expect(vigour.sentence).not.toContain('mostly in');
  });

  it('lowers the band one step when a quarter or more of the field is Bad', () => {
    const vigour = find(
      run({ base: { ...HEALTHY, ndvi: 0.95 }, metrics: box(0, 2, 0, 9, { ndvi: 0.1 }) }),
      'vigour',
    );
    // The mean (0.70) is Good, but 30% of the field is Bad.
    expect(vigour.rated.word).toBe('Medium');
    expect(vigour.rated.symbol).toBe('!');
    expect(vigour.sentence).toContain('30% of the field is Bad, mostly in the northern strip.');
  });

  it('is Medium or Bad by the index bands (0.3 and 0.6), not the 0-1 area score', () => {
    expect(find(run({ base: { ...HEALTHY, ndvi: 0.45 } }), 'vigour').rated.word).toBe('Medium');
    expect(find(run({ base: { ...HEALTHY, ndvi: 0.64 } }), 'vigour').rated.word).toBe('Good');
    expect(find(run({ base: { ...HEALTHY, ndvi: 0.29 } }), 'vigour').rated.word).toBe('Bad');
  });

  it('weights the mean by cell area and ignores cells without a value', () => {
    // A cell four times as wide and tall (16 times the area) reads 0.8; the small one reads 0.2.
    const big = makeCell(1, { metrics: { ndvi: 0.8 }, cellSize: 0.002, origin: [77, 28] });
    const small = makeCell(2, { metrics: { ndvi: 0.2 }, cellSize: 0.0005, origin: [77.01, 28] });
    const hidden = makeCell(3, { metrics: { ndre: 0.4 }, cellSize: 0.002, origin: [77.02, 28] });
    const input = makeInput({ input: { cells: [big, small, hidden], farm: null } });
    const ctx = createFieldContext(input);
    const vigour = buildFindings(ctx, []).findings.find((f) => f.id === 'vigour');
    // Weighted: (16 x 0.8 + 0.2) / 17 = 0.76; unweighted would be 0.50. The cell without NDVI counts nowhere.
    expect(vigour?.sentence).toContain('NDVI 0.76');
  });

  it('handles a field that is mostly Bad: no zone, a plain question, and a cross-check', () => {
    const near = find(run({ base: { ...HEALTHY, ndvi: 0.15 } }), 'vigour');
    expect(near.rated.word).toBe('Bad');
    expect(near.sentence).toBe(
      'Crop cover is Bad (NDVI 0.15). Crop cover looks low across the whole field. ' +
        'Check whether that is expected (just sown, harvested, fallow). ' +
        'Growth is near this field’s usual for the season, so it may not be a problem.',
    );

    const below = find(
      run({ base: { ...HEALTHY, ndvi: 0.15, ndvi_anomaly_z: -1.8, ndvi_anomaly: -0.12 } }),
      'vigour',
    );
    expect(below.sentence).toContain('Growth is also below this field’s usual.');

    const unchecked = find(
      run({
        base: { ...HEALTHY, ndvi: 0.15, ndvi_anomaly_z: undefined, ndvi_anomaly: undefined },
        input: { history: null },
      }),
      'vigour',
    );
    expect(unchecked.sentence).not.toContain('usual');
  });

  it('adds the soil-corrected reading when bare soil shows', () => {
    const vigour = find(run({ base: { ...HEALTHY, ndvi: 0.2, msavi2: 0.35 } }), 'vigour');
    expect(vigour.sentence).toContain(
      'Bare soil shows between the plants; allowing for the soil, crop cover reads Medium (0.35).',
    );
    // Never names SAVI or MSAVI2.
    expect(vigour.sentence).not.toMatch(/SAVI/i);
    // Left out when the crop is not that sparse.
    const dense = find(run({ base: { ...HEALTHY, ndvi: 0.5, msavi2: 0.35 } }), 'vigour');
    expect(dense.sentence).not.toContain('Bare soil');
  });

  it('warns that NDVI levels off in a very dense crop', () => {
    const vigour = find(run({ base: { ...HEALTHY, ndvi: 0.85 } }), 'vigour');
    expect(vigour.sentence).toContain(
      'NDVI levels off in dense crops; leaf health is the better check.',
    );
  });

  it('says a single cell is too small to show differences', () => {
    const vigour = find(run({ rows: 1, cols: 1 }), 'vigour');
    expect(vigour.sentence).toBe(
      'Crop cover is Good (NDVI 0.72). The field is too small to show differences inside it.',
    );
  });

  it('shows the value but no band when under half of the field is mapped', () => {
    const vigour = find(
      run({ metrics: (_, col) => (col >= 4 ? { ndvi: undefined } : undefined) }),
      'vigour',
    );
    expect(vigour.available).toBe(true);
    expect(vigour.rated).toEqual({ word: 'Not rated', symbol: '–', band: 'none' });
    expect(vigour.sentence).toBe(
      'Crop cover (NDVI 0.72) is partly hidden: only 40% of the field could be read.',
    );
  });

  it('is not available when under a fifth of the field is mapped: listed once, not as a finding', () => {
    const result = run({ metrics: (_, col) => (col >= 1 ? { ndvi: undefined } : undefined) });
    expect(has(result, 'vigour')).toBe(false);
    expect(result.missing).toContainEqual({
      what: 'Crop cover, leaf health and crop water',
      reason: 'only 10% of the field could be read (the rest is hidden by cloud).',
    });
  });

  it('says a pass that cloud hid completely has no usable picture, in one line for all optical parts', () => {
    // The pass has a date, but no cell has an optical value.
    const result = run({
      base: { ...HEALTHY, ndvi: undefined, ndre: undefined, ndmi: undefined },
    });
    expect(has(result, 'vigour')).toBe(false);
    expect(has(result, 'chlorophyll')).toBe(false);
    expect(result.missing.map((m) => m.what)).toEqual(['Crop cover, leaf health and crop water']);
    expect(result.missing[0]?.reason).toBe(
      'the 10 Feb pass was hidden by cloud, so there is no usable picture.',
    );
  });

  it('names the period when there is no pass at all', () => {
    const result = run({
      base: { ...HEALTHY, ndvi: undefined },
      input: { imagery: null },
    });
    expect(result.missing[0]?.reason).toBe(
      'no clear satellite picture of the field in this period.',
    );
  });

  it('says radar and the optical picture disagree about crop cover, with a share limit', () => {
    const sentence = (rvi: number, ndvi: number): string =>
      find(run({ base: { ...HEALTHY, rvi, ndvi } }), 'vigour').sentence;
    const text =
      'The radar and the optical picture disagree about crop cover; walk the field to see which is right.';
    // Radar dense (Good), optical bare (Bad).
    expect(sentence(0.9, 0.22)).toContain(text);
    // The other way round.
    expect(sentence(0.1, 0.8)).toContain(text);
    // They agree.
    expect(sentence(0.9, 0.8)).not.toContain('disagree');
    expect(sentence(0.1, 0.2)).not.toContain('disagree');
    // Medium on one side is not a disagreement.
    expect(sentence(0.45, 0.2)).not.toContain('disagree');
    // Only a third of the field disagreeing is not enough.
    const partly = find(
      run({
        base: { ...HEALTHY, rvi: 0.9, ndvi: 0.8 },
        metrics: box(0, 2, 0, 9, { ndvi: 0.2 }),
      }),
      'vigour',
    );
    expect(partly.sentence).not.toContain('disagree');
    // No radar index: nothing to say.
    expect(find(run({ base: { ...HEALTHY, ndvi: 0.2 } }), 'vigour').sentence).not.toContain(
      'disagree',
    );
  });
});

describe('compared with usual', () => {
  it('reports near usual, with the difference and the years compared', () => {
    const usual = find(run(), 'vs_usual');
    expect(usual.rated).toEqual({ word: 'Near usual', symbol: '●', band: 'good' });
    expect(usual.sentence).toBe(
      'Compared with this field’s usual for these dates (3 years), growth is near usual (+0.01 NDVI).',
    );
  });

  it('reports below usual only when z <= -1 AND the difference <= -0.05', () => {
    const below = find(
      run({ base: { ...HEALTHY, ndvi_anomaly_z: -1.5, ndvi_anomaly: -0.1 } }),
      'vs_usual',
    );
    expect(below.rated).toEqual({ word: 'Below usual', symbol: '▼', band: 'medium' });
    expect(below.sentence).toBe(
      'Compared with this field’s usual for these dates (3 years), growth is below usual (−0.10 NDVI). 100% of the field is below usual.',
    );

    const smallDifference = find(
      run({ base: { ...HEALTHY, ndvi_anomaly_z: -1.5, ndvi_anomaly: -0.03 } }),
      'vs_usual',
    );
    expect(smallDifference.rated.word).toBe('Near usual');
    expect(smallDifference.sentence).not.toContain('below usual');
  });

  it('reports well below and above usual', () => {
    const well = find(
      run({ base: { ...HEALTHY, ndvi_anomaly_z: -2.6, ndvi_anomaly: -0.2 } }),
      'vs_usual',
    );
    expect(well.rated).toEqual({ word: 'Well below usual', symbol: '▼▼', band: 'bad' });
    expect(well.sentence).toContain('growth is well below usual (−0.20 NDVI)');

    const above = find(
      run({ base: { ...HEALTHY, ndvi_anomaly_z: 1.4, ndvi_anomaly: 0.1 } }),
      'vs_usual',
    );
    expect(above.rated.word).toBe('Above usual');
    expect(above.sentence).toContain('growth is above usual (+0.10 NDVI)');
  });

  it('counts the share of the field that is below usual cell by cell', () => {
    const usual = find(
      run({ metrics: NE({ ndvi_anomaly_z: -1.8, ndvi_anomaly: -0.15 }) }),
      'vs_usual',
    );
    expect(usual.sentence).toContain('9% of the field is below usual.');
    expect(usual.rated.word).toBe('Near usual');
  });

  it('shows both when growth is below usual but vigour is Good (no merging)', () => {
    const result = run({
      base: { ...HEALTHY, ndvi: 0.75, ndvi_anomaly_z: -1.6, ndvi_anomaly: -0.09 },
    });
    expect(find(result, 'vigour').rated.word).toBe('Good');
    expect(find(result, 'vs_usual').rated.word).toBe('Below usual');
    expect(find(result, 'vs_usual').available).toBe(true);
  });

  it('is not ready while the history is being built: one fixed plain sentence, no finding', () => {
    const result = run({
      input: { history: { status: 'building', years_used: 0, observations: 0, window_days: 15 } },
    });
    expect(has(result, 'vs_usual')).toBe(false);
    expect(result.missing).toContainEqual({
      what: 'Compared with usual',
      reason: 'not ready yet; this field’s history is still being built.',
    });
  });

  it('explains each history status with a fixed sentence', () => {
    const reason = (status: 'not_started' | 'unavailable'): string | undefined =>
      run({
        input: { history: { status, years_used: 0, observations: 0, window_days: 15 } },
      }).missing.find((m) => m.what === 'Compared with usual')?.reason;
    expect(reason('not_started')).toBe('not ready yet; this field’s history has not been set up.');
    expect(reason('unavailable')).toBe('not available; no history is set up for this field.');
  });

  it('needs at least three earlier years', () => {
    const result = run({
      input: {
        history: { status: 'ready', years_used: 2, observations: 5, window_days: 15 },
      },
    });
    expect(has(result, 'vs_usual')).toBe(false);
    expect(result.missing.find((m) => m.what === 'Compared with usual')?.reason).toBe(
      'needs at least 3 earlier years; this field has 2.',
    );
  });

  it('never prints the server’s own reason texts', () => {
    const history = {
      status: 'unavailable' as const,
      years_used: 0,
      observations: 0,
      window_days: 0,
      reasons: ['No history database is configured (set DATABASE_URI).'],
    };
    const result = run({ input: { history } });
    const text = JSON.stringify([result.findings, result.missing]);
    expect(text).not.toMatch(/DATABASE_URI|database|configured/i);
    // Whatever the wording, only the fixed sentence is used.
    const technical = run({
      input: {
        history: {
          ...history,
          status: 'building',
          reasons: ['z-score spread under 0.02 sigma, orbit 136, 1 dB'],
        },
      },
    });
    expect(technical.missing).toEqual([
      {
        what: 'Compared with usual',
        reason: 'not ready yet; this field’s history is still being built.',
      },
    ]);
  });

  it('says so when no comparison was returned at all', () => {
    const result = run({
      base: { ...HEALTHY, ndvi_anomaly_z: undefined, ndvi_anomaly: undefined },
      input: { history: null },
    });
    expect(has(result, 'vs_usual')).toBe(false);
    expect(result.missing).toEqual([
      { what: 'Compared with usual', reason: 'no comparison with past years was returned.' },
    ]);
  });
});

describe('water', () => {
  it('names the radar soil moisture with a neutral symbol and rates the crop water content', () => {
    const water = find(run(), 'water');
    expect(water.available).toBe(true);
    expect(water.sentence).toBe(
      'Soil moisture (radar, 9 Feb) is adequate ◐ compared with this field’s own last two years. ' +
        'A dense crop hides some of the soil signal. Crop water content (NDMI) is Good ✓.',
    );
    expect(water.rated).toEqual({ word: 'Good', symbol: '✓', band: 'good' });
  });

  it('uses Dry / Adequate / Wet with ○ ◐ ●, never Good or Bad', () => {
    const dry = find(run({ base: { ...HEALTHY, ndvi: 0.5, rsm: 0.1, ndmi: undefined } }), 'water');
    expect(dry.sentence).toBe(
      'Soil moisture (radar, 9 Feb) is dry ○ compared with this field’s own last two years. 100% of the field is dry.',
    );
    expect(dry.rated).toEqual({ word: 'Dry', symbol: '○', band: 'dry' });

    const wet = find(run({ base: { ...HEALTHY, ndvi: 0.5, rsm: 0.8, ndmi: undefined } }), 'water');
    expect(wet.sentence).toContain('is wet ●');
    expect(wet.sentence).toContain('100% of the field is wet.');
    expect(wet.rated).toEqual({ word: 'Wet', symbol: '●', band: 'wet' });

    const adequate = find(run({ base: { ...HEALTHY, ndvi: 0.5, ndmi: undefined } }), 'water');
    expect(adequate.rated).toEqual({ word: 'Adequate', symbol: '◐', band: 'adequate' });
  });

  it('gives the share of the field that is dry', () => {
    const water = find(
      run({ base: { ...HEALTHY, ndvi: 0.5 }, metrics: NE({ rsm: 0.1 }) }),
      'water',
    );
    expect(water.sentence).toContain('9% of the field is dry.');
  });

  it('is hedged when the radar confidence is low', () => {
    const water = find(
      run({
        input: {
          radar: {
            reference_passes: 5,
            reference_months: 6,
            confidence: 'low',
            date: '2024-02-09',
          },
        },
      }),
      'water',
    );
    expect(water.sentence).toContain(
      'Soil moisture (radar, 9 Feb) is only a rough guide: it looks adequate ◐',
    );
  });

  it('leaves the radar out when it is unavailable, with a fixed sentence (never the server’s reasons)', () => {
    const result = run({
      input: {
        radar: {
          reference_passes: 0,
          reference_months: 0,
          confidence: 'unavailable',
          reasons: ['Relative orbit 136 has too few passes (3 dB spread).'],
        },
      },
    });
    const water = find(result, 'water');
    expect(water.sentence).toBe('Crop water content (NDMI) is Good ✓.');
    expect(result.missing).toEqual([
      {
        what: 'Soil moisture (radar)',
        reason: 'no usable radar picture of this field for these dates.',
      },
    ]);
  });

  it('says no radar was returned when there is none', () => {
    const result = run({
      base: { ...HEALTHY, rsm: undefined },
      input: { radar: null },
    });
    expect(result.missing).toContainEqual({
      what: 'Soil moisture (radar)',
      reason: 'no radar soil moisture was returned.',
    });
  });

  it('is not a finding when there is neither radar nor crop water content', () => {
    const result = run({ base: { ...HEALTHY, rsm: undefined, ndmi: undefined } });
    expect(has(result, 'water')).toBe(false);
    expect(result.missing.map((m) => m.what)).toEqual(
      expect.arrayContaining(['Soil moisture (radar)', 'Crop water content']),
    );
  });

  it('rates a dry crop Bad by NDMI', () => {
    const water = find(run({ base: { ...HEALTHY, ndmi: 0.1 } }), 'water');
    expect(water.sentence).toContain('Crop water content (NDMI) is Bad ×.');
    expect(water.rated.word).toBe('Bad');
  });
});

describe('leaf chlorophyll', () => {
  it('is Good with no weak area', () => {
    const chlorophyll = find(run(), 'chlorophyll');
    expect(chlorophyll.rated.word).toBe('Good');
    expect(chlorophyll.sentence).toBe(
      'Leaf health (chlorophyll, a nitrogen sign) is Good (NDRE 0.45). No weak areas found.',
    );
  });

  it('names the same area as zone A when the weak leaves lie in it', () => {
    const chlorophyll = find(run({ metrics: NE({ ndvi: 0.2, ndre: 0.1 }) }), 'chlorophyll');
    expect(chlorophyll.sentence).toContain('Lowest in the same area as zone A.');
  });

  it('gives its own region when the weak leaves are elsewhere', () => {
    const chlorophyll = find(
      run({ metrics: layers(NE({ ndvi: 0.2 }), box(7, 9, 0, 2, { ndre: 0.1 })) }),
      'chlorophyll',
    );
    expect(chlorophyll.sentence).toContain('Lowest in the south-west part.');
  });

  it('says low across the whole field when nearly all of it is Bad', () => {
    const chlorophyll = find(run({ base: { ...HEALTHY, ndre: 0.1 } }), 'chlorophyll');
    expect(chlorophyll.rated.word).toBe('Bad');
    expect(chlorophyll.sentence).toContain('Low across the whole field.');
  });

  it('adds the weakest area of the unrated index (CIre) in a dense crop, with no rating', () => {
    const lowNorth = box(0, 2, 0, 9, { cire: 1 });
    const result = run({ base: { ...HEALTHY, cire: 3 }, metrics: lowNorth });
    const chlorophyll = find(result, 'chlorophyll');
    expect(chlorophyll.sentence).toContain(
      'In this dense crop, leaf health is relatively lower in the northern part.',
    );
    expect(chlorophyll.sentence).not.toMatch(/CIre/i);
    // A sparse crop does not get it.
    const sparse = find(
      run({ base: { ...HEALTHY, ndvi: 0.5, cire: 3 }, metrics: lowNorth }),
      'chlorophyll',
    );
    expect(sparse.sentence).not.toContain('relatively lower');
  });

  it('is not a finding without NDRE, and is listed once as "Leaf health"', () => {
    const result = run({ base: { ...HEALTHY, ndre: undefined } });
    expect(has(result, 'chlorophyll')).toBe(false);
    expect(result.missing.map((m) => m.what)).toEqual(['Leaf health']);
  });
});

describe('terrain', () => {
  const rel = (value: number) => ({ relative_elevation_m: value, slope_deg: 1 });

  it('is left out without per-cell terrain', () => {
    expect(run().findings.map((f) => f.id)).not.toContain('terrain');
    const off = run({
      base: { ...HEALTHY, ...rel(-3) },
      input: { terrain: { ...TERRAIN, per_cell_available: false } },
    });
    expect(off.findings.map((f) => f.id)).not.toContain('terrain');
  });

  it('says flat with no clear low spots', () => {
    const terrain = find(
      run({ base: { ...HEALTHY, ...rel(0.3) }, input: { terrain: TERRAIN } }),
      'terrain',
    );
    expect(terrain.sentence).toBe('Ground is flat; no clear low spots.');
    expect(terrain.rated.band).toBe('none');
  });

  it('only calls a low spot 2 m or more below its surroundings', () => {
    const shallow = find(
      run({ base: { ...HEALTHY, ...rel(-1.7) }, input: { terrain: TERRAIN } }),
      'terrain',
    );
    expect(shallow.sentence).toBe('Ground is flat; no clear low spots.');

    const edge = find(
      run({ base: { ...HEALTHY, ...rel(-2) }, input: { terrain: TERRAIN } }),
      'terrain',
    );
    expect(edge.sentence).toContain('100% lies 2 m or more below its surroundings');
  });

  it('says how much lies low and where, and whether the ground slopes', () => {
    const terrain = find(
      run({
        base: { ...HEALTHY, relative_elevation_m: 0.2, slope_deg: 4 },
        metrics: box(7, 9, 7, 9, { relative_elevation_m: -2.6 }),
        input: { terrain: TERRAIN },
      }),
      'terrain',
    );
    expect(terrain.sentence).toBe(
      'Ground is sloping; 9% lies 2 m or more below its surroundings (water may collect), in the south-east part.',
    );
  });

  it('is left out for a tiny field', () => {
    const result = run({
      rows: 1,
      cols: 3,
      base: { ...HEALTHY, ...rel(-3) },
      input: { terrain: TERRAIN },
    });
    expect(result.findings.map((f) => f.id)).not.toContain('terrain');
  });
});

describe('all findings', () => {
  it('come in the order vigour, usual, water, chlorophyll, terrain', () => {
    const result = run({
      base: { ...HEALTHY, relative_elevation_m: 0, slope_deg: 1 },
      input: { terrain: TERRAIN },
    });
    expect(result.findings.map((f) => f.id)).toEqual([
      'vigour',
      'vs_usual',
      'water',
      'chlorophyll',
      'terrain',
    ]);
  });

  it('uses plain words: no jargon, no other platform, under 20 words a sentence', () => {
    const scenarios: Options[] = [
      {},
      {
        metrics: NE({
          ndvi: 0.2,
          ndre: 0.1,
          rsm: 0.1,
          ndvi_anomaly_z: -2.4,
          ndvi_anomaly: -0.2,
        }),
      },
      { base: { ...HEALTHY, ndvi: 0.15, msavi2: 0.3 } },
      { base: { ...HEALTHY, ndvi: 0.9, cire: 3 } },
      {
        base: { ...HEALTHY, relative_elevation_m: -3, slope_deg: 5 },
        input: { terrain: TERRAIN },
      },
    ];
    for (const options of scenarios) {
      for (const finding of run(options).findings) {
        expect(finding.sentence).not.toMatch(
          /\bdB\b|orbit|z-score|percentile|sigma|Farmonaut|\bSAVI\b|MSAVI|\bEVI\b/,
        );
        for (const part of finding.sentence.split(/(?<=[.!?;])\s+/)) {
          expect(part.split(/\s+/).length, part).toBeLessThanOrEqual(20);
        }
      }
    }
  });

  it('reports the facts the confidence line needs', () => {
    const facts = run({ base: { ...HEALTHY, ndvi: 0.15 } }).facts;
    expect(facts.vigourBadShare).toBeGreaterThan(0.99);
    expect(facts.anomalyAvailable).toBe(true);
    expect(facts.anomalyBand).toBe('normal');
    expect(nth([facts.meanNdvi], 0)).toBeCloseTo(0.15, 5);
  });
});
