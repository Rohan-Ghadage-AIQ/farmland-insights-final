import { gridIdOf } from '@/domain';
import type { ReportInput } from '../report';
import { bandOf } from '../report-indices';
import { NOT_AVAILABLE_BELOW_COVERAGE, PARTLY_HIDDEN_BELOW_COVERAGE } from './config';
import {
  areaOf,
  bandShares,
  bandsOfIndex,
  coverageOf,
  createFieldContext,
  snap,
} from './field-data';

/**
 * Crop vigour (NDVI) as the Findings read it: the same area-weighted Good / Medium / Bad shares of
 * the mapped area. The bottom line and the to-do list use these figures, so the short report never
 * gives two different "bad" numbers. Read-only use of `field-data.ts`.
 */
export interface VigourFacts {
  /** Share (0 to 1) of the field with an NDVI reading. */
  readonly coverage: number;
  /** No (or hardly any) usable optical picture: the vigour cannot be read. */
  readonly unavailable: boolean;
  /** Less than half of the field could be read. */
  readonly partlyHidden: boolean;
  /** Share (0 to 1) of the mapped area that is Bad; null when unavailable. */
  readonly badShare: number | null;
  readonly goodShare: number | null;
  /** Grid ids of the cells whose crop cover is Bad. */
  readonly badCellIds: ReadonlySet<string>;
}

const cache = new WeakMap<ReportInput, VigourFacts>();

export function vigourFacts(input: ReportInput): VigourFacts {
  const cached = cache.get(input);
  if (cached !== undefined) return cached;

  const ctx = createFieldContext(input);
  const all = ctx.readings('ndvi');
  const coverage = coverageOf(ctx, all);
  const unavailable =
    all.length === 0 || areaOf(all) === 0 || coverage < NOT_AVAILABLE_BELOW_COVERAGE;
  let facts: VigourFacts;
  if (unavailable) {
    facts = {
      coverage,
      unavailable: true,
      partlyHidden: true,
      badShare: null,
      goodShare: null,
      badCellIds: new Set(),
    };
  } else {
    const bands = bandsOfIndex('ndvi');
    const shares = bandShares(all, bands);
    facts = {
      coverage,
      unavailable: false,
      partlyHidden: snap(coverage) < PARTLY_HIDDEN_BELOW_COVERAGE,
      badShare: shares.bad,
      goodShare: shares.good,
      badCellIds: new Set(
        all.filter((r) => bandOf(bands, r.value) === 'bad').map((r) => String(gridIdOf(r.cell))),
      ),
    };
  }
  cache.set(input, facts);
  return facts;
}
