/**
 * Modulation/demodulation + BER helpers.
 * Signals are simulated at baseband (laser never samples optical carrier).
 */

export function qfunc(x: number): number {
  // 0.5 * erfc(x / sqrt(2))
  return 0.5 * erfc(x / Math.SQRT2);
}

export function erfc(x: number): number {
  // Abramowitz & Stegun approximation 7.1.26
  const z = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * z);
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const y = 1 - (((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t) * Math.exp(-z * z);
  return x >= 0 ? 1 - y : 1 + y;
}

export function berBpskCoherent(snrLinear: number): number {
  return qfunc(Math.sqrt(2 * Math.max(0, snrLinear)));
}

export function berBfskNoncoherent(snrLinear: number): number {
  // Noncoherent orthogonal BFSK: 0.5 * exp(-Eb/N0 / 2)
  return 0.5 * Math.exp(-Math.max(0, snrLinear) / 2);
}

export function berOok(snrLinear: number): number {
  // OOK (intensity, matched/averaged) with optimal threshold in AWGN.
  // With electrical SNR = (R*Pr)^2 / N0 (current^2 over noise), BER = Q(sqrt(SNR)/2).
  // (Equivalent to Q(sqrt(Eb/N0)) when Eb/N0 = SNR/4 for OOK.)
  return qfunc(Math.sqrt(Math.max(0, snrLinear)) / 2);
}

/* ---------- simple bit helpers ---------- */

export function bytesToBits(bytes: Uint8Array): number[] {
  const bits: number[] = [];
  for (let i = 0; i < bytes.length; i++) {
    for (let b = 7; b >= 0; b--) bits.push((bytes[i] >> b) & 1);
  }
  return bits;
}

export function bitsToBytes(bits: number[]): Uint8Array {
  const len = Math.ceil(bits.length / 8);
  const out = new Uint8Array(len);
  for (let i = 0; i < bits.length; i++) {
    if (bits[i]) out[Math.floor(i / 8)] |= 1 << (7 - (i % 8));
  }
  return out;
}

/* ---------- BPSK (baseband complex-equivalent as real +/-1) ---------- */

export function bpskMod(bits: number[], samplesPerBit: number): Float32Array {
  const out = new Float32Array(bits.length * samplesPerBit);
  for (let i = 0; i < bits.length; i++) {
    const sym = bits[i] ? 1 : -1;
    for (let j = 0; j < samplesPerBit; j++) out[i * samplesPerBit + j] = sym;
  }
  return out;
}

export function bpskDemod(samples: Float32Array, samplesPerBit: number): number[] {
  const nBits = Math.floor(samples.length / samplesPerBit);
  const bits: number[] = [];
  for (let i = 0; i < nBits; i++) {
    let acc = 0;
    const base = i * samplesPerBit;
    for (let j = 0; j < samplesPerBit; j++) acc += samples[base + j];
    bits.push(acc >= 0 ? 1 : 0);
  }
  return bits;
}

/* ---------- BFSK (noncoherent energy detector) ---------- */

export function bfskMod(bits: number[], samplesPerBit: number, f0: number, f1: number, sampleRate: number): Float32Array {
  const out = new Float32Array(bits.length * samplesPerBit);
  for (let i = 0; i < bits.length; i++) {
    const f = bits[i] ? f1 : f0;
    const base = i * samplesPerBit;
    for (let j = 0; j < samplesPerBit; j++) {
      const t = (base + j) / sampleRate;
      out[base + j] = Math.cos(2 * Math.PI * f * t);
    }
  }
  return out;
}

export function bfskDemod(samples: Float32Array, samplesPerBit: number, f0: number, f1: number, sampleRate: number): number[] {
  const nBits = Math.floor(samples.length / samplesPerBit);
  const bits: number[] = [];
  for (let i = 0; i < nBits; i++) {
    let e0 = 0;
    let e1 = 0;
    const base = i * samplesPerBit;
    for (let j = 0; j < samplesPerBit; j++) {
      const t = (base + j) / sampleRate;
      const s = samples[base + j];
      // energy via correlation with cosine and sine (noncoherent envelope)
      e0 += s * Math.cos(2 * Math.PI * f0 * t);
      e1 += s * Math.cos(2 * Math.PI * f1 * t);
    }
    // use magnitude of cosine correlation (sufficient with aligned sampling);
    // add sine branch for robustness
    let e0s = 0;
    let e1s = 0;
    for (let j = 0; j < samplesPerBit; j++) {
      const t = (base + j) / sampleRate;
      const s = samples[base + j];
      e0s += s * Math.sin(2 * Math.PI * f0 * t);
      e1s += s * Math.sin(2 * Math.PI * f1 * t);
    }
    const p0 = e0 * e0 + e0s * e0s;
    const p1 = e1 * e1 + e1s * e1s;
    bits.push(p1 >= p0 ? 1 : 0);
  }
  return bits;
}

/* ---------- OOK (intensity baseband) ---------- */

export function ookMod(bits: number[], samplesPerBit: number): Float32Array {
  const out = new Float32Array(bits.length * samplesPerBit);
  for (let i = 0; i < bits.length; i++) {
    const v = bits[i] ? 1 : 0;
    for (let j = 0; j < samplesPerBit; j++) out[i * samplesPerBit + j] = v;
  }
  return out;
}

export function ookDemod(samples: Float32Array, samplesPerBit: number, threshold: number): number[] {
  const nBits = Math.floor(samples.length / samplesPerBit);
  const bits: number[] = [];
  for (let i = 0; i < nBits; i++) {
    let acc = 0;
    const base = i * samplesPerBit;
    for (let j = 0; j < samplesPerBit; j++) acc += samples[base + j];
    const avg = acc / samplesPerBit;
    bits.push(avg >= threshold ? 1 : 0);
  }
  return bits;
}

export function addAwgn(signal: Float32Array, noiseStd: number, seed = 1): Float32Array {
  // deterministic LCG for repeatability
  let s = seed >>> 0;
  const rand = () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
  const randn = () => {
    // Box-Muller
    let u1 = rand();
    let u2 = rand();
    if (u1 < 1e-12) u1 = 1e-12;
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };
  const out = new Float32Array(signal.length);
  for (let i = 0; i < signal.length; i++) out[i] = signal[i] + noiseStd * randn();
  return out;
}

export function bitErrorRate(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n === 0) return 0;
  let err = 0;
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) err++;
  return err / n;
}
