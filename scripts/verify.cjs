// Self-contained verification for Step 3 (runs on Node 12+ without deps).
// Mirrors the formulas in src/sim/*.ts

const K_B = 1.380649e-23;
const Q = 1.602176634e-19;
const MU0 = 4 * Math.PI * 1e-7;
const EPS0 = 8.8541878128e-12;

// ---------- acoustic ----------
function thorpAlphaDbPerKm(fkHz) {
  const f2 = fkHz * fkHz;
  return (0.11 * f2) / (1 + f2) + (44 * f2) / (4100 + f2) + 2.75e-4 * f2 + 0.003;
}
function transmissionLossDb(dM, fkHz) {
  return 15 * Math.log10(dM) + (thorpAlphaDbPerKm(fkHz) * dM) / 1000;
}
function ambientNoiseDb(fkHz, shipping, windMs) {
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
function mackenzieSoundSpeedMps(tempC, salinityPpt, depthM) {
  return (
    1448.96 +
    4.591 * tempC -
    5.304e-2 * tempC * tempC +
    2.374e-4 * tempC * tempC * tempC +
    1.34 * (salinityPpt - 35) +
    1.63e-2 * depthM +
    1.675e-7 * depthM * depthM -
    1.025e-2 * tempC * (salinityPpt - 35) -
    7.139e-13 * tempC * depthM * depthM * depthM
  );
}

// ---------- rf ----------
function rfAlphaNpPerM(fHz, sigmaSPerM, epsR) {
  const omega = 2 * Math.PI * fHz;
  const eps = epsR * EPS0;
  const ratio = sigmaSPerM / (omega * eps);
  return omega * Math.sqrt((MU0 * eps) / 2) * Math.sqrt(Math.sqrt(1 + ratio * ratio) - 1);
}
function rfAlphaDbPerM(fHz, sigmaSPerM, epsR) {
  return rfAlphaNpPerM(fHz, sigmaSPerM, epsR) * 20 * Math.log10(Math.E);
}
function rfReceivedPowerW(ptW, gainLinear, alphaNpPerM, distanceM) {
  const spreadingGain = Math.pow(1 / Math.max(distanceM, 1), 2);
  return ptW * gainLinear * spreadingGain * Math.exp(-2 * alphaNpPerM * distanceM);
}

// ---------- optical ----------
function geometricGain(apertureAreaM2, distanceM, fullBeamAngleDeg, cosPsi) {
  const halfAngleRad = ((fullBeamAngleDeg / 2) * Math.PI) / 180;
  const denom = Math.PI * Math.pow(distanceM * Math.tan(halfAngleRad), 2);
  if (denom <= 0) return 1;
  return Math.min(1, (apertureAreaM2 * cosPsi) / denom);
}
function opticalReceivedPowerW(p) {
  const g = geometricGain(p.apertureAreaM2, p.distanceM, p.fullBeamAngleDeg, p.cosPsi);
  return p.ptW * p.etaT * p.etaR * g * Math.exp(-p.cPerM * p.distanceM);
}
function opticalSnrDb(p) {
  const r = p.responsivityAPerW;
  const iSignal = r * p.prW;
  const shot = 2 * Q * (r * p.prW + r * p.backgroundPowerW + p.darkCurrentA) * p.bandwidthHz;
  const thermal = (4 * K_B * p.tempK * p.bandwidthHz) / p.loadResistanceOhm;
  const noise = shot + thermal;
  return 10 * Math.log10((iSignal * iSignal) / noise);
}

// ---------- comm ----------
function erfc(x) {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * z);
  const a1 = 0.254829592, a2 = -0.284496736, a3 = 1.421413741, a4 = -1.453152027, a5 = 1.061405429;
  const y = 1 - (((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t) * Math.exp(-z * z);
  return x >= 0 ? 1 - y : 1 + y;
}
function qfunc(x) { return 0.5 * erfc(x / Math.SQRT2); }
function berBpskCoherent(snrLinear) { return qfunc(Math.sqrt(2 * Math.max(0, snrLinear))); }
function berBfskNoncoherent(snrLinear) { return 0.5 * Math.exp(-Math.max(0, snrLinear) / 2); }
function berOok(snrLinear) { return qfunc(Math.sqrt(Math.max(0, snrLinear)) / 2); }

function bpskMod(bits, spb) {
  const out = new Float32Array(bits.length * spb);
  for (let i = 0; i < bits.length; i++) { const sym = bits[i] ? 1 : -1; for (let j = 0; j < spb; j++) out[i * spb + j] = sym; }
  return out;
}
function bpskDemod(samples, spb) {
  const n = Math.floor(samples.length / spb); const bits = [];
  for (let i = 0; i < n; i++) { let acc = 0; for (let j = 0; j < spb; j++) acc += samples[i * spb + j]; bits.push(acc >= 0 ? 1 : 0); }
  return bits;
}
function bfskMod(bits, spb, f0, f1, fs) {
  const out = new Float32Array(bits.length * spb);
  for (let i = 0; i < bits.length; i++) { const f = bits[i] ? f1 : f0; for (let j = 0; j < spb; j++) { const t = (i * spb + j) / fs; out[i * spb + j] = Math.cos(2 * Math.PI * f * t); } }
  return out;
}
function bfskDemod(samples, spb, f0, f1, fs) {
  const n = Math.floor(samples.length / spb); const bits = [];
  for (let i = 0; i < n; i++) {
    let e0c = 0, e1c = 0, e0s = 0, e1s = 0;
    for (let j = 0; j < spb; j++) { const t = (i * spb + j) / fs; const s = samples[i * spb + j]; e0c += s * Math.cos(2 * Math.PI * f0 * t); e1c += s * Math.cos(2 * Math.PI * f1 * t); e0s += s * Math.sin(2 * Math.PI * f0 * t); e1s += s * Math.sin(2 * Math.PI * f1 * t); }
    const p0 = e0c * e0c + e0s * e0s; const p1 = e1c * e1c + e1s * e1s;
    bits.push(p1 >= p0 ? 1 : 0);
  }
  return bits;
}
function ookMod(bits, spb) {
  const out = new Float32Array(bits.length * spb);
  for (let i = 0; i < bits.length; i++) { const v = bits[i] ? 1 : 0; for (let j = 0; j < spb; j++) out[i * spb + j] = v; }
  return out;
}
function ookDemod(samples, spb, threshold) {
  const n = Math.floor(samples.length / spb); const bits = [];
  for (let i = 0; i < n; i++) { let acc = 0; for (let j = 0; j < spb; j++) acc += samples[i * spb + j]; bits.push((acc / spb) >= threshold ? 1 : 0); }
  return bits;
}
function addAwgn(signal, noiseStd, seed) {
  let s = (seed >>> 0) || 1;
  const rand = () => { s = (Math.imul(1664525, s) + 1013904223) >>> 0; return s / 0x100000000; };
  const randn = () => { let u1 = rand(); const u2 = rand(); if (u1 < 1e-12) u1 = 1e-12; return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2); };
  const out = new Float32Array(signal.length);
  for (let i = 0; i < signal.length; i++) out[i] = signal[i] + noiseStd * randn();
  return out;
}
function bitErrorRate(a, b) { const n = Math.min(a.length, b.length); if (n === 0) return 0; let err = 0; for (let i = 0; i < n; i++) if (a[i] !== b[i]) err++; return err / n; }
function equalizeKnownMultipath(signal, delays, gains) {
  const out = new Float32Array(signal.length);
  for (let n = 0; n < signal.length; n++) {
    let sample = signal[n];
    for (let path = 1; path < delays.length; path++) {
      const sourceIndex = n - delays[path];
      if (sourceIndex >= 0) sample -= gains[path] * out[sourceIndex];
    }
    out[n] = sample;
  }
  return out;
}
function peakNormalize(samples) {
  let peak = 1e-9;
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  return samples.map((sample) => peak > 1e-9 ? sample / peak : sample);
}
function pcm8Levels(samples) {
  return new Set(samples.map((sample) => Math.round(((Math.max(-1, Math.min(1, sample)) + 1) / 2) * 255))).size;
}

// ---------- tests ----------
function check(name, actual, expected, tolPct) {
  tolPct = tolPct === undefined ? 0.5 : tolPct;
  const errPct = Math.abs((actual - expected) / expected) * 100;
  const ok = errPct <= tolPct;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name);
  console.log('      expected: ' + expected + '  actual: ' + actual + '  error: ' + errPct.toFixed(6) + '% (tol ' + tolPct + '%)');
  return ok;
}

