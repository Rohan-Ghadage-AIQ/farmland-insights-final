import { RATING_SYMBOLS } from '@/domain';
import { NEUTRAL_SYMBOLS, bandsOfIndex, cutText } from './field-data';

const NDVI_CUTS = bandsOfIndex('ndvi').cuts;
const NDRE_CUTS = bandsOfIndex('ndre').cuts;

/** The eight terms of the glossary, in plain words, and the disclaimer from the farm expert. */

export interface GlossaryEntry {
  readonly term: string;
  readonly meaning: string;
}

export const GLOSSARY: readonly GlossaryEntry[] = [
  {
    term: 'Satellite picture date',
    meaning:
      'The day the satellite passed over the field. Clouds and shadows are mostly removed; squares hidden by them stay grey.',
  },
  {
    term: 'Crop cover (NDVI)',
    meaning: `How much green crop covers the ground and how strong it is, from 0 to 1. Below ${cutText(NDVI_CUTS[0])} is Bad, ${cutText(NDVI_CUTS[1])} or more is Good.`,
  },
  {
    term: 'Leaf health (NDRE)',
    meaning: `Leaf colour: deep green or pale. Pale leaves can come from water, disease, crop age or nutrient shortage. Check with a soil test or Soil Health Card. Below ${cutText(NDRE_CUTS[0])} is Bad, ${cutText(NDRE_CUTS[1])} or more is Good.`,
  },
  {
    term: 'Radar soil moisture',
    meaning:
      'How wet the top few centimetres of soil are, compared with this field’s own last two years. It sees through cloud. It is not a percentage of water.',
  },
  {
    term: 'Usual for the season',
    meaning:
      'This field’s own average on the same dates in its last 3 years. It helps only if a similar crop was sown at a similar time.',
  },
  {
    term: 'Hidden / no data',
    meaning:
      'Squares that cloud or shadow covered. They are left grey and are not counted in any figure.',
  },
  {
    term: 'Slope and low spots',
    meaning:
      'A low spot is ground lower than its surroundings, where water can collect. Slope is how steeply the ground falls.',
  },
  {
    term: `Symbols ${RATING_SYMBOLS.good} ${RATING_SYMBOLS.medium} ${RATING_SYMBOLS.bad}`,
    meaning: `${RATING_SYMBOLS.good} Good, ${RATING_SYMBOLS.medium} Medium, ${RATING_SYMBOLS.bad} Bad. Soil moisture uses ${NEUTRAL_SYMBOLS.dry} dry, ${NEUTRAL_SYMBOLS.adequate} adequate, ${NEUTRAL_SYMBOLS.wet} wet, because a wetter soil is not always better.`,
  },
];

export const DISCLAIMER =
  'This report uses satellite images and weather forecasts. It points to where to look; it does not diagnose. Walk the flagged zones first and confirm with your own eyes, soil checks or a local agronomist before spraying or applying fertiliser. Follow the label dose and local advice.';
