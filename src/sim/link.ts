import { transmissionLossDb, sourceLevelDb, noiseLevelDb, acousticSnrDb, mackenzieSoundSpeedMps, acousticDelayMs } from './acoustic'
import { rfAlphaNpPerM, rfReceivedPowerW, rfDelayMs } from './rf'
import { opticalReceivedPowerW, opticalSnrDb, opticalDelayMs, BEAM_ATTENUATION_PER_M } from './optical'
import { berBfskNoncoherent, berBpskCoherent, berOok } from './comm'
import { pcmBitsToFloat, PCM_BIT_RATE, PCM_SAMPLE_RATE } from './pcm'
import type { PcmPayload } from './pcm'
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
const PCM_CHANNEL_BIT_RATE = PCM_BIT_RATE
const CHANNEL_SAMPLE_RATE = PCM_CHANNEL_BIT_RATE * 5
const MAX_WAVEFORM_BITS = 16384

function clamp(n: number, a: number, b: number) { return Math.max(a, Math.min(b, n)) }

function makePrng(seed: number) {
  let s = seed >>> 0 || 1
  return () => { s = (Math.imul(1664525, s) + 1013904223) >>> 0; return s / 0x100000000 }
}
function randn(rng: () => number) {
  let u1 = rng(); const u2 = rng(); if (u1 < 1e-12) u1 = 1e-12
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2)
}

function normalize(x: Float32Array): Float32Array {
  let max = 1e-9
  for (let i = 0; i < x.length; i++) max = Math.max(max, Math.abs(x[i]))
  const out = new Float32Array(x.length)
  for (let i = 0; i < x.length; i++) out[i] = x[i] / max
  return out
}

function countBitErrors(sent: Uint8Array, received: Uint8Array): number {
  let errors = 0
  for (let i = 0; i < sent.length; i++) if (sent[i] !== received[i]) errors++
  return errors
}

function greatestCommonDivisor(a: number, b: number): number {
  while (b !== 0) [a, b] = [b, a % b]
  return a
}

function makeCarrier(frequencyHz: number, sampleRate: number): { sin: Float32Array; cos: Float32Array } {
  const period = sampleRate / greatestCommonDivisor(sampleRate, frequencyHz)
  const sin = new Float32Array(period)
  const cos = new Float32Array(period)
  for (let i = 0; i < period; i++) {
    const phase = 2 * Math.PI * frequencyHz * i / sampleRate
    sin[i] = Math.sin(phase)
    cos[i] = Math.cos(phase)
  }
  return { sin, cos }
}

