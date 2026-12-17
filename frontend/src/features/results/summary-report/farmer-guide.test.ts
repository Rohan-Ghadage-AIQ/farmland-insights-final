import { describe, expect, it } from 'vitest';
import type { FarmAnalysisRequest } from '@/domain';
import { buildSummaryModel } from './build';
import { exampleSummaryModel } from './fixtures';
import {
  GUIDE_CLOSING,
  PADDY_NOTE,
  POTATO_NOTE,
  buildFarmerGuide,
  guideFactsOf,
  squareSizeText,
  sowingText,
  type GuideFacts,
} from './farmer-guide';
import { guidePages, guideSectionHeightPx } from './page-fit';
import { renderSummaryHtml } from './render';
import { GENERATED, REQUEST, makeInput } from './satellite-test-support';

const BASE: GuideFacts = {
  gridSizeM: null,
  paddy: false,
  potato: false,
  sowingGiven: false,
  cropAgeDays: null,
};

const allText = (facts: GuideFacts): string =>
  buildFarmerGuide(facts)
    .sections.flatMap((s) => s.blocks.map((b) => `${b.lead ?? ''} ${b.text}`))
    .join(' | ');

describe('the farmer guide', () => {
  it('has the draft sections 2 to 9 in order', () => {
    expect(buildFarmerGuide(BASE).sections.map((s) => s.heading)).toEqual([
      'The map',
      'The readings, one by one',
      'Young and ripening crops',
      'Why we ask for your sowing date',
      'Edges, trees and small fields',
      'What the satellite cannot tell you',
      'Walk-the-field checklist',
      'Who to call',
    ]);
  });

  it('keeps the KVK and the Kisan Call Centre number exact', () => {
    const text = allText(BASE);
    expect(text).toContain('Kisan Call Centre: 1800-180-1551.');
    expect(text).toContain('call the Kisan Call Centre on 1800-180-1551');
    expect(text).toContain('Your local KVK (Krishi Vigyan Kendra):');
    expect(buildFarmerGuide(BASE).closing).toBe(GUIDE_CLOSING);
  });

  it('describes leaf colour and crop water without overclaiming', () => {
    const text = allText(BASE);
    expect(text).toContain(
      'Use a soil test or your Soil Health Card before adding any fertiliser.',
    );
    expect(text).toContain('How much water the leaves seem to hold.');
  });

  it('shows the paddy note only for paddy rice and the potato note only for potato', () => {
    expect(allText(BASE)).not.toContain(PADDY_NOTE);
    expect(allText(BASE)).not.toContain(POTATO_NOTE);
    expect(allText({ ...BASE, paddy: true })).toContain(PADDY_NOTE);
    expect(allText({ ...BASE, potato: true })).toContain(POTATO_NOTE);
    expect(allText({ ...BASE, potato: true })).not.toContain(PADDY_NOTE);
  });

  it('names the grid square size used, or the 50 m default', () => {
    expect(squareSizeText(null)).toMatch(/^The map squares are 50 m by 50 m unless you chose/);
    expect(squareSizeText(20)).toMatch(/^The map squares in this report are 20 m by 20 m\./);
    expect(allText({ ...BASE, gridSizeM: 10 })).toContain('10 m by 10 m');
  });

  it('words the sowing-date paragraph for a run with and without a sowing date', () => {
    expect(sowingText({ sowingGiven: false, cropAgeDays: null }).join(' ')).toContain(
      'No sowing date was given for this report, so the advice stays general.',
    );
    expect(sowingText({ sowingGiven: true, cropAgeDays: 45 }).join(' ')).toContain(
      'your crop is about 45 days old',
    );
    const noAge = sowingText({ sowingGiven: true, cropAgeDays: null }).join(' ');
    expect(noAge).toContain('You gave a sowing date for this report.');
    expect(noAge).not.toContain('days old');
  });
});

describe('guideFactsOf', () => {
  it('reads the grid size, crop and sowing date from the run', () => {
    const facts = guideFactsOf(
      makeInput({
        input: {
          request: {
            ...REQUEST,
            grid_size: 20,
            crop_category: 'cereals_paddy_rice',
            sowing_date: '2024-01-01',
          },
          stage: { growth_stage: 'vegetative', days_after_sowing: 46, stage_note: null },
        },
      }),
    );
    expect(facts).toEqual({
      gridSizeM: 20,
      paddy: true,
      potato: false,
      sowingGiven: true,
      cropAgeDays: 46,
    });
  });

  it('knows potato by name and falls back without a request', () => {
    const potato = guideFactsOf(
      makeInput({
        input: {
          request: {
            ...REQUEST,
            crop_category: 'Potatoes' as FarmAnalysisRequest['crop_category'],
          },
        },
      }),
    );
    expect(potato.potato).toBe(true);
    expect(potato.paddy).toBe(false);
    const none = guideFactsOf({ cells: [], generatedAt: GENERATED });
    expect(none).toEqual(BASE);
  });
});

describe('the guide pages', () => {
  it('fits every sheet inside one A4 page', () => {
    for (const facts of [BASE, { ...BASE, paddy: true, potato: true, sowingGiven: true }]) {
      const guide = buildFarmerGuide(facts);
      const pages = guidePages(guide);
      expect(pages.flat()).toEqual(guide.sections);
      for (const page of pages) {
        const height = page.reduce((sum, s) => sum + guideSectionHeightPx(s), 0);
        expect(height).toBeLessThanOrEqual(1028);
      }
    }
  });

  it('is printed after the two main pages', () => {
    const model = buildSummaryModel(makeInput());
    expect(model.guide).toBeTruthy();
    const html = renderSummaryHtml(model);
    expect(html).toContain('id="page-3"');
    expect(html).toContain('How to read this report');
    expect(html.indexOf('id="page-2"')).toBeLessThan(html.indexOf('How to read this report'));
    expect(html).toContain('1800-180-1551');
  });

  it('is left out when the model carries no guide', () => {
    const html = renderSummaryHtml(exampleSummaryModel);
    expect(html).not.toContain('id="page-3"');
  });
});
