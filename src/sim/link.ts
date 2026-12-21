import { transmissionLossDb, sourceLevelDb, noiseLevelDb, acousticSnrDb, medwinSoundSpeedMps, acousticDelayMs } from './acoustic'
import { rfAlphaNpPerM, rfReceivedPowerW, rfDelayMs } from './rf'
import { opticalReceivedPowerW, opticalSnrDb, opticalDelayMs, BEAM_ATTENUATION_PER_M } from './optical'
import { berBfskNoncoherent, berBpskCoherent, berOok } from './comm'
export type Channel = 'Acoustic' | 'RF' | 'Laser'

export type Readout = { receivedDbm: number; snrDb: number; delayMs: number; ber: number; berTheory: number }

export type BlockSeries = {
  input: Float32Array
  output: Float32Array
  sampleRate: number
  labelX: string
  labelY: string
  domain: 'time' | 'spectrum'
}

export type LinkResult = {
  readout: Readout
  // per popup kind + block id
  tx: Record<string, BlockSeries>
  water: Record<string, BlockSeries>
  rx: Record<string, BlockSeries>
  // audio
  originalAudio: Float32Array
  receivedAudio: Float32Array
  recoveredAudio: Float32Array
  audioSampleRate: number
  originalSampleRate: number
  airtimeSeconds: number
  airtimeNote: string
  // meta for equation substitution
  meta: Record<string, string | number>
}

const K_B = 1.380649e-23

function clamp(n: number, a: number, b: number) { return Math.max(a, Math.min(b, n)) }

function makePrng(seed: number) {
  let s = seed >>> 0 || 1
  return () => { s = (Math.imul(1664525, s) + 1013904223) >>> 0; return s / 0x100000000 }
}
function randn(rng: () => number) {
  let u1 = rng(); const u2 = rng(); if (u1 < 1e-12) u1 = 1e-12
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2)
}

function makeBits(n: number, seed: number): number[] {
  const rng = makePrng(seed)
  const out: number[] = []
  for (let i = 0; i < n; i++) out.push(rng() > 0.5 ? 1 : 0)
  return out
}

function normalize(x: Float32Array): Float32Array {
  let max = 1e-9
  for (let i = 0; i < x.length; i++) max = Math.max(max, Math.abs(x[i]))
  const out = new Float32Array(x.length)
  for (let i = 0; i < x.length; i++) out[i] = x[i] / max
  return out
}

function resampleTo(src: Float32Array, srcRate: number, dstRate: number, dstLength: number): Float32Array {
  const out = new Float32Array(dstLength)
  if (src.length === 0 || srcRate <= 0 || dstRate <= 0) return out
  const ratio = srcRate / dstRate
  for (let i = 0; i < dstLength; i++) {
    const pos = i * ratio
    const i0 = Math.floor(pos)
    const i1 = Math.min(src.length - 1, i0 + 1)
    const frac = pos - i0
    const s0 = src[Math.min(src.length - 1, Math.max(0, i0))] ?? 0
    const s1 = src[i1] ?? 0
    out[i] = s0 * (1 - frac) + s1 * frac
  }
  return out
}

function makeMessageWave(total: number, sampleRate: number, messageSamples?: Float32Array, messageSampleRate?: number, _maxFreqHz = 4000): Float32Array {
  if (messageSamples && messageSamples.length > 0 && messageSampleRate && messageSampleRate > 0) {
    // Resample the real message to the simulation rate at its natural speed (no time-stretch).
    const naturalLen = Math.max(1, Math.floor(messageSamples.length * (sampleRate / messageSampleRate)))
    const resampled = resampleTo(messageSamples, messageSampleRate, sampleRate, naturalLen)
    const out = new Float32Array(total)
    if (resampled.length === 0) return out
    // Loop or trim to fill the simulation segment.
    for (let i = 0; i < total; i++) out[i] = resampled[i % resampled.length]
    // Keep the original message natural; only remove extreme HF speckle.
    const filtered = lowpassSmooth(out, 3)
    let max = 1e-9
    for (let i = 0; i < total; i++) max = Math.max(max, Math.abs(filtered[i]))
    if (max > 1e-9) for (let i = 0; i < total; i++) filtered[i] = filtered[i] / max
    return filtered
  }
  // Default message: audible tone
  const msg = new Float32Array(total)
  for (let i = 0; i < total; i++) {
    const t = i / sampleRate
    msg[i] = 0.6 * Math.sin(2 * Math.PI * 220 * t) + 0.25 * Math.sin(2 * Math.PI * 440 * t) + 0.15 * Math.sin(2 * Math.PI * 660 * t)
  }
  return msg
}