function demodulateBfsk(
  bits: Uint8Array,
  sampleRate: number,
  bitRate: number,
  f0: number,
  f1: number,
  amplitude: number,
  noiseStd: number,
  delays: number[],
  gains: number[],
  seed: number,
): Uint8Array {
  const samplesPerBit = Math.round(sampleRate / bitRate)
  const carrier0 = makeCarrier(f0, sampleRate)
  const carrier1 = makeCarrier(f1, sampleRate)
  const maxDelay = Math.max(...delays)
  const equalizerHistory = new Float32Array(maxDelay + 1)
  const received = new Uint8Array(bits.length)
  const rng = makePrng(seed)
  let e0c = 0
  let e0s = 0
  let e1c = 0
  let e1s = 0

  const sourceSample = (sampleIndex: number): number => {
    if (sampleIndex < 0 || sampleIndex >= bits.length * samplesPerBit) return 0
    const bitIndex = Math.floor(sampleIndex / samplesPerBit)
    const phase0 = sampleIndex % carrier0.sin.length
    const phase1 = sampleIndex % carrier1.sin.length
    return amplitude * (bits[bitIndex] ? carrier1.sin[phase1] : carrier0.sin[phase0])
  }

  for (let sampleIndex = 0; sampleIndex < bits.length * samplesPerBit; sampleIndex++) {
    let receivedSample = sourceSample(sampleIndex)
    for (let path = 1; path < delays.length; path++) {
      receivedSample += gains[path] * sourceSample(sampleIndex - delays[path])
    }
    receivedSample += noiseStd * randn(rng)

    let equalizedSample = receivedSample
    for (let path = 1; path < delays.length; path++) {
      const delayedIndex = sampleIndex - delays[path]
      if (delayedIndex >= 0) {
        equalizedSample -= gains[path] * equalizerHistory[delayedIndex % equalizerHistory.length]
      }
    }
    equalizerHistory[sampleIndex % equalizerHistory.length] = equalizedSample

    const phase0 = sampleIndex % carrier0.sin.length
    const phase1 = sampleIndex % carrier1.sin.length
    e0c += equalizedSample * carrier0.cos[phase0]
    e0s += equalizedSample * carrier0.sin[phase0]
    e1c += equalizedSample * carrier1.cos[phase1]
    e1s += equalizedSample * carrier1.sin[phase1]

    if (sampleIndex % samplesPerBit === samplesPerBit - 1) {
      const bitIndex = Math.floor(sampleIndex / samplesPerBit)
      received[bitIndex] = e1c * e1c + e1s * e1s >= e0c * e0c + e0s * e0s ? 1 : 0
      e0c = 0
      e0s = 0
      e1c = 0
      e1s = 0
    }
  }
  return received
}

function demodulateBpsk(bits: Uint8Array, amplitude: number, noiseStd: number, samplesPerBit: number, seed: number): Uint8Array {
  const received = new Uint8Array(bits.length)
  const rng = makePrng(seed)
  for (let i = 0; i < bits.length; i++) {
    let decisionValue = 0
    const symbol = bits[i] ? amplitude : -amplitude
    for (let sample = 0; sample < samplesPerBit; sample++) {
      decisionValue += symbol + noiseStd * randn(rng)
    }
    received[i] = decisionValue >= 0 ? 1 : 0
  }
  return received
}

function demodulateOok(bits: Uint8Array, onLevel: number, noiseStd: number, samplesPerBit: number, seed: number): Uint8Array {
  const received = new Uint8Array(bits.length)
  const rng = makePrng(seed)
  const threshold = onLevel / 2
  for (let i = 0; i < bits.length; i++) {
    let sampleSum = 0
    const symbol = bits[i] ? onLevel : 0
    for (let sample = 0; sample < samplesPerBit; sample++) {
      sampleSum += symbol + noiseStd * randn(rng)
    }
    received[i] = sampleSum / samplesPerBit >= threshold ? 1 : 0
  }
  return received
}

function pcmSummary(durationSec: number, bitCount: number): string {
  return `PCM 16-bit mono at ${PCM_SAMPLE_RATE / 1000} kHz: ${durationSec.toFixed(3)} s, ${bitCount.toLocaleString()} payload bits passed through channel modulation and demodulation.`
}

