/**
 * RF underwater calculations (conductive medium).
 * sigma in S/m, f in Hz, d in m.
 */

const MU0 = 4 * Math.PI * 1e-7;
const EPS0 = 8.8541878128e-12;
const K_B = 1.380649e-23;

export function rfAlphaNpPerM(fHz: number, sigmaSPerM: number, epsR: number): number {
  const omega = 2 * Math.PI * fHz;
  const eps = epsR * EPS0;
  const ratio = sigmaSPerM / (omega * eps);
  return omega * Math.sqrt((MU0 * eps) / 2) * Math.sqrt(Math.sqrt(1 + ratio * ratio) - 1);
}

export function rfAlphaDbPerM(fHz: number, sigmaSPerM: number, epsR: number): number {
  // 1 Np = 20*log10(e) dB
  return rfAlphaNpPerM(fHz, sigmaSPerM, epsR) * 20 * Math.log10(Math.E);
}

export function rfReceivedPowerW(ptW: number, gainLinear: number, alphaNpPerM: number, distanceM: number): number {
  const referenceDistanceM = 1
  // Geometric far-field spreading relative to the 1 m reference distance.
  const spreadingGain = Math.pow(referenceDistanceM / Math.max(distanceM, referenceDistanceM), 2)
  return ptW * gainLinear * spreadingGain * Math.exp(-2 * alphaNpPerM * distanceM)
}

export function rfSnrLinear(prW: number, bandwidthHz: number, noiseFigureLinear: number, tempK: number): number {
  const noiseW = K_B * tempK * bandwidthHz * noiseFigureLinear;
  return prW / noiseW;
}

export function rfSnrDb(prW: number, bandwidthHz: number, noiseFigureLinear: number, tempK: number): number {
  return 10 * Math.log10(rfSnrLinear(prW, bandwidthHz, noiseFigureLinear, tempK));
}

export function rfDelayMs(distanceM: number, sigmaSPerM: number, epsR: number, fHz: number): number {
  // phase constant beta for speed estimate
  const omega = 2 * Math.PI * fHz;
  const eps = epsR * EPS0;
  const ratio = sigmaSPerM / (omega * eps);
  const beta = omega * Math.sqrt((MU0 * eps) / 2) * Math.sqrt(Math.sqrt(1 + ratio * ratio) + 1);
  const v = omega / beta;
  return (distanceM / v) * 1000;
}
