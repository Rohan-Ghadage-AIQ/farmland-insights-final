import { describe, expect, it } from 'vitest';
import {
  classifyAdvice,
  isFoliar,
  isHoldNutrient,
  isRoutineAdvice,
  isStageSpecific,
  plainActionText,
  shareWords,
} from './advice-text';

describe('isRoutineAdvice', () => {
  it.each([
    'Maintain current irrigation',
    'Monitor soil probes daily',
    'Routine scout for pests',
    'Standard field maintenance',
    'No change',
    'No action; check for crop lodging',
    'No further action',
    'Continue routine management',
    'Review water balance weekly',
    'Check rainfall forecast daily',
    'Check for early pests daily',
    'Flourishing; maintain management',
    'High yield potential; no action',
    'High transpiration efficiency',
    'Excellent quality potential',
    'Adequate N status; delay feeding',
    'Normal vegetation response; maintain current practices',
    'Soil moisture is adequate; no action needed',
    'Dense canopy detected; monitor for lodging risk',
    'Irrigate when MAD hits 50%',
    'Prepare supplemental water',
    // Only describes the field, nothing to do
    'High depolarization; dense canopy detected',
    'Low cross-pol scattering; sparse canopy or smooth soil',
    '',
  ])('treats %j as routine', (text) => {
    expect(isRoutineAdvice(text)).toBe(true);
  });

  it.each([
    'Apply 15 lb/ac N to low zones',
    'Execute immediate spray for yellow rust',
    'Stop all irrigation; clear drains',
    'Assess field for waterlogging',
    'Irrigate 25mm to rescue wilted zones',
    'Scout every 48 hrs for Blight',
    'Low biomass detected; check for crop stress or bare soil',
    'Soil is dry; consider irrigation if the crop is in a water-sensitive stage',
    'No N-feed; check leaf color',
    'Severe N deficiency; foliar liquid N',
    'Re-sow lagging zones (Early season)',
  ])('keeps %j as a job', (text) => {
    expect(isRoutineAdvice(text)).toBe(false);
  });
});

describe('classifyAdvice', () => {
  it.each([
    ['Irrigate 25mm to rescue wilted zones', 'irrigate'],
    ['Apply 5mm cooling irrigation', 'irrigate'],
    ['Initiate supplemental irrigation', 'irrigate'],
    ['Increase water 20%; pod drop risk', 'irrigate'],
    ['Emergency water to rescue harvest', 'irrigate'],
    ['Cool crop via misting/water', 'irrigate'],
    ['Stop N-apps; irrigate 30mm', 'irrigate'],
    ['Supplement daily rain shortfall', 'irrigate'],
    ['Stop all irrigation; clear drains', 'drain'],
    ['Stop water; nodules lack oxygen', 'drain'],
    ['Saturation risk; stop irrigation', 'drain'],
    ['Clear all drains; stop all water', 'drain'],
    ['Assess field for waterlogging', 'drain'],
    ['Check drainage for excess rain', 'drain'],
    ['Soil is wet; hold irrigation and check drainage', 'drain'],
    ['Execute immediate spray for yellow rust', 'spray'],
    ['Apply fungicide prophylactically', 'spray'],
    ['Mandatory fungicide for Late Blight', 'spray'],
    ['Spot spray weeds in red zones', 'spray'],
    ['Apply 15 lb/ac N to low zones', 'nutrient'],
    ['Apply sulfur to fix chlorophyll lag', 'nutrient'],
    ['Topdress 20 lb/ac N (Bloom)', 'nutrient'],
    ['Apply micronutrient foliar', 'nutrient'],
    ['Apply foliar nutrient spray', 'nutrient'],
    ['Severe N deficiency; foliar liquid N', 'nutrient'],
    ['Stop further N applications', 'nutrient'],
    ['Delay feeding; prune canopy', 'nutrient'],
    ['VRA 20 lb/ac N to red zones', 'nutrient'],
    ['Scout every 48 hrs for Blight', 'scout'],
    ['Check canopy for early rust', 'scout'],
    ['Check for nutrient leaching', 'scout'],
    ['Identify disease red-zones via UAV', 'scout'],
    ['Ground-truth for disease red-zones', 'scout'],
    ['Assess soil for salinity/salts', 'scout'],
    ['Low biomass detected; check for crop stress or bare soil', 'scout'],
    ['Re-sow lagging zones (Early season)', 'other'],
    ['Wait to plant; high damping-off risk', 'other'],
    ['Apply warming mulch/plastic', 'other'],
    ['Maximize canopy ventilation', 'other'],
  ] as const)('%j is %s', (text, expected) => {
    expect(classifyAdvice(text)).toBe(expected);
  });
});