function rawPreviewAudio(signal: Float32Array, sampleRate: number): Float32Array {
  const outputLength = Math.max(1, Math.round(signal.length * PCM_SAMPLE_RATE / sampleRate))
  return resampleTo(signal, sampleRate, PCM_SAMPLE_RATE, outputLength)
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

function bandpassFir(x: Float32Array, sampleRate: number, fLowHz: number, fHighHz: number, taps = 101): Float32Array {
  // Linear-phase windowed-sinc band-pass (Hamming window). Unlike a short boxcar it
  // passes the two FSK tones with nearly equal gain, so the energy detector stays unbiased.
  const h = new Float32Array(taps)
  const mid = (taps - 1) / 2
  const sinc = (f: number, m: number) => (m === 0 ? (2 * f) / sampleRate : Math.sin((2 * Math.PI * f * m) / sampleRate) / (Math.PI * m))
  for (let k = 0; k < taps; k++) {
    const m = k - mid
    const w = 0.54 - 0.46 * Math.cos((2 * Math.PI * k) / (taps - 1))
    h[k] = (sinc(fHighHz, m) - sinc(fLowHz, m)) * w
  }
  const out = new Float32Array(x.length)
  const half = Math.floor(taps / 2)
  for (let n = 0; n < x.length; n++) {
    let acc = 0
    for (let k = 0; k < taps; k++) {
      const idx = n - k + half
      if (idx >= 0 && idx < x.length) acc += x[idx] * h[k]
    }
    out[n] = acc
  }
  return out
}

function equalizeKnownMultipath(signal: Float32Array, delays: number[], gains: number[]): Float32Array {
  const out = new Float32Array(signal.length)
  for (let n = 0; n < signal.length; n++) {
    let sample = signal[n]
    for (let path = 1; path < delays.length; path++) {
      const sourceIndex = n - delays[path]
      if (sourceIndex >= 0) sample -= gains[path] * out[sourceIndex]
    }
    out[n] = sample
  }
  return out
}

function bitsToWave(bits: ArrayLike<number>, spb: number): Float32Array {
  const out = new Float32Array(bits.length * spb)
  for (let i = 0; i < bits.length; i++) {
    const v = bits[i] ? 1 : -1
    for (let j = 0; j < spb; j++) out[i * spb + j] = v
  }
  return out
}

function bitsToUnipolar(bits: ArrayLike<number>, spb: number): Float32Array {
  const out = new Float32Array(bits.length * spb)
  for (let i = 0; i < bits.length; i++) {
    const v = bits[i] ? 1 : 0
    for (let j = 0; j < spb; j++) out[i * spb + j] = v
  }
  return out
}

export function computeLink(params: {
  channel: Channel
  pcmPayload: PcmPayload
  distanceM: number
  powerW: number
  noise0to10: number
  water: 'Clear' | 'Coastal' | 'Turbid'
  speedMps: number
  messageSamples?: Float32Array
  messageSampleRate?: number
}): LinkResult {
  const { channel, pcmPayload, distanceM, powerW, noise0to10, water, speedMps, messageSamples, messageSampleRate } = params
  const d = Math.max(1, distanceM)
  const meta: Record<string, string | number> = { distanceM: d, powerW, noise0to10, water, speedMps }
  const sourceSamples = messageSamples && messageSamples.length > 0 && messageSampleRate && messageSampleRate > 0
    ? messageSamples
    : pcmPayload.input
  const sourceSampleRate = messageSampleRate && messageSampleRate > 0 ? messageSampleRate : 48000
  const msg = pcmPayload.input
  const sampled = pcmBitsToFloat(pcmPayload.bits)
  const commBits = pcmPayload.bits
  const nBits = commBits.length
  const previewBits = commBits.subarray(0, Math.min(commBits.length, MAX_WAVEFORM_BITS))
  const originalPlayback = prepareOriginalPlayback(messageSamples, messageSampleRate, msg, PCM_SAMPLE_RATE)
  const sourceDurationSec = sourceSamples.length / sourceSampleRate
  const payloadDurationSec = pcmPayload.samples.length / PCM_SAMPLE_RATE
  meta.audioEncoding = 'PCM 16-bit mono'
  meta.audioSampleRate = PCM_SAMPLE_RATE
  meta.audioBitsPerSample = 16
  meta.payloadBitRate = PCM_BIT_RATE
  meta.payloadBits = nBits
  meta.pcmSamples = pcmPayload.samples.length
  meta.waveformPreviewBits = previewBits.length
  meta.sourceSampleRate = sourceSampleRate
  meta.sourceDurationSec = sourceDurationSec

  if (channel === 'Acoustic') {
    const fkHz = 1000
    const bandwidthHz = PCM_CHANNEL_BIT_RATE * 2
    const bitRate = PCM_CHANNEL_BIT_RATE
    const shipping = 0.5
    const windMs = (noise0to10 / 10) * 15
    const sl = sourceLevelDb(powerW, 0)
    const tl = transmissionLossDb(d, fkHz)
    const nl = noiseLevelDb(fkHz, shipping, windMs, bandwidthHz)
    const sensitivityDb = -160
    const receivedPressureMicroPa = Math.pow(10, (sl - tl) / 20)
    const receivedVoltageVrms = receivedPressureMicroPa * Math.pow(10, sensitivityDb / 20)
    const receivedDbm = 10 * Math.log10((receivedVoltageVrms * receivedVoltageVrms / 50) * 1000)
    const snrDb = acousticSnrDb({ pAcousticW: powerW, diTxDb: 0, dM: d, fkHz, shipping, windMs, bandwidthHz, diRxDb: 0 })
    const cSound = mackenzieSoundSpeedMps(15, 35, 10)
    const delayMs = acousticDelayMs(d, cSound)
    const snrLin = Math.pow(10, snrDb / 10)
    const ebn0Lin = snrLin * (bandwidthHz / bitRate)
    const berTheory = clamp(berBfskNoncoherent(ebn0Lin), 1e-9, 0.5)

    const sampleRate = CHANNEL_SAMPLE_RATE
    const spb = Math.round(sampleRate / bitRate)
    const total = previewBits.length * spb
    const bitWave = bitsToWave(previewBits, spb)
    // BFSK mod
    const f0 = fkHz * 1000 - bitRate / 2
    const f1 = fkHz * 1000 + bitRate / 2
    const mod = new Float32Array(total)
    for (let i = 0; i < previewBits.length; i++) {
      const f = previewBits[i] ? f1 : f0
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
    // Resample by the factor (1 + v/c): closing motion compresses time, so the
    // received waveform is r[n] = s[n*(1+v/c)] (received pitch rises).
    const doppler = 1 + speedMps / cSound
    const afterDop = new Float32Array(total)
    for (let n = 0; n < total; n++) {
      const src = n * doppler
      const i0 = Math.floor(src)
      const i1 = Math.min(total - 1, i0 + 1)
      const frac = src - i0
      const s0 = afterMp[clamp(i0, 0, total - 1)]
      const s1 = afterMp[i1]
      afterDop[n] = s0 * (1 - frac) + s1 * frac
    }
    // noise (set from SNR so readout/plot/BER agree)
    const signalPow = afterDop.reduce((a, v) => a + v * v, 0) / total
    const noisePow = signalPow * spb / Math.max(1e-9, 2 * ebn0Lin)
    const noiseStd = Math.sqrt(noisePow)
    const rng = makePrng(101)
    const afterNoise = new Float32Array(total)
    for (let n = 0; n < total; n++) afterNoise[n] = afterDop[n] + noiseStd * randn(rng)

    // rx sensor (same signal)
    const sensor = afterNoise.slice(0)
    // Keep both high-rate BFSK tones inside the receiver passband.
    const filt = bandpassFir(sensor, sampleRate, f0 - bitRate / 2, f1 + bitRate / 2, 41)
    // sync: timing/clock recovery. The Doppler drift is known in this simulator, so
    // compensate it exactly: y[n] = r[n/D] undoes the channel's r[n] = s[n*D].
    const sync = new Float32Array(total)
    for (let n = 0; n < total; n++) {
      const src = n / doppler
      const i0 = Math.floor(src)
      const i1 = Math.min(total - 1, i0 + 1)
      const frac = src - i0
      sync[n] = filt[clamp(i0, 0, total - 1)] * (1 - frac) + filt[i1] * frac
    }
    const equalized = equalizeKnownMultipath(sync, delays, gains)
    const receivedBits = demodulateBfsk(
      commBits,
      sampleRate,
      bitRate,
      f0,
      f1,
      txAmp * lossGain,
      noiseStd,
      delays,
      gains,
      101,
    )
    const err = countBitErrors(commBits, receivedBits)
    const recoveredWave = bitsToWave(receivedBits.subarray(0, previewBits.length), spb)
    const recoveredAudio = pcmBitsToFloat(receivedBits)

    meta.sl = sl; meta.tl = tl; meta.nl = nl; meta.fkHz = fkHz; meta.bandwidthHz = bandwidthHz; meta.bitRate = bitRate; meta.cSound = cSound; meta.f0 = f0; meta.f1 = f1; meta.windMs = windMs
    meta.echoDelay1Samples = delays[1]; meta.echoDelay2Samples = delays[2]; meta.echoGain1 = gains[1]; meta.echoGain2 = gains[2]
    meta.delayMs = delayMs

    const readout: Readout = { receivedDbm, snrDb, delayMs, ber: nBits > 0 ? err / nBits : 0, berTheory }

    return {
      readout,
      tx: {
        msg: { input: normalize(msg), output: normalize(msg), sampleRate: PCM_SAMPLE_RATE, labelX: 'Time (s)', labelY: 'Amplitude', domain: 'time' },
        samp: { input: normalize(msg), output: normalize(sampled), sampleRate: PCM_SAMPLE_RATE, labelX: 'Time (s)', labelY: 'Amplitude', domain: 'time' },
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
        eq: { input: normalize(sync), output: normalize(equalized), sampleRate, labelX: 'Time (s)', labelY: 'Amplitude', domain: 'time' },
        demod: { input: normalize(equalized), output: normalize(recoveredWave), sampleRate, labelX: 'Time (s)', labelY: 'Level', domain: 'time' },
        dec:   { input: normalize(recoveredWave), output: normalize(recoveredAudio), sampleRate: PCM_SAMPLE_RATE, labelX: 'Time (s)', labelY: 'Amplitude', domain: 'time' },
        audio: { input: normalize(recoveredAudio), output: normalize(recoveredAudio), sampleRate: PCM_SAMPLE_RATE, labelX: 'Time (s)', labelY: 'Amplitude', domain: 'time' },
      },
      originalAudio: originalPlayback.audio,
      receivedAudio: normalize(rawPreviewAudio(afterNoise, sampleRate)),
      recoveredAudio: normalize(recoveredAudio),
      audioSampleRate: PCM_SAMPLE_RATE,
      originalSampleRate: originalPlayback.sampleRate,
      airtimeSeconds: nBits / bitRate,
      airtimeNote: `${pcmSummary(payloadDurationSec, nBits)} Acoustic link rate: ${bitRate.toLocaleString()} bit/s; airtime: ${(nBits / bitRate).toFixed(3)} s. Waveform plots show the first ${previewBits.length.toLocaleString()} bits.`,
      meta,
    }
  }

  // RF / Laser simplified but consistent real-signal paths
  if (channel === 'RF') {
    const sigma = 4
    const epsR = 80
    const fHz = 10000
    const bandwidthHz = PCM_CHANNEL_BIT_RATE
    const tempK = 293
    const noiseFigureLinear = 10
    const gainLinear = 0.2
    const alpha = rfAlphaNpPerM(fHz, sigma, epsR)
    const prW = rfReceivedPowerW(powerW, gainLinear, alpha, d)
    const receivedDbm = 10 * Math.log10(Math.max(1e-30, prW) * 1000)
    const extraNoise = Math.pow(10, noise0to10 / 10)
    const snrLin = (prW / (K_B * tempK * bandwidthHz * noiseFigureLinear)) / extraNoise
    const snrDb = 10 * Math.log10(Math.max(1e-30, snrLin))
    const delayMs = rfDelayMs(d, sigma, epsR, fHz)
    const bitRate = PCM_CHANNEL_BIT_RATE
    const ebn0Lin = snrLin * (bandwidthHz / bitRate)
    const berTheory = clamp(berBpskCoherent(ebn0Lin), 1e-9, 0.5)

    const sampleRate = CHANNEL_SAMPLE_RATE
    const spb = Math.round(sampleRate / bitRate)
    const total = previewBits.length * spb
    const bitWave = bitsToWave(previewBits, spb)
    const mod = bitWave.slice(0) // BPSK baseband +/-1
    const tx = new Float32Array(total); for(let i=0;i<total;i++) tx[i]=mod[i]*Math.sqrt(Math.max(0.001,powerW))
    const amp = Math.sqrt(Math.max(1e-30, prW))
    const afterLoss = new Float32Array(total); for(let i=0;i<total;i++) afterLoss[i]=tx[i]*(amp/Math.max(1e-9,Math.sqrt(Math.max(0.001,powerW))))
    const afterMp = afterLoss.slice(0)
    const afterDop = afterLoss.slice(0)
    // noise from SNR
    const sigPow = afterDop.reduce((a,v)=>a+v*v,0)/total
    const noisePow = sigPow * spb / Math.max(1e-9, 2 * ebn0Lin)
    const noiseStd = Math.sqrt(noisePow)
    const rng = makePrng(202)
    const afterNoise = new Float32Array(total); for(let i=0;i<total;i++) afterNoise[i]=afterDop[i]+noiseStd*randn(rng)
    const sensor = afterNoise.slice(0)
    const filt = sensor.slice(0)
    const sync = filt.slice(0)
    const receivedBits = demodulateBpsk(commBits, amp, noiseStd, spb, 202)
    const err = countBitErrors(commBits, receivedBits)
    const recoveredWave = bitsToWave(receivedBits.subarray(0, previewBits.length), spb)
    const recoveredAudio = pcmBitsToFloat(receivedBits)

    meta.sigma=sigma; meta.epsR=epsR; meta.fHz=fHz; meta.bandwidthHz=bandwidthHz; meta.gainLinear=gainLinear; meta.referenceDistanceM=1; meta.noiseFigureDb=10; meta.alphaNpPerM=alpha; meta.alphaDbPerM=alpha*20*Math.log10(Math.E); meta.prW=prW; meta.bitRate=bitRate
    const readout: Readout = { receivedDbm, snrDb, delayMs, ber: nBits > 0 ? err / nBits : 0, berTheory }

    return {
      readout,
      tx: {
        msg: { input: normalize(msg), output: normalize(msg), sampleRate: PCM_SAMPLE_RATE, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
        samp:{ input: normalize(msg), output: normalize(sampled), sampleRate: PCM_SAMPLE_RATE, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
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
        eq:    { input: normalize(sync), output: normalize(sync), sampleRate, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
        demod: { input: normalize(sync), output: normalize(recoveredWave), sampleRate, labelX:'Time (s)', labelY:'Level', domain:'time' },
        dec:   { input: normalize(recoveredWave), output: normalize(recoveredAudio), sampleRate: PCM_SAMPLE_RATE, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
        audio: { input: normalize(recoveredAudio), output: normalize(recoveredAudio), sampleRate: PCM_SAMPLE_RATE, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
      },
      originalAudio: originalPlayback.audio,
      receivedAudio: normalize(rawPreviewAudio(afterNoise, sampleRate)),
      recoveredAudio: normalize(recoveredAudio),
      audioSampleRate: PCM_SAMPLE_RATE,
      originalSampleRate: originalPlayback.sampleRate,
      airtimeSeconds: nBits/bitRate,
      airtimeNote: `${pcmSummary(payloadDurationSec, nBits)} RF link rate: ${bitRate.toLocaleString()} bit/s; airtime: ${(nBits / bitRate).toFixed(3)} s. Waveform plots show the first ${previewBits.length.toLocaleString()} bits.`,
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

  // The full PCM stream fits the modeled 1 Mbit/s optical link. Only plot arrays
  // are limited to a prefix; the complete payload is demodulated below.
  const realBitRate = 1000000
  const bitRate = realBitRate
  const sampleRate = bitRate * 5
  const spb = Math.round(sampleRate/bitRate)
  const total = previewBits.length * spb
  const bitWave = bitsToUnipolar(previewBits, spb)
  const mod = bitWave.slice(0) // OOK intensity
  const tx = new Float32Array(total); for(let i=0;i<total;i++) tx[i]=mod[i]*Math.max(0.1,powerW)
  // OOK samples represent optical intensity, so apply the received-power ratio directly.
  const refPr = opticalReceivedPowerW({ ptW: Math.max(0.1,powerW), etaT:0.9, etaR:0.9, apertureAreaM2:Math.PI*Math.pow(0.025,2), distanceM:1, fullBeamAngleDeg:10, cosPsi:1, cPerM })
  const ampScale = prW / Math.max(1e-30, refPr)
  const afterLoss = new Float32Array(total); for(let i=0;i<total;i++) afterLoss[i]=tx[i]*ampScale
  const afterMp = afterLoss.slice(0) // minimal multipath for optical
  const afterDop = afterLoss.slice(0)
  // Use the received optical on-level and link SNR to set sample noise.
  const noiseStd = Math.max(0.1,powerW) * ampScale * Math.sqrt(spb / Math.max(1e-9, snrLin))
  const rng = makePrng(303)
  const afterNoise = new Float32Array(total); for(let i=0;i<total;i++) afterNoise[i]=afterDop[i]+noiseStd*randn(rng)
  const sensor = afterNoise.slice(0)
  const filt = sensor.slice(0)
  const sync = filt.slice(0)
  // threshold at half of received on-level
  const onLevel = Math.max(0.1,powerW) * ampScale
  const receivedBits = demodulateOok(commBits, onLevel, noiseStd, spb, 303)
  const err = countBitErrors(commBits, receivedBits)
  const recoveredWave = bitsToUnipolar(receivedBits.subarray(0, previewBits.length), spb)
  const recoveredAudio = pcmBitsToFloat(receivedBits)

  meta.cPerM=cPerM; meta.prW=prW; meta.responsivity=0.4; meta.pbg=pbg; meta.fullBeamDeg=10; meta.apertureM=0.05; meta.bitRate=bitRate
  const readout: Readout = { receivedDbm, snrDb, delayMs, ber: nBits > 0 ? err / nBits : 0, berTheory }

  return {
    readout,
    tx: {
      msg: { input: normalize(msg), output: normalize(msg), sampleRate: PCM_SAMPLE_RATE, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
      samp:{ input: normalize(msg), output: normalize(sampled), sampleRate: PCM_SAMPLE_RATE, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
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
      eq:    { input: normalize(sync), output: normalize(sync), sampleRate, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
      demod: { input: normalize(sync), output: normalize(recoveredWave), sampleRate, labelX:'Time (s)', labelY:'Level', domain:'time' },
      dec:   { input: normalize(recoveredWave), output: normalize(recoveredAudio), sampleRate: PCM_SAMPLE_RATE, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
      audio: { input: normalize(recoveredAudio), output: normalize(recoveredAudio), sampleRate: PCM_SAMPLE_RATE, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
    },
    originalAudio: originalPlayback.audio,
    receivedAudio: normalize(rawPreviewAudio(afterNoise, sampleRate)),
    recoveredAudio: normalize(recoveredAudio),
    audioSampleRate: PCM_SAMPLE_RATE,
    originalSampleRate: originalPlayback.sampleRate,
    airtimeSeconds: nBits/realBitRate,
    airtimeNote: `${pcmSummary(payloadDurationSec, nBits)} Optical link rate: ${realBitRate.toLocaleString()} bit/s; airtime: ${(nBits / realBitRate).toFixed(3)} s. Waveform plots show the first ${previewBits.length.toLocaleString()} bits.`,
    meta,
  }
}
