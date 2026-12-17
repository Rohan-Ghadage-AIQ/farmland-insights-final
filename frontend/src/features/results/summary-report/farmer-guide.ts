import { findCrop, normalizeForSearch } from '@/domain';
import type { ReportInput } from '../report';

/**
 * "How to read this report": the farmer guide approved in docs/farmer-report-draft.md (sections 2
 * to 9), in its own simple words. Most of it is fixed text; a few lines follow the run: the grid
 * square size, the paddy and potato notes, and the sowing-date paragraph.
 */

export const GUIDE_TITLE = 'How to read this report';

/** One paragraph or list item; `lead` is shown in bold before the text. */
export interface GuideBlock {
  readonly lead: string | null;
  readonly text: string;
  /** Items of the same list kind next to each other form one list. */
  readonly list: 'ul' | 'ol' | null;
}

export interface GuideSection {
  readonly heading: string;
  readonly blocks: readonly GuideBlock[];
}

export interface FarmerGuide {
  readonly title: string;
  readonly sections: readonly GuideSection[];
  readonly closing: string;
}

/** What the dynamic parts of the guide depend on. */
export interface GuideFacts {
  /** The request's grid size in metres; null when not known (the default 50 m is then assumed). */
  readonly gridSizeM: number | null;
  readonly paddy: boolean;
  readonly potato: boolean;
  readonly sowingGiven: boolean;
  /** Days after sowing, when the run worked it out. */
  readonly cropAgeDays: number | null;
}

export const DEFAULT_GRID_M = 50;

const p = (text: string, lead: string | null = null): GuideBlock => ({ lead, text, list: null });
const li = (text: string, lead: string | null = null): GuideBlock => ({ lead, text, list: 'ul' });
const ol = (text: string, lead: string | null = null): GuideBlock => ({ lead, text, list: 'ol' });

export const PADDY_NOTE =
  'Standing water is normal and needed. Ignore "wet" and "check drainage" advice while the field is flooded. Low green readings just after transplanting are normal. Check water depth instead.';
export const POTATO_NOTE =
  'Cool, cloudy, damp or drizzly weather can favour late blight. Check leaves often for dark, wet-looking patches.';
export const KISAN_CALL_CENTRE = '1800-180-1551';

export const GUIDE_CLOSING =
  'This report points to where to look. It does not diagnose. Confirm with your own eyes, a soil check or your KVK before spraying or applying fertiliser. Follow the label and local advice.';

const POTATO_NAMES: readonly string[] = ['potato', 'potatoes', 'aloo'];

/** The guide's facts from the run's request and stage. */
export function guideFactsOf(input: ReportInput): GuideFacts {
  const request = input.request;
  const grid = request?.grid_size;
  const given = (request?.crop_category ?? '').trim();
  const crop = findCrop(given);
  const days = input.stage?.days_after_sowing;
  return {
    gridSizeM: typeof grid === 'number' && Number.isFinite(grid) && grid > 0 ? grid : null,
    paddy: given === 'cereals_paddy_rice' || crop?.category === 'cereals_paddy_rice',
    potato: crop?.english === 'Potatoes' || POTATO_NAMES.includes(normalizeForSearch(given)),
    sowingGiven: Boolean(request?.sowing_date),
    cropAgeDays:
      typeof days === 'number' && Number.isFinite(days) && days >= 0 ? Math.round(days) : null,
  };
}

/** "The map squares are 20 m by 20 m." or the default-size sentence. */
export function squareSizeText(gridSizeM: number | null): string {
  const tail =
    "For a field under 2 acres, choose the smallest size (10 m). The satellite's own dots are 10 m for green growth and 20 m for leaf colour and crop water. In a field under about 1 hectare (2.5 acres), or a narrow one, treat colours as a hint only.";
  if (gridSizeM === null) {
    return `The map squares are ${String(DEFAULT_GRID_M)} m by ${String(DEFAULT_GRID_M)} m unless you chose another size. ${tail}`;
  }
  const size = String(Math.round(gridSizeM * 10) / 10);
  return `The map squares in this report are ${size} m by ${size} m. ${tail}`;
}