let allOk = true;
allOk = check('Thorp at 10 kHz (dB/km)', thorpAlphaDbPerKm(10), 1.187) && allOk;
allOk = check('TL at 10 kHz, 1 km (dB)', transmissionLossDb(1000, 10), 46.19) && allOk;
allOk = check('Ambient noise at 10 kHz, s 0.5, w 5 (dB)', ambientNoiseDb(10, 0.5, 5), 46.09) && allOk;
allOk = check('Mackenzie 15C, 35ppt, 10m (m/s)', mackenzieSoundSpeedMps(15, 35, 10), 1506.85524) && allOk;
allOk = check('RF seawater loss 1 MHz (dB/m)', rfAlphaDbPerM(1e6, 4, 80), 34.50) && allOk;
allOk = check('RF seawater loss 20 kHz (dB/m)', rfAlphaDbPerM(20e3, 4, 80), 4.881) && allOk;
allOk = check('RF spreading at 10 m relative to 1 m', rfReceivedPowerW(5, 1e-3, 0, 10), 5e-5) && allOk;
{
  const pr = opticalReceivedPowerW({
    ptW: 6, etaT: 0.9, etaR: 0.9,
    apertureAreaM2: Math.PI * Math.pow(0.025, 2),
    distanceM: 10, fullBeamAngleDeg: 10, cosPsi: 1,
    cPerM: 0.151,
  });
  const snr = opticalSnrDb({ prW: pr, responsivityAPerW: 0.4, backgroundPowerW: 1e-6, darkCurrentA: 1e-9, bandwidthHz: 10e6, loadResistanceOhm: 50, tempK: 293 });
  console.log('      (intermediate Pr = ' + pr + ' W, Pr_dBm = ' + (10*Math.log10(pr*1000)) + ' dBm)');
  allOk = check('Laser SNR clear 10m B=10MHz (dB)', snr, 74.50) && allOk;
}

