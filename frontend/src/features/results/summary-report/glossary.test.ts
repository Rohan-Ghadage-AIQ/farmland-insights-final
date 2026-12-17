import { describe, expect, it } from 'vitest';
import { DISCLAIMER, GLOSSARY } from './glossary';

describe('the glossary', () => {
  it('has the eight terms of the spec, in order', () => {
    expect(GLOSSARY.map((g) => g.term)).toEqual([
      'Satellite picture date',
      'Crop cover (NDVI)',
      'Leaf health (NDRE)',
      'Radar soil moisture',
      'Usual for the season',
      'Hidden / no data',
      'Slope and low spots',
      'Symbols ✓ ! ×',
    ]);
  });

  it('gives each term a meaning of a few plain sentences', () => {
    for (const { term, meaning } of GLOSSARY) {
      expect(meaning.trim(), term).not.toBe('');
      for (const part of meaning.split(/(?<=[.!?])\s+/)) {
        expect(part.split(/\s+/).length, part).toBeLessThanOrEqual(20);
      }
    }
  });

  it('takes the band limits from the index bands', () => {
    const text = (term: string): string => GLOSSARY.find((g) => g.term === term)?.meaning ?? '';
    expect(text('Crop cover (NDVI)')).toContain('Below 0.3 is Bad, 0.6 or more is Good');
    expect(text('Leaf health (NDRE)')).toContain('Below 0.2 is Bad, 0.4 or more is Good');
  });

  it('explains the neutral soil moisture symbols next to the rating symbols', () => {
    const symbols = GLOSSARY.find((g) => g.term.startsWith('Symbols'))?.meaning ?? '';
    expect(symbols).toContain('✓ Good, ! Medium, × Bad');
    expect(symbols).toContain('○ dry, ◐ adequate, ● wet');
  });

  it('never names the other platform or uses jargon', () => {
    const all = JSON.stringify(GLOSSARY) + DISCLAIMER;
    expect(all).not.toMatch(/farmonaut|\bdB\b|orbit|percentile|z-score|sigma/i);
  });
});

describe('the disclaimer', () => {
  it('is the text from the farm expert', () => {
    expect(DISCLAIMER).toBe(
      'This report uses satellite images and weather forecasts. It points to where to look; it does not diagnose. Walk the flagged zones first and confirm with your own eyes, soil checks or a local agronomist before spraying or applying fertiliser. Follow the label dose and local advice.',
    );
  });
});
