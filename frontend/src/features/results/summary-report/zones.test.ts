import { describe, expect, it } from 'vitest';
import { nth } from '../test-support';
import { createFieldContext } from './field-data';
import { buildZones } from './zones';
import { box, layers, makeInput } from './satellite-test-support';

const BAD = { ndvi: 0.2 };

function zonesOf(options: Parameters<typeof makeInput>[0]) {
  return buildZones(createFieldContext(makeInput(options)));
}

describe('buildZones', () => {
  it('names one patch of touching Bad cells by where it sits in the field', () => {
    const { zones, scatteredNote } = zonesOf({ metrics: box(0, 2, 7, 9, BAD) });
    expect(zones).toHaveLength(1);
    const zone = nth(zones, 0).zone;
    expect(zone.letter).toBe('A');
    expect(zone.name).toBe('North-east part');
    expect(zone.sharePct).toBe(9);
    expect(zone.flags).toContain('Low crop cover ×');
    // 9 cells of about 1.09 ha each.
    expect(zone.areaHa).toBeGreaterThan(9);
    expect(zone.areaHa).toBeLessThan(11);
    expect(scatteredNote).toBeNull();
  });

  it('places the centroid inside the field, in [lng, lat]', () => {
    const { zones } = zonesOf({ metrics: box(7, 9, 0, 2, BAD) });
    const [lng, lat] = nth(zones, 0).zone.centroid;
    expect(lng).toBeGreaterThan(77);
    expect(lng).toBeLessThan(77.004);
    expect(lat).toBeLessThan(27.995);
    expect(lat).toBeGreaterThan(27.989);
    expect(nth(zones, 0).zone.name).toBe('South-west part');
  });

  it('ranks zones by size and letters them A, B, C', () => {
    const { zones } = zonesOf({
      metrics: layers(box(0, 2, 7, 9, BAD), box(7, 8, 0, 2, BAD), box(4, 5, 3, 6, BAD)),
    });
    expect(zones.map((z) => z.zone.letter)).toEqual(['A', 'B', 'C']);
    expect(zones.map((z) => z.zone.sharePct)).toEqual([9, 8, 6]);
    expect(zones.map((z) => z.zone.name)).toEqual([
      'North-east part',
      'Central part',
      'South-west part',
    ]);
  });

  it('drops a patch under 5% of the field and calls it scattered spots', () => {
    const { zones, scatteredNote } = zonesOf({ metrics: box(4, 5, 4, 5, BAD) });
    expect(zones).toEqual([]);
    expect(scatteredNote).toBe('Scattered spots (4% of the field)');
  });

  it('keeps at most three zones and sums up the rest as scattered', () => {
    const { zones, scatteredNote } = zonesOf({
      metrics: layers(
        box(0, 1, 0, 2, BAD), // 6 cells
        box(0, 1, 5, 7, BAD), // 6 cells
        box(4, 5, 0, 2, BAD), // 6 cells
        box(8, 9, 6, 8, BAD), // 6 cells: the fourth patch
      ),
    });
    expect(zones).toHaveLength(3);
    expect(scatteredNote).toBe('Scattered spots (6% of the field)');
  });

  it('joins cells that touch only at a corner', () => {
    const diagonal = layers(
      box(0, 2, 7, 9, BAD),
      box(3, 3, 6, 6, BAD), // touches the box at its south-west corner
      box(4, 4, 5, 5, BAD), // touches that one at a corner, too
    );
    const { zones } = zonesOf({ metrics: diagonal });
    expect(zones).toHaveLength(1);
    expect(nth(zones, 0).members).toHaveLength(11);
  });

  it('keeps patches that do not touch apart', () => {
    const { zones } = zonesOf({
      metrics: layers(box(0, 2, 0, 2, BAD), box(0, 2, 5, 7, BAD)),
    });
    expect(zones).toHaveLength(2);
  });

  it('calls a patch that runs across the field a strip', () => {
    const north = zonesOf({ metrics: box(0, 1, 0, 9, BAD) }).zones;
    expect(nth(north, 0).zone.name).toBe('Northern strip');
    const west = zonesOf({ metrics: box(0, 9, 0, 1, BAD) }).zones;
    expect(nth(west, 0).zone.name).toBe('Western strip');
    const middle = zonesOf({ metrics: box(4, 5, 0, 9, BAD) }).zones;
    expect(nth(middle, 0).zone.name).toBe('Central strip');
  });

  it('gives no zone list when nearly all of the field is Bad', () => {
    const { zones, scatteredNote } = zonesOf({ base: { ndvi: 0.15 } });
    expect(zones).toEqual([]);
    expect(scatteredNote).toBeNull();
  });

  it('gives no zones when there is no weak area', () => {
    const { zones, scatteredNote } = zonesOf({});
    expect(zones).toEqual([]);
    expect(scatteredNote).toBeNull();
  });

  it('does not count cells without a value as weak', () => {
    const { zones, scatteredNote } = zonesOf({
      metrics: box(0, 2, 7, 9, { ndvi: undefined }),
    });
    expect(zones).toEqual([]);
    expect(scatteredNote).toBeNull();
  });

  it('gives no zones for a tiny field', () => {
    const { zones } = zonesOf({ rows: 1, cols: 3, metrics: () => BAD });
    expect(zones).toEqual([]);
  });

  describe('flags', () => {
    const weak = box(0, 2, 7, 9, BAD);

    it('adds Dry when the radar soil moisture in the zone is dry', () => {
      const { zones } = zonesOf({ metrics: layers(weak, box(0, 2, 7, 9, { rsm: 0.15 })) });
      expect(nth(zones, 0).zone.flags).toEqual(['Low crop cover ×', 'Dry ○']);
    });

    it('does not add Dry for adequate or wet soil', () => {
      const adequate = zonesOf({ metrics: layers(weak, box(0, 2, 7, 9, { rsm: 0.45 })) });
      expect(nth(adequate.zones, 0).zone.flags).toEqual(['Low crop cover ×']);
      const wet = zonesOf({ metrics: layers(weak, box(0, 2, 7, 9, { rsm: 0.9 })) });
      expect(nth(wet.zones, 0).zone.flags).toEqual(['Low crop cover ×']);
    });

    it('adds Below usual only when both the z-score and the difference say so', () => {
      const both = zonesOf({
        metrics: layers(weak, box(0, 2, 7, 9, { ndvi_anomaly_z: -1.6, ndvi_anomaly: -0.12 })),
      });
      expect(nth(both.zones, 0).zone.flags).toContain('Below usual ×');
      const smallDifference = zonesOf({
        metrics: layers(weak, box(0, 2, 7, 9, { ndvi_anomaly_z: -1.6, ndvi_anomaly: -0.02 })),
      });
      expect(nth(smallDifference.zones, 0).zone.flags).not.toContain('Below usual ×');
    });

    it('adds Low leaf health when the chlorophyll in the zone is Bad', () => {
      const { zones } = zonesOf({ metrics: layers(weak, box(0, 2, 7, 9, { ndre: 0.12 })) });
      expect(nth(zones, 0).zone.flags).toContain('Low leaf health ×');
    });

    it('skips a flag the zone has no readings for', () => {
      const { zones } = zonesOf({
        metrics: layers(weak, box(0, 2, 7, 9, { rsm: undefined, ndre: undefined })),
      });
      expect(nth(zones, 0).zone.flags).toEqual(['Low crop cover ×']);
    });
  });
});
