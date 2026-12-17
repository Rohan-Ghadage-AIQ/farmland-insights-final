import type { SatellitePass } from '@/api';

/** A satellite pass as the API now sends it; `usable` follows the same rule as the schema's legacy fallback. */
export function makePass(
  pass: Pick<SatellitePass, 'date' | 'optical' | 'radar'> & Partial<SatellitePass>,
): SatellitePass {
  const cloud = pass.cloud_cover ?? null;
  return {
    cloud_cover: cloud,
    clear_fraction: null,
    cloud_basis: null,
    optical_usable: null,
    sensors: [],
    usable: pass.optical ? cloud !== null && cloud <= 30 : pass.radar,
    ...pass,
  };
}
