/**
 * Acoustic underwater channel calculations.
 * f in kHz, d in m unless noted.
 */

export function thorpAlphaDbPerKm(fkHz: number): number {
  const f2 = fkHz * fkHz;
  return (0.11 * f2) / (1 + f2) + (44 * f2) / (4100 + f2) + 2.75e-4 * f2 + 0.003;
}

export function transmissionLossDb(dM: number, fkHz: number): number {
  return 15 * Math.log10(dM) + (thorpAlphaDbPerKm(fkHz) * dM) / 1000;
}

/** Source level: SL = 170.8 + 10log10(P_acoustic) + DI */
export function sourceLevelDb(pAcousticW: number, diTxDb: number): number {
  return 170.8 + 10 * Math.log10(pAcousticW) + diTxDb;
}

/** Ambient noise PSD in dB re 1 µPa^2/Hz, summed in linear units. */
export function ambientNoiseDb(fkHz: number, shipping: number, windMs: number): number {
  const logf = Math.log10(fkHz);
  const turbulence = 17 - 30 * logf;
  const shippingNoise = 40 + 20 * (shipping - 0.5) + 26 * logf - 60 * Math.log10(fkHz + 0.03);
  const waves = 50 + 7.5 * Math.sqrt(windMs) + 20 * logf - 40 * Math.log10(fkHz + 0.4);
  const thermal = -15 + 20 * logf;
  const sumLinear =
    Math.pow(10, turbulence / 10) +
    Math.pow(10, shippingNoise / 10) +
    Math.pow(10, waves / 10) +
    Math.pow(10, thermal / 10);
  return 10 * Math.log10(sumLinear);
}

export function noiseLevelDb(fkHz: number, shipping: number, windMs: number, bandwidthHz: number): number {
  return ambientNoiseDb(fkHz, shipping, windMs) + 10 * Math.log10(bandwidthHz);
}

export function acousticSnrDb(params: {
  pAcousticW: number;
  diTxDb: number;
  dM: number;
  fkHz: number;
  shipping: number;
  windMs: number;
  bandwidthHz: number;
  diRxDb: number;
}): number {
  const sl = sourceLevelDb(params.pAcousticW, params.diTxDb);
  const tl = transmissionLossDb(params.dM, params.fkHz);
  const nl = noiseLevelDb(params.fkHz, params.shipping, params.windMs, params.bandwidthHz);
  return sl - tl - nl + params.diRxDb;
}

/** Medwin sound speed (m/s). T in °C, S in ppt, D in m. */
export function medwinSoundSpeedMps(tempC: number, salinityPpt: number, depthM: number): number {
  return (
    1449.2 +
    4.6 * tempC -
    0.055 * tempC * tempC +
    0.00029 * tempC * tempC * tempC +
    (1.34 - 0.01 * tempC) * (salinityPpt - 35) +
    0.016 * depthM
  );
}

export function acousticDelayMs(distanceM: number, soundSpeedMps: number): number {
  return (distanceM / soundSpeedMps) * 1000;
}