console.log('\n--- Demod no-noise exact recovery ---');
{
  const bits = Array.from({ length: 256 }, (_, i) => (i * 7 + 3) % 2);
  const bpsk = bpskDemod(bpskMod(bits, 16), 16);
  const bpskOk = bitErrorRate(bits, bpsk) === 0;
  console.log((bpskOk ? 'PASS' : 'FAIL') + '  BPSK coherent demod recovers bits exactly (no noise)'); allOk = bpskOk && allOk;

  const fs = 48000; const spb = 48; const f0 = 11000; const f1 = 13000;
  const bfskSig = bfskMod(bits, spb, f0, f1, fs);
  const bfsk = bfskDemod(bfskSig, spb, f0, f1, fs);
  const bfskOk = bitErrorRate(bits, bfsk) === 0;
  console.log((bfskOk ? 'PASS' : 'FAIL') + '  BFSK noncoherent energy demod recovers bits exactly (no noise)'); allOk = bfskOk && allOk;

  const cleanWave = bfskMod(bits, spb, f0, f1, fs);
  const echoDelays = [0, 101, 230], echoGains = [1, 0.35, 0.18];
  const echoedWave = new Float32Array(cleanWave.length);
  for (let path = 0; path < echoDelays.length; path++) {
    for (let n = echoDelays[path]; n < cleanWave.length; n++) {
      echoedWave[n] += echoGains[path] * cleanWave[n - echoDelays[path]];
    }
  }
  const equalizedWave = equalizeKnownMultipath(echoedWave, echoDelays, echoGains);
  const equalizedBits = bfskDemod(equalizedWave, spb, f0, f1, fs);
  const equalizerOk = bitErrorRate(bits, equalizedBits) === 0;
  console.log((equalizerOk ? 'PASS' : 'FAIL') + '  acoustic known-path equalizer restores bits after delayed echoes');
  allOk = equalizerOk && allOk;

  const quietPcm = Array.from({ length: 64 }, (_, i) => 0.05 * Math.sin(2 * Math.PI * i / 64));
  const pcmNormalizationOk = pcm8Levels(peakNormalize(quietPcm)) > pcm8Levels(quietPcm);
  console.log((pcmNormalizationOk ? 'PASS' : 'FAIL') + '  filtered low-level audio uses more PCM quantization levels');
  allOk = pcmNormalizationOk && allOk;

  const ook = ookDemod(ookMod(bits, 16), 16, 0.5);
  const ookOk = bitErrorRate(bits, ook) === 0;
  console.log((ookOk ? 'PASS' : 'FAIL') + '  OOK threshold demod recovers bits exactly (no noise)'); allOk = ookOk && allOk;
}

