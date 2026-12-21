import { transmissionLossDb, sourceLevelDb, noiseLevelDb, acousticSnrDb, medwinSoundSpeedMps, acousticDelayMs, thorpAlphaDbPerKm } from './acoustic'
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

function take(x: Float32Array, n: number): Float32Array {
  if (x.length <= n) return x
  return x.slice(0, n)
}

function spectrumDb(signal: Float32Array, sampleRate: number, maxBins = 256): { freq: Float32Array; mag: Float32Array } {
  // Simple DFT magnitude for a small window (real input). Enough for teaching plots.
  const N = Math.min(signal.length, 512)
  const start = Math.max(0, Math.floor((signal.length - N) / 2))
  const bins = Math.min(maxBins, Math.floor(N / 2))
  const freq = new Float32Array(bins)
  const mag = new Float32Array(bins)
  for (let k = 0; k < bins; k++) {
    let re = 0
    let im = 0
    for (let n = 0; n < N; n++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / (N - 1)) // Hann
      const s = signal[start + n] * w
      const a = (2 * Math.PI * k * n) / N
      re += s * Math.cos(a)
      im -= s * Math.sin(a)
    }
    const m = Math.sqrt(re * re + im * im) / N
    mag[k] = 20 * Math.log10(m + 1e-12)
    freq[k] = (k * sampleRate) / N
  }
  // normalize to 0 dB max
  let max = -1e9
  for (let i = 0; i < bins; i++) max = Math.max(max, mag[i])
  for (let i = 0; i < bins; i++) mag[i] = mag[i] - max
  return { freq, mag }
}

