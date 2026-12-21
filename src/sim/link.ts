import { transmissionLossDb, sourceLevelDb, noiseLevelDb, acousticSnrDb, mackenzieSoundSpeedMps, acousticDelayMs } from './acoustic'
import { rfAlphaNpPerM, rfReceivedPowerW, rfDelayMs } from './rf'
import { opticalReceivedPowerW, opticalSnrDb, opticalDelayMs, BEAM_ATTENUATION_PER_M } from './optical'
import { berBfskNoncoherent, berBpskCoherent, berOok } from './comm'
import {
  CODEC2_BIT_RATE_3200,
  CODEC2_BYTES_PER_FRAME_3200,
  CODEC2_FRAME_MS_3200,
  CODEC2_SAMPLES_PER_FRAME_3200,
  CODEC2_SAMPLE_RATE,
  bitsToBytes,
  bytesToBits,
  decodeSpeech3200,
} from './codec2'
import type { SpeechPayload } from './codec2'
import type { Codec2Module } from 'arkszept-js-media/src/arkszept_codec2.js'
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

function normalize(x: Float32Array): Float32Array {
  let max = 1e-9
  for (let i = 0; i < x.length; i++) max = Math.max(max, Math.abs(x[i]))
  const out = new Float32Array(x.length)
  for (let i = 0; i < x.length; i++) out[i] = x[i] / max
  return out
}

function pcm16ToFloat(samples: Int16Array): Float32Array {
  const out = new Float32Array(samples.length)
  for (let i = 0; i < samples.length; i++) out[i] = samples[i] / 32768
  return out
}