function prepareOriginalPlayback(messageSamples: Float32Array | undefined, messageSampleRate: number | undefined, fallback: Float32Array, fallbackRate: number): { audio: Float32Array; sampleRate: number } {
  if (messageSamples && messageSamples.length > 0 && messageSampleRate && messageSampleRate > 0) {
    // Play the original at its native sample rate (no resampling, no looping distortion).
    const out = new Float32Array(messageSamples.length)
    out.set(messageSamples)
    // normalize for playback
    let max = 1e-9
    for (let i = 0; i < out.length; i++) max = Math.max(max, Math.abs(out[i]))
    if (max > 1e-9) for (let i = 0; i < out.length; i++) out[i] = (out[i] / max) * 0.9
    return { audio: out, sampleRate: messageSampleRate }
  }
  const out = new Float32Array(fallback.length)
  out.set(fallback)
  return { audio: out, sampleRate: fallbackRate }
}

function lowpassSmooth(x: Float32Array, windowSize: number): Float32Array {
  const out = new Float32Array(x.length)
  const half = Math.max(1, Math.floor(windowSize / 2))
  let acc = 0
  let count = 0
  for (let i = 0; i < Math.min(x.length, half); i++) { acc += x[i]; count++ }
  for (let i = 0; i < x.length; i++) {
    const addIdx = i + half
    const subIdx = i - half - 1
    if (addIdx < x.length) { acc += x[addIdx]; count++ }
    if (subIdx >= 0) { acc -= x[subIdx]; count-- }
    out[i] = count > 0 ? acc / count : x[i]
  }
  return out
}

function softenAudio(x: Float32Array, sampleRate: number): Float32Array {
  // gentle low-pass + soft clip to make DAC output listenable
  const filtered = lowpassSmooth(x, Math.max(5, Math.floor(sampleRate / 500)))
  const out = new Float32Array(filtered.length)
  for (let i = 0; i < filtered.length; i++) {
    const v = filtered[i]
    out[i] = Math.tanh(v * 1.2) * 0.9
  }
  return out
}

function bitsFromMessage(msg: Float32Array, nBits: number, spb: number): number[] {
  // Legacy 1-bit-per-symbol fallback (kept for compatibility)
  const bits: number[] = []
  for (let i = 0; i < nBits; i++) {
    let acc = 0
    let count = 0
    for (let j = 0; j < spb; j++) { const idx = i * spb + j; if (idx < msg.length) { acc += msg[idx]; count++ } }
    const avg = count ? acc / count : 0
    bits.push(avg >= 0 ? 1 : 0)
  }
  return bits
}


function bitsToWave(bits: number[], spb: number): Float32Array {
  const out = new Float32Array(bits.length * spb)
  for (let i = 0; i < bits.length; i++) {
    const v = bits[i] ? 1 : -1
    for (let j = 0; j < spb; j++) out[i * spb + j] = v
  }
  return out
}

function bitsToUnipolar(bits: number[], spb: number): Float32Array {
  const out = new Float32Array(bits.length * spb)
  for (let i = 0; i < bits.length; i++) {
    const v = bits[i] ? 1 : 0
    for (let j = 0; j < spb; j++) out[i * spb + j] = v
  }
  return out
}

function sampleMessageForBits(msg: Float32Array, nBits: number, bitsPerSample = 8): Float32Array {
  // One audio sample per PCM word. We spread each PCM word across (nBits/bitsPerSample) slots.
  const nSamples = Math.max(1, Math.floor(nBits / bitsPerSample))
  const out = new Float32Array(nSamples)
  if (msg.length === 0) return out
  // Low-pass before sampling to avoid aliasing at the effective PCM sample rate.
  // Effective PCM rate = nSamples / (msg.length / sampleRate) ~= sampleRate*nSamples/msg.length.
  // Use a cutoff below Nyquist (0.45 * pcmRate) => window ~= msg.length/nSamples/0.45.
  const samplesPerPcm = msg.length / nSamples
  const lpWin = Math.max(3, Math.floor(samplesPerPcm / 0.45))
  const filtered = lowpassSmooth(msg, lpWin)
  for (let i = 0; i < nSamples; i++) {
    const center = Math.floor((i + 0.5) * (filtered.length / nSamples))
    let acc = 0
    let count = 0
    const half = Math.max(1, Math.floor(samplesPerPcm / 4))
    for (let j = center - half; j <= center + half; j++) {
      if (j >= 0 && j < filtered.length) { acc += filtered[j]; count++ }
    }
    out[i] = count ? acc / count : filtered[Math.min(filtered.length - 1, center)]
  }
  // normalize
  let max = 1e-9
  for (let i = 0; i < out.length; i++) max = Math.max(max, Math.abs(out[i]))
  if (max > 1) for (let i = 0; i < out.length; i++) out[i] = out[i] / max
  return out
}