describe('isFoliar / isHoldNutrient / isStageSpecific', () => {
  it('knows a foliar feed, including the backend typo', () => {
    expect(isFoliar('Apply micronutrient foliar')).toBe(true);
    expect(isFoliar('Apply Folair N and micronutrients')).toBe(true);
    expect(isFoliar('Apply 15 lb/ac N to low zones')).toBe(false);
  });

  it('knows a feed that is held back', () => {
    expect(isHoldNutrient('Stop further N applications')).toBe(true);
    expect(isHoldNutrient('Delay late season fertilization')).toBe(true);
    expect(isHoldNutrient('Apply 15 lb/ac N to low zones')).toBe(false);
  });

  it('flags advice that only fits one growth stage', () => {
    expect(isStageSpecific('Re-sow lagging zones (Early season)')).toBe(true);
    expect(isStageSpecific('Emergency irrigate to save pollen')).toBe(true);
    expect(isStageSpecific('Rescue irrigate for grain fill')).toBe(true);
    expect(isStageSpecific('Apply cooling water to bloom')).toBe(true);
    expect(isStageSpecific('Prune excess foliage if possible')).toBe(true);
    expect(isStageSpecific('Irrigate 25mm to rescue wilted zones')).toBe(false);
  });

  it('does not add a caveat to advice that already names the stage condition', () => {
    expect(
      isStageSpecific('Consider irrigation if the crop is in a water-sensitive stage flower'),
    ).toBe(false);
  });
});

describe('plainActionText', () => {
  it('converts pounds per acre to kilograms per hectare (x 1.12) and spells out nitrogen', () => {
    expect(plainActionText('Apply 15 lb/ac N to low zones')).toBe(
      'Apply 17 kg/ha nitrogen to low zones',
    );
    expect(plainActionText('Apply 10 lb/ac N to yellow zones')).toBe(
      'Apply 11 kg/ha nitrogen to yellow zones',
    );
    expect(plainActionText('Broadcast 50 lb/ac N foliar rescue')).toBe(
      'Broadcast 56 kg/ha nitrogen foliar rescue',
    );
  });

  it('treats a bare pound figure as per acre, with or without a space', () => {
    expect(plainActionText('Foliar N application (15 lb)')).toBe(
      'Apply foliar nitrogen application (17 kg/ha)',
    );
    expect(plainActionText('Apply foliar liquid N (10lb)')).toBe(
      'Apply foliar liquid nitrogen (11 kg/ha)',
    );
    expect(plainActionText('Inoculate roots; add 10 lb N')).toBe(
      'Inoculate roots; add 11 kg/ha nitrogen',
    );
  });

  it('puts a space in millimetres and converts inches', () => {
    expect(plainActionText('Irrigate 25mm to rescue wilted zones')).toBe(
      'Irrigate 25 mm to rescue wilted zones',
    );
    expect(plainActionText('Stop N-apps; irrigate 30mm')).toBe(
      'Stop nitrogen applications; irrigate 30 mm',
    );
    expect(plainActionText('Check soil at 12 inch depth')).toBe('Check soil at 30 cm depth');
  });

  it('expands VRA to "only on the weak zones"', () => {
    expect(plainActionText('VRA 20 lb/ac N to red zones')).toBe(
      'Apply 22 kg/ha nitrogen only on the weak zones',
    );
    expect(plainActionText('VRA N to low chlorophyll spots')).toBe(
      'Apply nitrogen only on the weak zones',
    );
    expect(plainActionText('Targeted VRA fertilization')).toBe(
      'Apply fertiliser only on the weak zones',
    );
    expect(plainActionText('VRA fertilization for lagging zones')).toBe(
      'Apply fertiliser only on the weak zones',
    );
    expect(plainActionText('Targeted VRA seeding check')).toBe(
      'Check seeding only on the weak zones',
    );
  });

  it('spells out MAD, BER, SCN, AWC and ETc', () => {
    expect(plainActionText('Irrigate when MAD hits 50%')).toBe(
      'Irrigate when much usable soil water is used',
    );
    expect(plainActionText('Check for BER on fruit')).toBe('Check for fruit-end problem on fruit');
    expect(plainActionText('Scout for SCN in the roots')).toBe(
      'Scout for root problem in the roots',
    );
    expect(plainActionText('Assess AWC at the root zone')).toBe(
      'Assess soil water holding capacity at the root zone',
    );
    expect(plainActionText('Assess ETc balance')).toBe('Assess crop water use balance');
  });

  it('keeps only the clauses that say what to do', () => {
    expect(plainActionText('Saturation risk; stop irrigation')).toBe('Stop irrigation');
    expect(plainActionText('Low biomass detected; check for crop stress or bare soil')).toBe(
      'Check for crop stress or bare soil',
    );
    expect(plainActionText('Severe N deficiency; foliar liquid N')).toBe(
      'Apply foliar liquid nitrogen',
    );
    expect(plainActionText('SWDI exceeds C3 cereal trigger; irrigate according to crop plan')).toBe(
      'Irrigate according to crop plan',
    );
  });

  it('replaces NDMI and EVI like the other indices, and drops clauses that only open with them', () => {
    expect(plainActionText('Check NDMI for the zone')).toBe(
      'Check the satellite reading for the zone',
    );
    expect(plainActionText('Check EVI for the zone')).toBe(
      'Check the satellite reading for the zone',
    );
    expect(plainActionText('NDMI is falling; irrigate 25mm to rescue wilted zones')).toBe(
      'Irrigate 25 mm to rescue wilted zones',
    );
    expect(plainActionText('EVI is low; check for crop stress')).toBe('Check for crop stress');
  });

  it('never prints an index name or the other platform', () => {
    const out = plainActionText('Check SAR and NDVI for the zone');
    expect(out).not.toMatch(/SAR|NDVI/);
    expect(plainActionText('Check NDMI and EVI for the zone')).not.toMatch(/NDMI|EVI/);
    expect(out.toLowerCase()).not.toContain('farmonaut');
  });

  it('starts with a capital and has no full stop at the end', () => {
    expect(plainActionText('apply sulfur to fix chlorophyll lag.')).toBe(
      'Apply sulfur to fix chlorophyll lag',
    );
  });
});