function codecSummary(frameCount: number, bitCount: number): string {
  return `Codec2 3200: ${frameCount} speech frames at ${CODEC2_FRAME_MS_3200} ms each (${bitCount} transmitted bits, ${CODEC2_BIT_RATE_3200} bit/s codec and transport rate).`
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

export function computeLink(params: {
  channel: Channel
  codec2: Codec2Module
  speechPayload: SpeechPayload
  distanceM: number
  powerW: number
  noise0to10: number
  water: 'Clear' | 'Coastal' | 'Turbid'
  speedMps: number
  messageSamples?: Float32Array
  messageSampleRate?: number
  messageName?: string
}): LinkResult {
  const { channel, codec2, speechPayload, distanceM, powerW, noise0to10, water, speedMps, messageSamples, messageSampleRate } = params
  const d = Math.max(1, distanceM)
  const meta: Record<string, string | number> = { distanceM: d, powerW, noise0to10, water, speedMps }
  const sourceSamples = messageSamples && messageSamples.length > 0 && messageSampleRate && messageSampleRate > 0
    ? messageSamples
    : makeMessageWave(57600, 48000)
  const sourceSampleRate = messageSampleRate && messageSampleRate > 0 ? messageSampleRate : 48000
  const msg = speechPayload.input
  const sampled = speechPayload.decoded
  const commBits = bytesToBits(speechPayload.encoded)
  const nBits = commBits.length
  const originalPlayback = prepareOriginalPlayback(messageSamples, messageSampleRate, msg, CODEC2_SAMPLE_RATE)
  const frameCount = speechPayload.frameCount
  const sourceDurationSec = sourceSamples.length / sourceSampleRate
  meta.codec = 'Codec2 3200'
  meta.codecSampleRate = CODEC2_SAMPLE_RATE
  meta.codecFrames = frameCount
  meta.codecFrameMs = CODEC2_FRAME_MS_3200
  meta.codecFrameSamples = CODEC2_SAMPLES_PER_FRAME_3200
  meta.codecBytesPerFrame = CODEC2_BYTES_PER_FRAME_3200
  meta.codecBitRate = CODEC2_BIT_RATE_3200
  meta.codecTransportBitRate = CODEC2_BYTES_PER_FRAME_3200 * 8 * 1000 / CODEC2_FRAME_MS_3200
  meta.sourceDurationSec = sourceDurationSec

  if (channel === 'Acoustic') {
    const fkHz = 12
    const bandwidthHz = 8000
    const bitRate = 4000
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

    // signal
    const sampleRate = 48000
    const spb = Math.round(sampleRate / bitRate)
    const total = nBits * spb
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
    const noisePow = signalPow / Math.max(1e-9, snrLin)
    const noiseStd = Math.sqrt(noisePow)
    const rng = makePrng(101)
    const afterNoise = new Float32Array(total)
    for (let n = 0; n < total; n++) afterNoise[n] = afterDop[n] + noiseStd * randn(rng)

    // rx sensor (same signal)
    const sensor = afterNoise.slice(0)
    // filter: band-pass around the BFSK tones (10-14 kHz), as the block equation states.
    // A short boxcar here tilts the two tones by ~10 dB and biases the energy detector.
    const filt = bandpassFir(sensor, sampleRate, f0 - 1000, f1 + 1000)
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
    // demod noncoherent
    const recovered: number[] = []
    for (let i = 0; i < nBits; i++) {
      let e0c = 0, e1c = 0, e0s = 0, e1s = 0
      for (let j = 0; j < spb; j++) { const idx = i * spb + j; const t = idx / sampleRate; const sv = equalized[idx]; e0c += sv * Math.cos(2*Math.PI*f0*t); e1c += sv * Math.cos(2*Math.PI*f1*t); e0s += sv * Math.sin(2*Math.PI*f0*t); e1s += sv * Math.sin(2*Math.PI*f1*t) }
      recovered.push((e1c*e1c+e1s*e1s) >= (e0c*e0c+e0s*e0s) ? 1 : 0)
    }
    let err = 0; for (let i = 0; i < nBits; i++) if (recovered[i] !== commBits[i]) err++
    const berSim = err / nBits
    const recoveredWave = bitsToWave(recovered, spb)
    const recoveredAudio = pcm16ToFloat(decodeSpeech3200(codec2, bitsToBytes(recovered)))

    meta.sl = sl; meta.tl = tl; meta.nl = nl; meta.fkHz = fkHz; meta.bandwidthHz = bandwidthHz; meta.cSound = cSound; meta.f0 = f0; meta.f1 = f1; meta.windMs = windMs
    meta.echoDelay1Samples = delays[1]; meta.echoDelay2Samples = delays[2]; meta.echoGain1 = gains[1]; meta.echoGain2 = gains[2]
    meta.delayMs = delayMs

    const readout: Readout = { receivedDbm, snrDb, delayMs, ber: clamp(Math.max(berSim, berTheory * 0.5), 1e-9, 0.5), berTheory }
    // prefer simulated BER when meaningful, else theory
    readout.ber = clamp(berSim > 0 ? berSim : berTheory, 1e-9, 0.5)

    return {
      readout,
      tx: {
        msg: { input: normalize(msg), output: normalize(msg), sampleRate: CODEC2_SAMPLE_RATE, labelX: 'Time (s)', labelY: 'Amplitude', domain: 'time' },
        samp: { input: normalize(msg), output: normalize(sampled), sampleRate: CODEC2_SAMPLE_RATE, labelX: 'Time (s)', labelY: 'Amplitude', domain: 'time' },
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
        dec:   { input: normalize(recoveredWave), output: normalize(recoveredAudio), sampleRate: CODEC2_SAMPLE_RATE, labelX: 'Time (s)', labelY: 'Amplitude', domain: 'time' },
        audio: { input: normalize(recoveredAudio), output: normalize(recoveredAudio), sampleRate: CODEC2_SAMPLE_RATE, labelX: 'Time (s)', labelY: 'Amplitude', domain: 'time' },
      },
      originalAudio: originalPlayback.audio,
      receivedAudio: normalize(afterNoise),
      recoveredAudio: normalize(recoveredAudio),
      audioSampleRate: CODEC2_SAMPLE_RATE,
      originalSampleRate: originalPlayback.sampleRate,
      airtimeSeconds: nBits / bitRate,
      airtimeNote: `${codecSummary(frameCount, nBits)} Acoustic symbols are simulated at ${bitRate} bit/s; airtime: ${(nBits/bitRate).toFixed(3)} s.`,
      meta,
    }
  }

  // RF / Laser simplified but consistent real-signal paths
  if (channel === 'RF') {
    const sigma = 4
    const epsR = 80
    const fHz = 10000
    const bandwidthHz = 4000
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
    const bitRate = 4000
    const ebn0Lin = snrLin * (bandwidthHz / bitRate)
    const berTheory = clamp(berBpskCoherent(ebn0Lin), 1e-9, 0.5)

    const sampleRate = 64000
    const spb = Math.round(sampleRate / bitRate)
    const total = nBits * spb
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
    const recoveredAudio = pcm16ToFloat(decodeSpeech3200(codec2, bitsToBytes(recovered)))

    meta.sigma=sigma; meta.epsR=epsR; meta.fHz=fHz; meta.bandwidthHz=bandwidthHz; meta.gainLinear=gainLinear; meta.referenceDistanceM=1; meta.noiseFigureDb=10; meta.alphaNpPerM=alpha; meta.alphaDbPerM=alpha*20*Math.log10(Math.E); meta.prW=prW
    const readout: Readout = { receivedDbm, snrDb, delayMs, ber: clamp(err>0?err/nBits:berTheory,1e-9,0.5), berTheory }

    return {
      readout,
      tx: {
        msg: { input: normalize(msg), output: normalize(msg), sampleRate: CODEC2_SAMPLE_RATE, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
        samp:{ input: normalize(msg), output: normalize(sampled), sampleRate: CODEC2_SAMPLE_RATE, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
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
        dec:   { input: normalize(recoveredWave), output: normalize(recoveredAudio), sampleRate: CODEC2_SAMPLE_RATE, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
        audio: { input: normalize(recoveredAudio), output: normalize(recoveredAudio), sampleRate: CODEC2_SAMPLE_RATE, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
      },
      originalAudio: originalPlayback.audio,
      receivedAudio: normalize(afterNoise),
      recoveredAudio: normalize(recoveredAudio),
      audioSampleRate: CODEC2_SAMPLE_RATE,
      originalSampleRate: originalPlayback.sampleRate,
      airtimeSeconds: nBits/bitRate,
      airtimeNote: `${codecSummary(frameCount, nBits)} RF symbols are simulated at ${bitRate} bit/s; airtime: ${(nBits/bitRate).toFixed(3)} s.`,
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
  const bitRate = 4000
  const sampleRate = 48000
  const spb = Math.round(sampleRate/bitRate)
  const total = nBits * spb
  const bitWave = bitsToUnipolar(commBits, spb)
  const mod = bitWave.slice(0) // OOK intensity
  const tx = new Float32Array(total); for(let i=0;i<total;i++) tx[i]=mod[i]*Math.max(0.1,powerW)
  // OOK samples represent optical intensity, so apply the received-power ratio directly.
  const refPr = opticalReceivedPowerW({ ptW: Math.max(0.1,powerW), etaT:0.9, etaR:0.9, apertureAreaM2:Math.PI*Math.pow(0.025,2), distanceM:1, fullBeamAngleDeg:10, cosPsi:1, cPerM })
  const ampScale = prW / Math.max(1e-30, refPr)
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
  const recoveredAudio = pcm16ToFloat(decodeSpeech3200(codec2, bitsToBytes(recovered)))

  meta.cPerM=cPerM; meta.prW=prW; meta.responsivity=0.4; meta.pbg=pbg; meta.fullBeamDeg=10; meta.apertureM=0.05
  const readout: Readout = { receivedDbm, snrDb, delayMs, ber: clamp(err>0?err/nBits:berTheory,1e-9,0.5), berTheory }

  return {
    readout,
    tx: {
      msg: { input: normalize(msg), output: normalize(msg), sampleRate: CODEC2_SAMPLE_RATE, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
      samp:{ input: normalize(msg), output: normalize(sampled), sampleRate: CODEC2_SAMPLE_RATE, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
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
      dec:   { input: normalize(recoveredWave), output: normalize(recoveredAudio), sampleRate: CODEC2_SAMPLE_RATE, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
      audio: { input: normalize(recoveredAudio), output: normalize(recoveredAudio), sampleRate: CODEC2_SAMPLE_RATE, labelX:'Time (s)', labelY:'Amplitude', domain:'time' },
    },
    originalAudio: originalPlayback.audio,
    receivedAudio: normalize(afterNoise),
    recoveredAudio: normalize(recoveredAudio),
    audioSampleRate: CODEC2_SAMPLE_RATE,
    originalSampleRate: originalPlayback.sampleRate,
    airtimeSeconds: nBits/realBitRate,
    airtimeNote: `${codecSummary(frameCount, nBits)} Visual symbols are simulated at ${bitRate} bit/s; optical airtime at ${realBitRate.toLocaleString()} bit/s: ${(nBits/realBitRate).toExponential(2)} s.`,
    meta,
  }
}