function encodePcmBits(samples: Float32Array, bitsPerSample = 8): number[] {
  const levels = (1 << bitsPerSample) - 1
  const bits: number[] = []
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]))
    const q = Math.round(((v + 1) / 2) * levels)
    for (let b = bitsPerSample - 1; b >= 0; b--) bits.push((q >> b) & 1)
  }
  return bits
}

function decodePcmBits(bits: number[], bitsPerSample = 8): Float32Array {
  const levels = (1 << bitsPerSample) - 1
  const n = Math.floor(bits.length / bitsPerSample)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    let q = 0
    for (let b = 0; b < bitsPerSample; b++) {
      q = (q << 1) | (bits[i * bitsPerSample + b] ? 1 : 0)
    }
    out[i] = (q / levels) * 2 - 1
  }
  return out
}

export function computeLink(params: {
  channel: Channel
  distanceM: number
  powerW: number
  noise0to10: number
  water: 'Clear' | 'Coastal' | 'Turbid'
  speedMps: number
  messageSamples?: Float32Array
  messageSampleRate?: number
  messageName?: string
}): LinkResult {
  const { channel, distanceM, powerW, noise0to10, water, speedMps, messageSamples, messageSampleRate } = params
  const d = Math.max(1, distanceM)
  const meta: Record<string, string | number> = { distanceM: d, powerW, noise0to10, water, speedMps }

  if (channel === 'Acoustic') {
    const fkHz = 12
    const bandwidthHz = 4000
    const shipping = 0.5
    const windMs = (noise0to10 / 10) * 15
    const sl = sourceLevelDb(powerW, 0)
    const tl = transmissionLossDb(d, fkHz)
    const nl = noiseLevelDb(fkHz, shipping, windMs, bandwidthHz)
    const sensitivityDb = -160
    const receivedDbm = sl - tl + sensitivityDb - 120
    const snrDb = acousticSnrDb({ pAcousticW: powerW, diTxDb: 0, dM: d, fkHz, shipping, windMs, bandwidthHz, diRxDb: 0 })
    const cSound = medwinSoundSpeedMps(15, 35, 10)
    const delayMs = acousticDelayMs(d, cSound)
    const snrLin = Math.pow(10, snrDb / 10)
    const berTheory = clamp(berBfskNoncoherent(snrLin), 1e-9, 0.5)

    // signal
    const bitRate = 2000
    const sampleRate = 48000
    const spb = Math.round(sampleRate / bitRate)
    const bitsPerSample = 8
    const nSamplesMsg = 300 // 300*8 = 2400 bits = 1.2s at 2000 bit/s
    const nBits = nSamplesMsg * bitsPerSample
    const bits = makeBits(nBits, 11)
    const total = nBits * spb
    // message: user-picked/recorded audio if provided, otherwise a synthetic tone
    // For the audio demo we limit content to a band that the bit rate can represent.
    const msg = makeMessageWave(total, sampleRate, messageSamples, messageSampleRate, 180)
    // PCM source samples (one per 8-bit word) -> bits -> DAC back to waveform for plots
    const msgSamples = sampleMessageForBits(msg, nBits, bitsPerSample)
    const commBits = encodePcmBits(msgSamples, bitsPerSample)
    const sampled = new Float32Array(total)
    const dac = decodePcmBits(commBits, bitsPerSample)
    for (let i = 0; i < dac.length; i++) {
      for (let j = 0; j < spb * bitsPerSample; j++) {
        const idx = i * spb * bitsPerSample + j
        if (idx < total) sampled[idx] = dac[i]
      }
    }
    const bitWave = bitsToWave(commBits, spb)
    // BFSK mod
    const f0 = fkHz * 1000 - bitRate / 2
    const f1 = fkHz * 1000 + bitRate / 2
    const mod = new Float32Array(total)
    for (let i = 0; i < nBits; i++) {
      const f = commBits[i] ? f1 : f0
      for (let j = 0; j < spb; j++) { const idx = i * spb + j; mod[idx] = Math.sin(2 * Math.PI * f * (idx / sampleRate)) }
    }
    // tx: apply source level as amplitude scale
    const txAmp = Math.sqrt(Math.max(0.001, powerW))
    const tx = new Float32Array(total)
    for (let i = 0; i < total; i++) tx[i] = mod[i] * txAmp

    // water: loss
    const lossGain = Math.pow(10, (-tl) / 20)
    const afterLoss = new Float32Array(total)
    for (let i = 0; i < total; i++) afterLoss[i] = tx[i] * lossGain
    // multipath
    const afterMp = new Float32Array(total)
    const delays = [0, Math.round(0.0021 * sampleRate), Math.round(0.0048 * sampleRate)]
    const gains = [1.0, 0.35, 0.18]
    for (let k = 0; k < delays.length; k++) { const dl = delays[k]; const g = gains[k]; for (let n = dl; n < total; n++) afterMp[n] += g * afterLoss[n - dl] }
    // doppler (resample-like phase shift approximation)
    const doppler = 1 + speedMps / cSound
    const afterDop = new Float32Array(total)
    for (let n = 0; n < total; n++) {
      const src = n / doppler
      const i0 = Math.floor(src)
      const i1 = Math.min(total - 1, i0 + 1)
      const frac = src - i0
      const s0 = afterMp[clamp(i0, 0, total - 1)]
      const s1 = afterMp[i1]
      afterDop[n] = s0 * (1 - frac) + s1 * frac
    }
    // noise (set from SNR so readout/plot/BER agree)
    const signalPow = afterDop.reduce((a, v) => a + v * v, 0) / total
    const noisePow = signalPow / Math.max(1e-9, snrLin)
    const noiseStd = Math.sqrt(noisePow)
    const rng = makePrng(101)
    const afterNoise = new Float32Array(total)
    for (let n = 0; n < total; n++) afterNoise[n] = afterDop[n] + noiseStd * randn(rng)

    // rx sensor (same signal)
    const sensor = afterNoise.slice(0)
    // filter (simple moving average band-ish lowpass for viz)
    const filt = new Float32Array(total)
    const win = 3
    for (let n = 0; n < total; n++) { let acc = 0; let c = 0; for (let k = -win; k <= win; k++) { const idx = n + k; if (idx >= 0 && idx < total) { acc += sensor[idx]; c++ } } filt[n] = acc / c }
    // sync (same as filt for this short sim, but show aligned window)
    const sync = filt.slice(0)
    // demod noncoherent
    const recovered: number[] = []
    for (let i = 0; i < nBits; i++) {
      let e0c = 0, e1c = 0, e0s = 0, e1s = 0
      for (let j = 0; j < spb; j++) { const idx = i * spb + j; const t = idx / sampleRate; const sv = sync[idx]; e0c += sv * Math.cos(2*Math.PI*f0*t); e1c += sv * Math.cos(2*Math.PI*f1*t); e0s += sv * Math.sin(2*Math.PI*f0*t); e1s += sv * Math.sin(2*Math.PI*f1*t) }
      recovered.push((e1c*e1c+e1s*e1s) >= (e0c*e0c+e0s*e0s) ? 1 : 0)
    }
    let err = 0; for (let i = 0; i < nBits; i++) if (recovered[i] !== commBits[i]) err++
    const berSim = err / nBits
    const recoveredWave = bitsToWave(recovered, spb)
    // recovered audio: decode recovered PCM bits back to waveform
    const recoveredAudio = new Float32Array(total)
    const recDac = decodePcmBits(recovered, bitsPerSample)
    for (let i = 0; i < recDac.length; i++) {
      for (let j = 0; j < spb * bitsPerSample; j++) {
        const idx = i * spb * bitsPerSample + j
        if (idx < total) recoveredAudio[idx] = recDac[i]
      }
    }
    // smooth to reduce 8-bit/hold stepping artifacts
    const smoothedRecovered = softenAudio(recoveredAudio, sampleRate)
    for (let i = 0; i < total; i++) recoveredAudio[i] = smoothedRecovered[i]
    // original audio is the full-rate source message (what the user picked/recorded)
    const originalAudio = new Float32Array(total)
    for (let i = 0; i < total; i++) originalAudio[i] = msg[i]

    meta.sl = sl; meta.tl = tl; meta.nl = nl; meta.fkHz = fkHz; meta.bandwidthHz = bandwidthHz; meta.cSound = cSound; meta.f0 = f0; meta.f1 = f1; meta.windMs = windMs
    meta.delayMs = delayMs

    const readout: Readout = { receivedDbm, snrDb, delayMs, ber: clamp(Math.max(berSim, berTheory * 0.5), 1e-9, 0.5), berTheory }
    // prefer simulated BER when meaningful, else theory
    readout.ber = clamp(berSim > 0 ? berSim : berTheory, 1e-9, 0.5)

    const originalPlayback = prepareOriginalPlayback(messageSamples, messageSampleRate, msg, sampleRate)

    return {
      readout,
      tx: {
        msg: { input: normalize(msg), output: normalize(msg), sampleRate, labelX: 'Time (s)', labelY: 'Amplitude', domain: 'time' },
        samp: { input: normalize(msg), output: normalize(sampled), sampleRate, labelX: 'Time (s)', labelY: 'Amplitude', domain: 'time' },
        bits: { input: normalize(sampled), output: normalize(bitWave), sampleRate, labelX: 'Time (s)', labelY: 'Level', domain: 'time' },
        mod: { input: normalize(bitWave), output: normalize(mod), sampleRate, labelX: 'Time (s)', labelY: 'Amplitude', domain: 'time' },
        txd: { input: normalize(mod), output: normalize(tx), sampleRate, labelX: 'Time (s)', labelY: 'Amplitude', domain: 'time' },
      },
      water: {
        loss: { input: normalize(tx), output: normalize(afterLoss), sampleRate, labelX: 'Time (s)', labelY: 'Amplitude', domain: 'time' },
        multi: { input: normalize(afterLoss), output: normalize(afterMp), sampleRate, labelX: 'Time (s)', labelY: 'Amplitude', domain: 'time' },
        dop: { input: normalize(afterMp), output: normalize(afterDop), sampleRate, labelX: 'Time (s)', labelY: 'Amplitude', domain: 'time' },
        noise: { input: normalize(afterDop), output: normalize(afterNoise), sampleRate, labelX: 'Time (s)', labelY: 'Amplitude', domain: 'time' },
      },
      rx: {
        sensor: { input: normalize(afterNoise), output: normalize(sensor), sampleRate, labelX: 'Time (s)', labelY: 'Amplitude', domain: 'time' },
        filt: { input: normalize(sensor), output: normalize(filt), sampleRate, labelX: 'Time (s)', labelY: 'Amplitude', domain: 'time' },
        sync: { input: normalize(filt), output: normalize(sync), sampleRate, labelX: 'Time (s)', labelY: 'Amplitude', domain: 'time' },
        demod: { input: normalize(sync), output: normalize(recoveredWave), sampleRate, labelX: 'Time (s)', labelY: 'Level', domain: 'time' },
        dec: { input: normalize(recoveredWave), output: normalize(recoveredWave), sampleRate, labelX: 'Time (s)', labelY: 'Level', domain: 'time' },
        audio: { input: normalize(msg), output: normalize(recoveredAudio.length ? recoveredAudio : recoveredWave), sampleRate, labelX: 'Time (s)', labelY: 'Amplitude', domain: 'time' },
      },
      originalAudio: originalPlayback.audio,
      receivedAudio: normalize(afterNoise),
      recoveredAudio: normalize(recoveredAudio),
      audioSampleRate: sampleRate,
      originalSampleRate: originalPlayback.sampleRate,
      airtimeSeconds: nBits / bitRate,
      airtimeNote: `Simulated ${nBits} bits at ${bitRate} bit/s (8-bit PCM => ${bitRate/8} samples/s audio). Full airtime for this segment: ${(nBits/bitRate).toFixed(3)} s.`,
      meta,
    }
  }

  // RF / Laser simplified but consistent real-signal paths
  if (channel === 'RF') {
    const sigma = 4
    const epsR = 80
    const fHz = 10000
    const bandwidthHz = 1000
    const tempK = 293
    const noiseFigureLinear = 10
    const gainLinear = 1e-3
    const alpha = rfAlphaNpPerM(fHz, sigma, epsR)
    const prW = rfReceivedPowerW(powerW, gainLinear, alpha, d)
    const receivedDbm = 10 * Math.log10(Math.max(1e-30, prW) * 1000)
    const extraNoise = Math.pow(10, noise0to10 / 10)
    const snrLin = (prW / (K_B * tempK * bandwidthHz * noiseFigureLinear)) / extraNoise
    const snrDb = 10 * Math.log10(Math.max(1e-30, snrLin))
    const delayMs = rfDelayMs(d, sigma, epsR, fHz)
    const berTheory = clamp(berBpskCoherent(snrLin), 1e-9, 0.5)

    const bitRate = 1000
    const sampleRate = 16000
    const spb = Math.round(sampleRate / bitRate)
    const bitsPerSample = 8
    const nSamplesMsg = 150 // 150*8 = 1200 bits = 1.2s at 1000 bit/s
    const nBits = nSamplesMsg * bitsPerSample
    const total = nBits * spb
    const msg = makeMessageWave(total, sampleRate, messageSamples, messageSampleRate, 120)
    const msgSamples = sampleMessageForBits(msg, nBits, bitsPerSample)
    const commBits = encodePcmBits(msgSamples, bitsPerSample)
    const sampled = new Float32Array(total)
    const dac = decodePcmBits(commBits, bitsPerSample)
    for (let i = 0; i < dac.length; i++) {
      for (let j = 0; j < spb * bitsPerSample; j++) {
        const idx = i * spb * bitsPerSample + j
        if (idx < total) sampled[idx] = dac[i]
      }
    }
    const bitWave = bitsToWave(commBits, spb)
    const mod = bitWave.slice(0) // BPSK baseband +/-1
    const tx = new Float32Array(total); for(let i=0;i<total;i++) tx[i]=mod[i]*Math.sqrt(Math.max(0.001,powerW))
    const amp = Math.sqrt(Math.max(1e-30, prW))
    const afterLoss = new Float32Array(total); for(let i=0;i<total;i++) afterLoss[i]=tx[i]*(amp/Math.max(1e-9,Math.sqrt(Math.max(0.001,powerW))))
    const afterMp = afterLoss.slice(0)
    const afterDop = afterLoss.slice(0)
    // noise from SNR
    const sigPow = afterDop.reduce((a,v)=>a+v*v,0)/total
    const noisePow = sigPow / Math.max(1e-9, snrLin)
    const noiseStd = Math.sqrt(noisePow)
    const rng = makePrng(202)
    const afterNoise = new Float32Array(total); for(let i=0;i<total;i++) afterNoise[i]=afterDop[i]+noiseStd*randn(rng)
    const sensor = afterNoise.slice(0)
    const filt = sensor.slice(0)
    const sync = filt.slice(0)
    const recovered: number[] = []
    for (let i=0;i<nBits;i++){ let acc=0; for(let j=0;j<spb;j++) acc+=sync[i*spb+j]; recovered.push(acc>=0?1:0) }
    let err=0; for(let i=0;i<nBits;i++) if(recovered[i]!==commBits[i]) err++
    const recoveredWave = bitsToWave(recovered, spb)
    const recoveredAudio = new Float32Array(total)
    const recDac = decodePcmBits(recovered, bitsPerSample)
    for (let i = 0; i < recDac.length; i++) {
      for (let j = 0; j < spb * bitsPerSample; j++) {
        const idx = i * spb * bitsPerSample + j
        if (idx < total) recoveredAudio[idx] = recDac[i]
      }
    }

    meta.sigma=sigma; meta.epsR=epsR; meta.fHz=fHz; meta.bandwidthHz=bandwidthHz; meta.gainLinear=gainLinear; meta.noiseFigureDb=10; meta.alphaNpPerM=alpha; meta.alphaDbPerM=alpha*20*Math.log10(Math.E); meta.prW=prW
    const readout: Readout = { receivedDbm, snrDb, delayMs, ber: clamp(err>0?err/nBits:berTheory,1e-9,0.5), berTheory }

    const originalPlayback = prepareOriginalPlayback(messageSamples, messageSampleRate, msg, sampleRate)

    return {
      readout,
      tx: {
        msg: { input: normalize(msg), output: normalize(msg), sampleRate, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
        samp:{ input: normalize(msg), output: normalize(sampled), sampleRate, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
        bits:{ input: normalize(sampled), output: normalize(bitWave), sampleRate, labelX:'Time (s)', labelY:'Level', domain:'time' },
        mod: { input: normalize(bitWave), output: normalize(mod), sampleRate, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
        txd: { input: normalize(mod), output: normalize(tx), sampleRate, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
      },
      water: {
        loss: { input: normalize(tx), output: normalize(afterLoss), sampleRate, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
        multi:{ input: normalize(afterLoss), output: normalize(afterMp), sampleRate, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
        dop:  { input: normalize(afterMp), output: normalize(afterDop), sampleRate, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
        noise:{ input: normalize(afterDop), output: normalize(afterNoise), sampleRate, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
      },
      rx: {
        sensor:{ input: normalize(afterNoise), output: normalize(sensor), sampleRate, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
        filt:  { input: normalize(sensor), output: normalize(filt), sampleRate, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
        sync:  { input: normalize(filt), output: normalize(sync), sampleRate, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
        demod: { input: normalize(sync), output: normalize(recoveredWave), sampleRate, labelX:'Time (s)', labelY:'Level', domain:'time' },
        dec:   { input: normalize(recoveredWave), output: normalize(recoveredWave), sampleRate, labelX:'Time (s)', labelY:'Level', domain:'time' },
        audio: { input: normalize(msg), output: normalize(recoveredAudio), sampleRate, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
      },
      originalAudio: originalPlayback.audio,
      receivedAudio: normalize(afterNoise),
      recoveredAudio: normalize(recoveredAudio),
      audioSampleRate: sampleRate,
      originalSampleRate: originalPlayback.sampleRate,
      airtimeSeconds: nBits/bitRate,
      airtimeNote: `Simulated ${nBits} bits at ${bitRate} bit/s (8-bit PCM => ${bitRate/8} samples/s audio). Full airtime for this segment: ${(nBits/bitRate).toFixed(3)} s.`,
      meta,
    }
  }

  // LASER (intensity baseband, never sample optical carrier)
  const waterKey = water.toLowerCase() as 'clear' | 'coastal' | 'turbid'
  const cPerM = BEAM_ATTENUATION_PER_M[waterKey]
  const prW = opticalReceivedPowerW({ ptW: Math.max(0.1, powerW), etaT: 0.9, etaR: 0.9, apertureAreaM2: Math.PI*Math.pow(0.025,2), distanceM: d, fullBeamAngleDeg: 10, cosPsi: 1, cPerM })
  const receivedDbm = 10 * Math.log10(Math.max(1e-30, prW) * 1000)
  const pbg = 1e-6 * Math.pow(10, noise0to10 / 5)
  const snrDb = opticalSnrDb({ prW, responsivityAPerW: 0.4, backgroundPowerW: pbg, darkCurrentA: 1e-9, bandwidthHz: 10e6, loadResistanceOhm: 50, tempK: 293 })
  const snrLin = Math.pow(10, snrDb/10)
  const delayMs = opticalDelayMs(d)
  const berTheory = clamp(berOok(snrLin), 1e-9, 0.5)

  // visual simulation at reduced rate; report real airtime at 1 Mbit/s
  const realBitRate = 1000000
  const bitRate = 2000
  const sampleRate = 48000
  const spb = Math.round(sampleRate/bitRate)
  const bitsPerSample = 8
  const nSamplesMsg = 300 // 300*8 = 2400 bits
  const nBits = nSamplesMsg * bitsPerSample
  const total = nBits * spb
  const msg = makeMessageWave(total, sampleRate, messageSamples, messageSampleRate, 180)
  const msgSamples = sampleMessageForBits(msg, nBits, bitsPerSample)
  const commBits = encodePcmBits(msgSamples, bitsPerSample)
  const sampled = new Float32Array(total)
  const dac = decodePcmBits(commBits, bitsPerSample)
  for (let i = 0; i < dac.length; i++) {
    for (let j = 0; j < spb * bitsPerSample; j++) {
      const idx = i * spb * bitsPerSample + j
      if (idx < total) sampled[idx] = dac[i]
    }
  }
  const bitWave = bitsToUnipolar(commBits, spb)
  const mod = bitWave.slice(0) // OOK intensity
  const tx = new Float32Array(total); for(let i=0;i<total;i++) tx[i]=mod[i]*Math.max(0.1,powerW)
  // channel loss in amplitude proxy consistent with optical received power ratio
  const refPr = opticalReceivedPowerW({ ptW: Math.max(0.1,powerW), etaT:0.9, etaR:0.9, apertureAreaM2:Math.PI*Math.pow(0.025,2), distanceM:1, fullBeamAngleDeg:10, cosPsi:1, cPerM })
  const ampScale = Math.sqrt(prW / Math.max(1e-30, refPr))
  const afterLoss = new Float32Array(total); for(let i=0;i<total;i++) afterLoss[i]=tx[i]*ampScale
  const afterMp = afterLoss.slice(0) // minimal multipath for optical
  const afterDop = afterLoss.slice(0)
  const sigPow = afterDop.reduce((a,v)=>a+v*v,0)/Math.max(1,total)
  // set noise to match snr
  const noisePow = sigPow / Math.max(1e-9, snrLin)
  const noiseStd = Math.sqrt(noisePow)
  const rng = makePrng(303)
  const afterNoise = new Float32Array(total); for(let i=0;i<total;i++) afterNoise[i]=afterDop[i]+noiseStd*randn(rng)
  const sensor = afterNoise.slice(0)
  const filt = sensor.slice(0)
  const sync = filt.slice(0)
  const recovered: number[] = []
  // threshold at half of received on-level
  const onLevel = Math.max(0.1,powerW) * ampScale
  for (let i=0;i<nBits;i++){ let acc=0; for(let j=0;j<spb;j++) acc+=sync[i*spb+j]; recovered.push((acc/spb) >= onLevel*0.5 ? 1:0) }
  let err=0; for(let i=0;i<nBits;i++) if(recovered[i]!==commBits[i]) err++
  const recoveredWave = bitsToUnipolar(recovered, spb)
  const recoveredAudio = new Float32Array(total)
  const recDac = decodePcmBits(recovered, bitsPerSample)
  for (let i = 0; i < recDac.length; i++) {
    for (let j = 0; j < spb * bitsPerSample; j++) {
      const idx = i * spb * bitsPerSample + j
      if (idx < total) recoveredAudio[idx] = recDac[i]
    }
  }

  meta.cPerM=cPerM; meta.prW=prW; meta.responsivity=0.4; meta.pbg=pbg; meta.fullBeamDeg=10; meta.apertureM=0.05
  const readout: Readout = { receivedDbm, snrDb, delayMs, ber: clamp(err>0?err/nBits:berTheory,1e-9,0.5), berTheory }

  const originalPlayback = prepareOriginalPlayback(messageSamples, messageSampleRate, msg, sampleRate)

  return {
    readout,
    tx: {
      msg: { input: normalize(msg), output: normalize(msg), sampleRate, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
      samp:{ input: normalize(msg), output: normalize(sampled), sampleRate, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
      bits:{ input: normalize(sampled), output: normalize(bitWave), sampleRate, labelX:'Time (s)', labelY:'Level', domain:'time' },
      mod: { input: normalize(bitWave), output: normalize(mod), sampleRate, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
      txd: { input: normalize(mod), output: normalize(tx), sampleRate, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
    },
    water: {
      loss: { input: normalize(tx), output: normalize(afterLoss), sampleRate, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
      multi:{ input: normalize(afterLoss), output: normalize(afterMp), sampleRate, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
      dop:  { input: normalize(afterMp), output: normalize(afterDop), sampleRate, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
      noise:{ input: normalize(afterDop), output: normalize(afterNoise), sampleRate, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
    },
    rx: {
      sensor:{ input: normalize(afterNoise), output: normalize(sensor), sampleRate, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
      filt:  { input: normalize(sensor), output: normalize(filt), sampleRate, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
      sync:  { input: normalize(filt), output: normalize(sync), sampleRate, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
      demod: { input: normalize(sync), output: normalize(recoveredWave), sampleRate, labelX:'Time (s)', labelY:'Level', domain:'time' },
      dec:   { input: normalize(recoveredWave), output: normalize(recoveredWave), sampleRate, labelX:'Time (s)', labelY:'Level', domain:'time' },
      audio: { input: normalize(msg), output: normalize(recoveredAudio), sampleRate, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
    },
    originalAudio: originalPlayback.audio,
    receivedAudio: normalize(afterNoise),
    recoveredAudio: normalize(recoveredAudio),
    audioSampleRate: sampleRate,
    originalSampleRate: originalPlayback.sampleRate,
    airtimeSeconds: nBits/realBitRate,
    airtimeNote: `Simulated ${nBits} bits at a visual rate of ${bitRate} bit/s (8-bit PCM => ${bitRate/8} samples/s audio). Full airtime at ${realBitRate.toLocaleString()} bit/s: ${(nBits/realBitRate).toExponential(2)} s.`,
    meta,
  }
}
