/**
 * Underwater optical (blue-green laser) link calculations.
 * c (attenuation) in 1/m, d in m, power in W.
 */

const Q = 1.602176634e-19; // C
const K_B = 1.380649e-23; // J/K

export const BEAM_ATTENUATION_PER_M: Record<'pure' | 'clear' | 'coastal' | 'turbid', number> = {
  pure: 0.056,
  clear: 0.151,
  coastal: 0.398,
  turbid: 2.19,
};

export function geometricGain(apertureAreaM2: number, distanceM: number, fullBeamAngleDeg: number, cosPsi: number): number {
  // theta is the half-angle; spec default gives full beam 10° => half-angle 5°
  const halfAngleRad = ((fullBeamAngleDeg / 2) * Math.PI) / 180;
  const denom = Math.PI * Math.pow(distanceM * Math.tan(halfAngleRad), 2);
  if (denom <= 0) return 1;
  return Math.min(1, (apertureAreaM2 * cosPsi) / denom);
}

export function opticalReceivedPowerW(params: {
  ptW: number;
  etaT: number;
  etaR: number;
  apertureAreaM2: number;
  distanceM: number;
  fullBeamAngleDeg: number;
  cosPsi: number;
  cPerM: number;
}): number {
  const g = geometricGain(params.apertureAreaM2, params.distanceM, params.fullBeamAngleDeg, params.cosPsi);
  return params.ptW * params.etaT * params.etaR * g * Math.exp(-params.cPerM * params.distanceM);
}

export function opticalSnrLinear(params: {
  prW: number;
  responsivityAPerW: number;
  backgroundPowerW: number;
  darkCurrentA: number;
  bandwidthHz: number;
  loadResistanceOhm: number;
  tempK: number;
}): number {
  const r = params.responsivityAPerW;
  const iSignal = r * params.prW;
  const shot = 2 * Q * (r * params.prW + r * params.backgroundPowerW + params.darkCurrentA) * params.bandwidthHz;
  const thermal = (4 * K_B * params.tempK * params.bandwidthHz) / params.loadResistanceOhm;
  const noise = shot + thermal;
  return (iSignal * iSignal) / noise;
}

export function opticalSnrDb(params: {
  prW: number;
  responsivityAPerW: number;
  backgroundPowerW: number;
  darkCurrentA: number;
  bandwidthHz: number;
  loadResistanceOhm: number;
  tempK: number;
}): number {
  return 10 * Math.log10(opticalSnrLinear(params));
}

export function opticalDelayMs(distanceM: number): number {
  const cWater = 2.25e8; // m/s approx in water
  return (distanceM / cWater) * 1000;
}