console.log('\n--- BER vs theory sanity (AWGN) ---');
{
  const N = 20000;
  const bits = Array.from({ length: N }, (_, i) => ((i * 13 + 5) & 1));

  const ebn0 = 3.981;
  const bpskClean = bpskMod(bits, 8);
  const sigmaBpsk = Math.sqrt(1 / (2 * ebn0));
  const bpskNoisy = addAwgn(bpskClean, sigmaBpsk, 42);
  const bpskBer = bitErrorRate(bits, bpskDemod(bpskNoisy, 8));
  const bpskTheory = berBpskCoherent(ebn0);
  const bpskClose = Math.abs(bpskBer - bpskTheory) < 0.003;
  console.log((bpskClose ? 'PASS' : 'FAIL') + '  BPSK BER follows theory (sim=' + bpskBer.toFixed(5) + ', theory=' + bpskTheory.toFixed(5) + ')'); allOk = bpskClose && allOk;

  const fs = 48000; const spb = 48; const f0 = 11000; const f1 = 13000;
  const bfskClean = bfskMod(bits, spb, f0, f1, fs);
  const ebn0f = 8;
  const sigmaBfsk = Math.sqrt((1 * spb) / (4 * ebn0f));
  const bfskNoisy = addAwgn(bfskClean, sigmaBfsk, 99);
  const bfskBer = bitErrorRate(bits, bfskDemod(bfskNoisy, spb, f0, f1, fs));
  const bfskTheory = berBfskNoncoherent(ebn0f);
  const bfskClose = Math.abs(bfskBer - bfskTheory) < 0.01;
  console.log((bfskClose ? 'PASS' : 'FAIL') + '  BFSK noncoherent BER follows theory (sim=' + bfskBer.toFixed(5) + ', theory=' + bfskTheory.toFixed(5) + ')'); allOk = bfskClose && allOk;

  const snrOok = 10;
  const ookClean = ookMod(bits, 16);
  const sigmaOok = Math.sqrt(16 / snrOok);
  const ookNoisy = addAwgn(ookClean, sigmaOok, 77);
  const ookBer = bitErrorRate(bits, ookDemod(ookNoisy, 16, 0.5));
  const ookTheory = berOok(snrOok);
  const ookClose = Math.abs(ookBer - ookTheory) < 0.01;
  console.log((ookClose ? 'PASS' : 'FAIL') + '  OOK BER follows theory (sim=' + ookBer.toFixed(5) + ', theory=' + ookTheory.toFixed(5) + ')'); allOk = ookClose && allOk;
}

console.log('\n' + (allOk ? 'ALL CHECKS PASSED' : 'SOME CHECKS FAILED'));
process.exit(allOk ? 0 : 1);