describe('plain wording for vague or technical advice', () => {
  it('says what "scout for establishment issues" means', () => {
    expect(plainActionText('Low SAR biomass signal; scout for establishment issues')).toBe(
      'Walk the field and check how well the crop has come up',
    );
    expect(plainActionText('Very low radar vegetation signal; verify crop stand')).toBe(
      'Walk the field and check how well the crop has come up',
    );
  });

  it('says "Increase watering cycles" and "Increase drip frequency" in plain words', () => {
    expect(plainActionText('Increase watering cycles')).toBe('Water more often than now');
    expect(plainActionText('Increase drip frequency')).toBe('Run the drip system more often');
  });

  it('keeps a quantity when the advice has one', () => {
    expect(plainActionText('Increase irrigation volume by 20%')).toBe(
      'Increase irrigation volume by 20%',
    );
    expect(plainActionText('Irrigate 25mm to rescue wilted zones')).toBe(
      'Irrigate 25 mm to rescue wilted zones',
    );
  });

  it('calls a micronutrient foliar feed a spray', () => {
    expect(plainActionText('Apply micronutrient foliar')).toBe('Apply micronutrient foliar spray');
    expect(plainActionText('Apply micronutrients foliar')).toBe('Apply micronutrient foliar spray');
  });
});

describe('shareWords', () => {
  it('turns a share into plain words, for any subject', () => {
    expect(shareWords(0.69)).toBe('about 2 in 3 of the field');
    expect(shareWords(0.69, 'your field')).toBe('about 2 in 3 of your field');
    expect(shareWords(0.5)).toBe('about half of the field');
    expect(shareWords(0.98, 'your field')).toBe('nearly all of your field');
    expect(shareWords(0.03)).toBe('a small part of the field (about 3%)');
  });
});

describe('classifyAdvice: walk-and-look texts', () => {
  it('treats a text that lists possible causes as a check, not a feed', () => {
    expect(
      classifyAdvice(
        'Canopy is thin here. If the crop is very young, newly transplanted or ripening, this is normal. Otherwise walk this area and look for the cause: water, nutrients, pests or disease. Satellite cannot tell which.',
      ),
    ).toBe('scout');
  });
  it('treats a KVK referral as a check, not a spray', () => {
    expect(
      classifyAdvice(
        'Humidity is high, which can favour fungal and bacterial disease. Check leaves. If you see spots, show a sample to your KVK. Follow the product label and local advice.',
      ),
    ).toBe('scout');
  });
});

describe('isRoutineAdvice: stage notes', () => {
  it('treats the server stage notes as information, not jobs', () => {
    expect(isRoutineAdvice('No sowing action: crop is at the vegetative stage')).toBe(true);
    expect(isRoutineAdvice('No nitrogen action at the maturity stage')).toBe(true);
  });
});