function makeSpectrumSeries(input: Float32Array, output: Float32Array, sampleRate: number): BlockSeries {
  const si = spectrumDb(input, sampleRate)
  const so = spectrumDb(output, sampleRate)
  // pack as [freqNormalized0..1, mag] by interleaving in a simple way: store mag in output/input and freq in label via meta; renderer will use sampleRate.
  // Instead return mag arrays and encode freq as index via sampleRate in a custom field.
  // We'll store freq in input? easier: create a special series with freq mapped to x by renderer.
  // Hack-free: put freq in the first array as "input" and magIn as? no.
  // We'll just return time-domain arrays and let renderer compute spectrum. That keeps BlockSeries simple.
  return { input, output, sampleRate, labelX: 'Frequency (Hz)', labelY: 'Magnitude (dB)', domain: 'spectrum' }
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
  distanceM: number
  powerW: number
  noise0to10: number
  water: 'Clear' | 'Coastal' | 'Turbid'
  speedMps: number
}): LinkResult {
  const { channel, distanceM, powerW, noise0to10, water, speedMps } = params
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
    const nBits = 96
    const bits = makeBits(nBits, 11)
    const total = nBits * spb
    // message: simple synthetic "audio-like" waveform (sum of tones) sampled
    const msg = new Float32Array(total)
    for (let i = 0; i < total; i++) {
      const t = i / sampleRate
      msg[i] = 0.55 * Math.sin(2 * Math.PI * 220 * t) + 0.3 * Math.sin(2 * Math.PI * 440 * t) + 0.15 * Math.sin(2 * Math.PI * 880 * t)
    }
    // sampled/quantized (8-bit)
    const sampled = new Float32Array(total)
    const levels = 255
    for (let i = 0; i < total; i++) {
      const q = Math.round(((msg[i] + 1) / 2) * levels)
      sampled[i] = (q / levels) * 2 - 1
    }
    // bits waveform (use actual bits derived from sampled for consistency in display)
    const bitsFromSample: number[] = []
    for (let i = 0; i < nBits; i++) {
      // derive bit from sample sign/level for a simple visual mapping
      bitsFromSample.push(sampled[i * spb + Math.floor(spb / 2)] > 0 ? 1 : 0)
    }
    // use fixed random bits for comms (clearer)
    const commBits = bits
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
    // recovered audio: simple tone gated by recovered bits
    const recoveredAudio = new Float32Array(total)
    for (let i = 0; i < nBits; i++) { const v = recovered[i] ? 1 : 0; for (let j = 0; j < spb; j++) { const idx=i*spb+j; recoveredAudio[idx] = v * Math.sin(2*Math.PI*330*(idx/sampleRate)) * 0.4 } }
    const originalAudio = new Float32Array(total)
    for (let i = 0; i < total; i++) originalAudio[i] = msg[i] * 0.5

    meta.sl = sl; meta.tl = tl; meta.nl = nl; meta.fkHz = fkHz; meta.bandwidthHz = bandwidthHz; meta.cSound = cSound; meta.f0 = f0; meta.f1 = f1; meta.windMs = windMs
    meta.delayMs = delayMs

    const readout: Readout = { receivedDbm, snrDb, delayMs, ber: clamp(Math.max(berSim, berTheory * 0.5), 1e-9, 0.5), berTheory }
    // prefer simulated BER when meaningful, else theory
    readout.ber = clamp(berSim > 0 ? berSim : berTheory, 1e-9, 0.5)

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
      originalAudio,
      receivedAudio: normalize(afterNoise),
      recoveredAudio: normalize(recoveredAudio),
      audioSampleRate: sampleRate,
      airtimeSeconds: nBits / bitRate,
      airtimeNote: `Simulated ${nBits} bits at ${bitRate} bit/s. Full airtime for this segment: ${(nBits/bitRate).toFixed(3)} s.`,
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
    const nBits = 96
    const commBits = makeBits(nBits, 22)
    const total = nBits * spb
    const msg = new Float32Array(total)
    for (let i=0;i<total;i++){ const t=i/sampleRate; msg[i]=0.6*Math.sin(2*Math.PI*180*t)+0.25*Math.sin(2*Math.PI*360*t) }
    const sampled = msg.slice(0)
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
    for (let i=0;i<nBits;i++){ const v=recovered[i]?1:0; for(let j=0;j<spb;j++){ const idx=i*spb+j; recoveredAudio[idx]=v*Math.sin(2*Math.PI*330*(idx/sampleRate))*0.4 } }

    meta.sigma=sigma; meta.epsR=epsR; meta.fHz=fHz; meta.bandwidthHz=bandwidthHz; meta.gainLinear=gainLinear; meta.noiseFigureDb=10; meta.alphaNpPerM=alpha; meta.alphaDbPerM=alpha*20*Math.log10(Math.E); meta.prW=prW
    const readout: Readout = { receivedDbm, snrDb, delayMs, ber: clamp(err>0?err/nBits:berTheory,1e-9,0.5), berTheory }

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
      originalAudio: normalize(msg),
      receivedAudio: normalize(afterNoise),
      recoveredAudio: normalize(recoveredAudio),
      audioSampleRate: sampleRate,
      airtimeSeconds: nBits/bitRate,
      airtimeNote: `Simulated ${nBits} bits at ${bitRate} bit/s. Full airtime for this segment: ${(nBits/bitRate).toFixed(3)} s.`,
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
  const nBits = 96
  const commBits = makeBits(nBits, 33)
  const total = nBits * spb
  const msg = new Float32Array(total)
  for (let i=0;i<total;i++){ const t=i/sampleRate; msg[i]=0.5*Math.sin(2*Math.PI*220*t)+0.2*Math.sin(2*Math.PI*660*t) }
  const sampled = msg.slice(0)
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
  for (let i=0;i<nBits;i++){ const v=recovered[i]?1:0; for(let j=0;j<spb;j++){ const idx=i*spb+j; recoveredAudio[idx]=v*Math.sin(2*Math.PI*330*(idx/sampleRate))*0.4 } }

  meta.cPerM=cPerM; meta.prW=prW; meta.responsivity=0.4; meta.pbg=pbg; meta.fullBeamDeg=10; meta.apertureM=0.05
  const readout: Readout = { receivedDbm, snrDb, delayMs, ber: clamp(err>0?err/nBits:berTheory,1e-9,0.5), berTheory }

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
    originalAudio: normalize(msg),
    receivedAudio: normalize(afterNoise),
    recoveredAudio: normalize(recoveredAudio),
    audioSampleRate: sampleRate,
    airtimeSeconds: nBits/realBitRate,
    airtimeNote: `Simulated ${nBits} bits at a visual rate of ${bitRate} bit/s. Full airtime at ${realBitRate.toLocaleString()} bit/s: ${(nBits/realBitRate).toExponential(2)} s.`,
    meta,
  }
}