/** Section 5, worded for a run with or without a sowing date. */
export function sowingText(facts: Pick<GuideFacts, 'sowingGiven' | 'cropAgeDays'>): string[] {
  const first =
    "The same reading means different things at different crop ages. Your sowing date lets us estimate the crop's age, so we leave out advice that does not fit, such as fertiliser advice on a very young crop.";
  if (!facts.sowingGiven) {
    return [
      first,
      'No sowing date was given for this report, so the advice stays general. Add your sowing date next time.',
    ];
  }
  const age =
    facts.cropAgeDays === null
      ? 'You gave a sowing date for this report.'
      : `You gave a sowing date, so your crop is about ${String(facts.cropAgeDays)} day${facts.cropAgeDays === 1 ? '' : 's'} old.`;
  return [
    first,
    `${age} The age is a rough estimate, because varieties and sowing methods differ.`,
  ];
}

export function buildFarmerGuide(facts: GuideFacts): FarmerGuide {
  const weather: GuideBlock[] = [
    li(
      'Temperature forecasts for tomorrow and the day after are fairly reliable. Rain forecasts are less so: a shower may miss your field. Four to seven days ahead is only a rough guide. Look again every day.',
    ),
    li('Check soil moisture and your water source. Ask your KVK.', 'Rain below normal:'),
    li('No action needed from this alone.', 'Rain near normal:'),
    li('Make sure water can drain from low spots.', 'Rain above average:'),
    li(
      `It can favour fungal and bacterial disease. Check leaves, especially lower and shaded ones. If you see spots, powder or wilting, show a sample to your KVK or call the Kisan Call Centre on ${KISAN_CALL_CENTRE}. Follow the product label and local advice.`,
      'Humid weather:',
    ),
  ];
  if (facts.potato) weather.push(li(POTATO_NOTE, 'Potato only:'));

  const readings: GuideBlock[] = [
    p(
      'Like looking at your field from a roof: how green and leafy it is. Green weeds look like crop to the satellite. SAVI works better when the crop is small. EVI still shows differences in thick crops.',
      'Green growth (NDVI, SAVI, EVI).',
    ),
    li(
      'The crop is thin here. Look for the reason: water, nutrients, pests or disease. The satellite cannot tell which. If the crop is very young, newly transplanted, flooded (paddy) or ripening, low can be normal.',
      'Low:',
    ),
    li(
      'Check for fallen plants and for disease in shaded patches. The satellite cannot say if fertiliser is needed.',
      'Very high:',
    ),
    p('Like holding a leaf up to the light: deep green or pale.', 'Leaf colour (NDRE).'),
    li(
      'Pale leaves can come from lack of water, standing water, disease, crop age, or shortage of nutrients such as nitrogen, zinc, iron or sulphur. On a young, thin crop this reading is not reliable. Use a soil test or your Soil Health Card before adding any fertiliser.',
      'Low:',
    ),
    p(
      'How much water the leaves seem to hold. It also changes with how thick the crop is.',
      'Crop water (NDMI).',
    ),
    li(
      'The crop may be thin, young, or short of water. Check the soil and the leaves before you decide.',
      'Low:',
    ),
    li(
      'Usually normal in a thick, healthy crop. Check drainage only if you also see standing water.',
      'High:',
    ),
    p(
      'Radar sees through cloud. It compares the top few centimetres of soil with the driest and wettest this field has been in the last two years. It is not an amount of water. It is less reliable under a tall, thick crop, in a flooded field, or just after ploughing.',
      'Soil wetness from radar.',
    ),
    li(
      'Dig down to where the roots are and feel the soil. Irrigate only if it is dry at root depth. Ask your KVK how often your crop needs water at its present age.',
      'Dry or wet:',
    ),
    p('', 'Rain and weather.'),
    ...weather,
  ];
  if (facts.paddy) readings.push(p(PADDY_NOTE, 'Paddy (rice) only:'));

  const sections: GuideSection[] = [
    {
      heading: 'The map',
      blocks: [
        p(
          'Your field is cut into squares. Each square gets one colour. Tap a square to see its reading and what it means.',
        ),
        li(
          'They run from "Needs attention" to "Healthy". The weakest part of your field shows the "needs attention" colour even when the whole field is fine. So start there, but do not panic.',
          'Colours compare parts of your own field.',
        ),
        li(
          'Good (0.70 or more): nothing stands out, carry on with normal care. Medium (0.40 to 0.69): visit when you can. Bad (below 0.40): go and look first. These limits are a first guide. They have not yet been checked against field visits. A good score does not mean there is no pest or disease.',
          'Score for each area:',
        ),
        li(
          'They mean "No data": cloud, shadow, or no usable reading. They are not good or bad news. Look at them yourself.',
          'Grey or patterned squares:',
        ),
      ],
    },
    { heading: 'The readings, one by one', blocks: readings },
    {
      heading: 'Young and ripening crops',
      blocks: [
        p(
          'A new crop has little green. A ripening crop turns yellow. Both give low readings, and that can be normal. We also compare your field with the average of its own last 3 years for the same dates. This helps only if you grew a similar crop and sowed at about the same time. A young crop that is much thinner than you expected still needs a visit.',
        ),
      ],
    },
    { heading: 'Why we ask for your sowing date', blocks: sowingText(facts).map((t) => p(t)) },
    {
      heading: 'Edges, trees and small fields',
      blocks: [
        li(
          "The line around your field was drawn on a map and may be a few metres off. An edge square can include your bund, a road, trees or your neighbour's crop. If only edge squares look bad, the cause is often not your crop. Check inner squares first.",
          'Edges:',
        ),
        li(
          'Trees, bunds, channels, tracks and sheds make a square look weaker than the crop.',
          'Inside the field:',
        ),
        li(squareSizeText(facts.gridSizeM), 'Square size:'),
        li(
          '1 hectare = 2.47 acres. 1 acre = 40 guntha. A bigha is different in each area; check your land record.',
          'Units:',
        ),
      ],
    },
    {
      heading: 'What the satellite cannot tell you',
      blocks: [
        li('Why a crop is weak, or which disease or pest it is.'),
        li('Crop from weeds.'),
        li('How much fertiliser or water to give, or how much you will harvest.'),
        li('Anything under cloud. Thin haze or fog can also make the crop look weaker.'),
        li(
          'What your field looks like today. Pictures come about every 5 days, but cloud can make them 10 days old or more, and weeks old in the monsoon. Check the picture date on the report. If you irrigated, sprayed or it rained after that date, the field may already look different.',
        ),
        li('Whether an insurance claim will be paid. Ask your bank or insurer.'),
      ],
    },
    {
      heading: 'Walk-the-field checklist',
      blocks: [
        ol(
          'Tap the square on the map and note nearby landmarks: a tree, pump, gate or bund corner. Walk toward it with your phone location on. Phone GPS can be 5 to 10 m off, so look around an area about 20 m wide.',
          'Find the spot.',
        ),
        ol('Or is it a tree, bund, track or bare patch?', 'Ask: is it crop?'),
        ol(
          'Especially lower and shaded ones. Look for spots, powder, wilting or pale colour.',
          'Look at the leaves,',
        ),
        ol(
          'Is it dry, damp or soggy? Is there standing water or fallen crop?',
          'Feel the soil at root depth.',
        ),
        ol(
          'Take photos. Show a sample to your KVK if unsure. Follow the product label for anything you apply.',
          'Note and share.',
        ),
        p(
          "The satellite may have read a bund, tree, shadow or neighbour's field. Trust your eyes, and tell the person who gave you this report so they can check the boundary.",
          'If the spot looks fine:',
        ),
      ],
    },
    {
      heading: 'Who to call',
      blocks: [
        li('Take a sample or photos.', 'Your local KVK (Krishi Vigyan Kendra):'),
        li(
          'Every day, 6 am to 10 pm, in 22 languages.',
          `Kisan Call Centre: ${KISAN_CALL_CENTRE}.`,
        ),
        li('For insurance.', 'Your bank or insurer:'),
      ],
    },
  ];
  return { title: GUIDE_TITLE, sections, closing: GUIDE_CLOSING };
}
