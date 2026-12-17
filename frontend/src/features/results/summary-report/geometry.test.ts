import { describe, expect, it } from 'vitest';
import type { GridAnalysisFeature } from '@/domain';
import { makeCell, makeCellGrid, nth } from '../test-support';
import { bboxOf, centroidOf, regionName, type Bbox } from './geometry';

function withGeometry(
  geometry: GridAnalysisFeature['geometry'],
  id: string | number = 'g',
): GridAnalysisFeature {
  const base = makeCell(id);
  return { ...base, geometry };
}

const near = (actual: number | undefined, expected: number, digits = 9): void => {
  expect(actual).toBeCloseTo(expected, digits);
};

describe('bboxOf', () => {
  it('is null without cells', () => {
    expect(bboxOf([])).toBeNull();
  });

  it('covers every corner of every cell, as [west, south, east, north]', () => {
    const cells = makeCellGrid(2, 3);
    const box = bboxOf(cells);
    expect(box).not.toBeNull();
    near(box?.[0], 77);
    near(box?.[2], 77.003);
    near(box?.[1], 27.999);
    near(box?.[3], 28.001);
  });

  it('includes every polygon of a multi-polygon', () => {
    const cell = withGeometry({
      type: 'MultiPolygon',
      coordinates: [
        [
          [
            [10, 10],
            [11, 10],
            [11, 11],
            [10, 11],
            [10, 10],
          ],
        ],
        [
          [
            [20, 20],
            [21, 20],
            [21, 21],
            [20, 21],
            [20, 20],
          ],
        ],
      ],
    });
    expect(bboxOf([cell])).toEqual([10, 10, 21, 21]);
  });

  it('skips broken positions and is null when nothing is usable', () => {
    const broken = withGeometry({
      type: 'Polygon',
      coordinates: [
        [
          [Number.NaN, 1],
          [Number.NaN, 2],
        ],
      ],
    });
    expect(bboxOf([broken])).toBeNull();
  });
});

describe('centroidOf', () => {
  it('is the middle of a square', () => {
    const c = centroidOf(makeCell('1', { origin: [77, 28], cellSize: 0.002 }));
    near(c?.[0], 77.001);
    near(c?.[1], 28.001);
  });

  it('is area-weighted, not the mean of the corners', () => {
    // An L-shape: the corner mean would be (1.2, 1.2) with 6 corners, the real centroid is (0.8333, 0.8333).
    const lShape = withGeometry({
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [2, 0],
          [2, 1],
          [1, 1],
          [1, 2],
          [0, 2],
          [0, 0],
        ],
      ],
    });
    const c = centroidOf(lShape);
    near(c?.[0], 5 / 6, 6);
    near(c?.[1], 5 / 6, 6);
  });

  it('does not depend on the winding order', () => {
    const cw = withGeometry({
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [0, 3],
          [3, 3],
          [3, 0],
          [0, 0],
        ],
      ],
    });
    const c = centroidOf(cw);
    near(c?.[0], 1.5);
    near(c?.[1], 1.5);
  });

  it('subtracts holes', () => {
    // A 4x4 square with a 2x2 hole in its east half: the centroid moves west.
    const holed = withGeometry({
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [4, 0],
          [4, 4],
          [0, 4],
          [0, 0],
        ],
        [
          [2, 1],
          [4, 1],
          [4, 3],
          [2, 3],
          [2, 1],
        ],
      ],
    });
    const c = centroidOf(holed);
    // (16 * 2 - 4 * 3) / 12 = 5 / 3
    near(c?.[0], 5 / 3, 6);
    near(c?.[1], 2, 6);
  });

  it('weights each polygon of a multi-polygon by its area', () => {
    const multi = withGeometry({
      type: 'MultiPolygon',
      coordinates: [
        [
          [
            [0, 0],
            [3, 0],
            [3, 3],
            [0, 3],
            [0, 0],
          ],
        ],
        [
          [
            [10, 0],
            [11, 0],
            [11, 1],
            [10, 1],
            [10, 0],
          ],
        ],
      ],
    });
    const c = centroidOf(multi);
    // (9 * 1.5 + 1 * 10.5) / 10 = 2.4
    near(c?.[0], 2.4, 6);
    near(c?.[1], 1.4, 6);
  });

  it('stays accurate far from the origin with small cells', () => {
    const c = centroidOf(makeCell('1', { origin: [77.123456, 28.654321], cellSize: 0.0004 }));
    near(c?.[0], 77.123456 + 0.0002, 9);
    near(c?.[1], 28.654321 + 0.0002, 9);
  });

  it('falls back to the corner mean for a shape with no area', () => {
    const flat = withGeometry({
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [2, 0],
          [4, 0],
          [0, 0],
        ],
      ],
    });
    const c = centroidOf(flat);
    near(c?.[0], 2);
    near(c?.[1], 0);
  });

  it('is null without any usable position', () => {
    expect(centroidOf(withGeometry({ type: 'Polygon', coordinates: [] }))).toBeNull();
  });
});

describe('regionName', () => {
  const box: Bbox = [0, 0, 9, 9];
  const at = (lng: number, lat: number): string => regionName([lng, lat], box);

  it('names the nine parts, north up', () => {
    expect(at(1, 8)).toBe('north-west part');
    expect(at(4.5, 8)).toBe('northern part');
    expect(at(8, 8)).toBe('north-east part');
    expect(at(1, 4.5)).toBe('western part');
    expect(at(4.5, 4.5)).toBe('central part');
    expect(at(8, 4.5)).toBe('eastern part');
    expect(at(1, 1)).toBe('south-west part');
    expect(at(4.5, 1)).toBe('southern part');
    expect(at(8, 1)).toBe('south-east part');
  });

  it('puts the third boundaries into the next part', () => {
    expect(at(3, 3)).toBe('central part');
    expect(at(6, 6)).toBe('north-east part');
    expect(at(2.999, 2.999)).toBe('south-west part');
  });

  it('puts points outside the box in the nearest edge part', () => {
    expect(at(-5, 20)).toBe('north-west part');
    expect(at(50, -3)).toBe('south-east part');
  });

  it('calls a box with no width or height central on that axis', () => {
    expect(regionName([5, 7], [5, 0, 5, 9])).toBe('northern part');
    expect(regionName([2, 5], [0, 5, 9, 5])).toBe('western part');
  });

  it('agrees with the cell grid: the first row of a grid is the north', () => {
    const cells = makeCellGrid(3, 3);
    const grid = bboxOf(cells);
    expect(grid).not.toBeNull();
    if (grid === null) return;
    const names = cells.map((cell) => {
      const c = centroidOf(cell);
      return c === null ? '' : regionName(c, grid);
    });
    expect(nth(names, 0)).toBe('north-west part');
    expect(nth(names, 2)).toBe('north-east part');
    expect(nth(names, 4)).toBe('central part');
    expect(nth(names, 6)).toBe('south-west part');
    expect(nth(names, 8)).toBe('south-east part');
  });
});
