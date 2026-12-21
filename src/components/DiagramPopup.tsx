import { useEffect, useMemo, useRef, useState } from 'react'
import { X, ChevronLeft, ChevronRight, Play, Square } from 'lucide-react'
import katex from 'katex'
import type { LinkResult } from '../sim/link'

export type PopupKind = 'tx' | 'water' | 'rx'
export type Channel = 'Acoustic' | 'RF' | 'Laser'

type Tab = 'time' | 'spectrum' | 'constellation' | 'eye'

type BlockDef = {
  id: string
  label: string
  sub?: string
  what: string
  why: string
  equation: string
  equationWithValues: (link: LinkResult, channel: Channel) => string
  tabs: Tab[]
}

function clamp(n: number, a: number, b: number) { return Math.max(a, Math.min(b, n)) }

function fmt(n: number, digits = 3): string {
  if (!isFinite(n)) return '—'
  const a = Math.abs(n)
  if (a !== 0 && (a >= 10000 || a < 0.01)) return n.toExponential(2)
  return n.toFixed(digits)
}

function getBlocks(kind: PopupKind, channel: Channel): BlockDef[] {
  if (kind === 'tx') {
    const mod: BlockDef =
      channel === 'Acoustic'
        ? { id: 'mod', label: 'Modulator', sub: 'BFSK', what: 'Maps each bit to one of two tones spaced by 1/Tb.', why: 'BFSK is modeled around a 1 MHz acoustic carrier to provide the bandwidth required by uncompressed PCM.', equation: 's(t)=A\\cos(2\\pi f_i t),\\quad i\\in\\{0,1\\}', equationWithValues: (l) => `s(t)=A\\cos(2\\pi\\cdot ${fmt(Number(l.meta.f0)||616000,0)}\\,t)\\ \\text{(bit 0)},\\; A\\cos(2\\pi\\cdot ${fmt(Number(l.meta.f1)||1384000,0)}\\,t)\\ \\text{(bit 1)}`, tabs: ['time', 'spectrum'] }
        : channel === 'RF'
        ? { id: 'mod', label: 'Modulator', sub: 'BPSK (baseband)', what: 'Maps each bit to a positive or negative real-equivalent baseband level.', why: 'BPSK gives the best noise tolerance for a simple coherent RF link.', equation: 's_b=A(2b-1),\\quad b\\in\\{0,1\\}', equationWithValues: () => `s_b=A(2b-1),\\; A=1\\ \\text{(normalized baseband)}`, tabs: ['time', 'constellation'] }
        : { id: 'mod', label: 'Modulator', sub: 'OOK', what: 'Encodes each bit as light-on or light-off intensity.', why: 'Intensity modulation matches how LEDs/lasers are driven at baseband.', equation: 'x(t)=P_t\\,m(t),\\quad m(t)\\in\\{0,1\\}', equationWithValues: (l) => `x(t)=${fmt(Number(l.meta.powerW)||6,2)}\\,\\mathrm{W}\\cdot m(t),\\; m(t)\\in\\{0,1\\}`, tabs: ['time', 'eye'] }
    const trans: BlockDef =
      channel === 'Acoustic'
        ? { id: 'txd', label: 'Transducer', sub: 'projector', what: 'Converts the electrical waveform into pressure waves in water.', why: 'An acoustic projector couples electrical energy into the underwater channel.', equation: 'SL = 170.8 + 10\\log_{10}(P_{acoustic}) + DI', equationWithValues: (l) => `SL = 170.8 + 10\\log_{10}(${fmt(Number(l.meta.powerW)||5,2)}) + 0 = ${fmt(Number(l.meta.sl)||170.8 + 10*Math.log10(Number(l.meta.powerW)||5),2)}\\ \\mathrm{dB\\ re\\ 1\\,\\mu Pa}`, tabs: ['time', 'spectrum'] }
        : channel === 'RF'
        ? { id: 'txd', label: 'Antenna', sub: 'loop', what: 'Radiates the electrical signal as an electromagnetic field in water.', why: 'The antenna launches the RF field, but seawater attenuates it heavily.', equation: 'P_r=P_tG\\left(\\frac{d_{ref}}{d}\\right)^2e^{-2\\alpha d}', equationWithValues: (l) => `P_r = ${fmt(Number(l.meta.powerW)||5,2)}\\cdot ${fmt(Number(l.meta.gainLinear)||0.001,3)}\\left(\\frac{1}{${fmt(Number(l.meta.distanceM)||92,1)}}\\right)^2 e^{-2\\cdot ${fmt(Number(l.meta.alphaNpPerM)||0.56,4)}\\cdot ${fmt(Number(l.meta.distanceM)||92,1)}} = ${fmt(Number(l.meta.prW)||0,4)}\\,\\mathrm{W}`, tabs: ['time'] }
        : { id: 'txd', label: 'Laser', sub: '532 nm', what: 'Converts the modulated signal into a narrow optical beam.', why: 'Green/blue light (≈532 nm) travels farthest in clear water.', equation: 'P_r = P_t\\,\\eta_t\\eta_r\\,G_{geom}\\,e^{-c d}', equationWithValues: (l) => `P_r = ${fmt(Number(l.meta.powerW)||6,2)}\\cdot 0.9\\cdot 0.9\\cdot G_{geom}\\cdot e^{-${fmt(Number(l.meta.cPerM)||0.151,3)}\\cdot ${fmt(Number(l.meta.distanceM)||92,1)}} = ${fmt(Number(l.meta.prW)||0,4)}\\,\\mathrm{W}`, tabs: ['time'] }
    return [
      { id: 'msg', label: 'Message', sub: 'mono audio', what: 'The selected or recorded mono audio is the source payload.', why: 'The transmitter preserves the source waveform through PCM resampling and quantization.', equation: 'm(t),\\; t\\in[0,T]', equationWithValues: (l) => `T=${fmt(Number(l.meta.sourceDurationSec) || 0,3)}\\,\\mathrm{s},\\; f_s=${fmt(Number(l.meta.sourceSampleRate) || 48000,0)}\\,\\mathrm{Hz}`, tabs: ['time', 'spectrum'] },
      { id: 'samp', label: 'PCM samples', sub: '16-bit / 48 kHz', what: 'Resamples mono audio to 48 kHz and quantizes each sample to signed 16-bit PCM.', why: 'There is no lossy speech codec; fidelity is limited mainly by PCM quantization and channel bit errors.', equation: 'x_q[n]=Q_{16}(m[n])', equationWithValues: (l) => `f_s=${fmt(Number(l.meta.audioSampleRate) || 48000,0)}\\,\\mathrm{Hz},\\; Q=${fmt(Number(l.meta.audioBitsPerSample) || 16,0)}\\,\\mathrm{bits/sample}`, tabs: ['time', 'spectrum'] },
      { id: 'bits', label: 'PCM bitstream', sub: 'uncompressed payload', what: 'Serializes every 16-bit audio sample directly for modulation.', why: 'The complete PCM payload passes through the channel and receiver demodulator; only the displayed waveform is capped for memory.', equation: 'N=16N_s,\\quad R=16f_s', equationWithValues: (l) => { const samples = Number(l.meta.pcmSamples) || 0; const bitCount = samples * 16; return `N=16\\cdot ${fmt(samples,0)}=${fmt(bitCount,0)}\\ \\text{bits},\\; R=${fmt(Number(l.meta.payloadBitRate) || 768000,0)}\\,\\mathrm{bit/s}` }, tabs: ['time'] },
      mod,
      trans,
    ]
  }

  if (kind === 'water') {
    return [
      { id: 'loss', label: 'Loss', sub: 'spreading + absorption', what: 'Reduces signal strength as it spreads out and is absorbed by water.', why: 'Distance and water properties set how much power reaches the receiver.', equation: channel === 'Acoustic' ? 'TL = 15\\log_{10}(d) + \\alpha d/1000' : channel === 'RF' ? 'L = (d_{ref}/d)^2e^{-2\\alpha d}' : 'L = e^{-c d}', equationWithValues: (l) => channel === 'Acoustic' ? `TL = 15\\log_{10}(${fmt(Number(l.meta.distanceM)||92,1)}) + ${fmt(Number(l.meta.tl)?((Number(l.meta.tl)-15*Math.log10(Number(l.meta.distanceM)||92)) / ((Number(l.meta.distanceM)||92)/1000)):1.2,4)}\\cdot ${fmt((Number(l.meta.distanceM)||92)/1000,4)} = ${fmt(Number(l.meta.tl)||0,2)}\\,\\mathrm{dB}` : channel === 'RF' ? `L = (1/${fmt(Number(l.meta.distanceM)||92,1)})^2e^{-2\\cdot ${fmt(Number(l.meta.alphaNpPerM)||0.56,4)}\\cdot ${fmt(Number(l.meta.distanceM)||92,1)}}` : `L = e^{-${fmt(Number(l.meta.cPerM)||0.151,3)}\\cdot ${fmt(Number(l.meta.distanceM)||92,1)}} = ${fmt(Math.exp(-(Number(l.meta.cPerM)||0.151)*(Number(l.meta.distanceM)||92)),4)}`, tabs: ['time'] },
      { id: 'multi', label: 'Multipath', sub: 'reflections', what: 'Adds delayed copies of the signal from surface and seabed reflections.', why: 'Multiple paths smear the waveform and can cancel or reinforce it.', equation: 'r(t)=\\sum_k a_k\\,s(t-\\tau_k)', equationWithValues: () => `r(t)=1.0\\,s(t)+0.35\\,s(t-2.1\\,\\mathrm{ms})+0.18\\,s(t-4.8\\,\\mathrm{ms})`, tabs: ['time'] },
      { id: 'dop', label: 'Doppler', sub: 'motion', what: channel === 'RF' ? 'The simplified RF path applies no Doppler shift.' : 'Shifts the signal frequency because the transmitter or receiver is moving.', why: channel === 'RF' ? 'The baseband RF waveform is passed through unchanged at this block.' : 'Motion changes the observed wave period, which can detune the demodulator.', equation: channel === 'RF' ? 'r[n]=s[n]' : 'f_r = f_c\\,(1 + v/u)', equationWithValues: (l) => { if (channel === 'RF') return `r[n]=s[n]\\ \\text{(no modeled Doppler)}`; if (channel === 'Laser') return `f_r = f_c(1+v/c_{water})\\ \\text{(negligible at optical baseband)}`; const u = Number(l.meta.cSound) || 1500; const v = Number(l.meta.speedMps) || 0.5; const fc = (Number(l.meta.fkHz) || 1000) * 1000; return `f_r = ${fmt(fc,0)}\\,(1 + ${fmt(v,2)}/${fmt(u,2)}) = ${fmt(fc*(1+v/u),2)}\\,\\mathrm{Hz}` }, tabs: ['time', 'spectrum'] },
      { id: 'noise', label: 'Noise', sub: 'ambient / thermal', what: 'Adds random disturbances from the environment and the electronics.', why: 'Noise limits how reliably the receiver can tell symbols apart.', equation: channel === 'Laser' ? 'i_n^2 = 2q(RP_r + RP_{bg}+I_{dark})B + 4kTB/R_L' : 'SNR = SL - TL - (NL + 10\\log_{10}B) + DI', equationWithValues: (l) => channel === 'Laser' ? `SNR = ${fmt(l.readout.snrDb,2)}\\,\\mathrm{dB}\\ \\text{(shot + thermal, }B=10\\,\\mathrm{MHz}\\text{)}` : channel==='Acoustic' ? `SNR = ${fmt(Number(l.meta.sl)||0,2)} - ${fmt(Number(l.meta.tl)||0,2)} - (${fmt(Number(l.meta.nl)||0,2)}) + 0 = ${fmt(l.readout.snrDb,2)}\\,\\mathrm{dB}` : `SNR = ${fmt(l.readout.snrDb,2)}\\,\\mathrm{dB}\\ \\text{(from }P_r/(kTBF)\\text{)}`, tabs: ['time', 'spectrum'] },
    ]
  }

  // rx
  const demod: BlockDef = channel === 'Acoustic'
    ? { id: 'demod', label: 'Demodulator', sub: 'noncoherent BFSK', what: 'Compares the squared in-phase and quadrature correlations at both tones.', why: 'The energy detector recovers orthogonal FSK without requiring carrier phase tracking.', equation: '\\hat b = \\arg\\max_i \\left|\\int r(t)e^{-j2\\pi f_i t}\\,dt\\right|^2', equationWithValues: (l) => `\\hat b = \\arg\\max_{f_0,f_1}\\ E(f_i),\\; f_0=${fmt(Number(l.meta.f0)||11800,0)}\\,\\mathrm{Hz},\\; f_1=${fmt(Number(l.meta.f1)||12200,0)}\\,\\mathrm{Hz}`, tabs: ['time', 'spectrum'] }
    : channel === 'RF'
    ? { id: 'demod', label: 'Demodulator', sub: 'baseband BPSK', what: 'Integrates each received symbol and decides by the sign of the result.', why: 'The matched symbol correlator is the coherent BPSK detector in complex baseband.', equation: 'z_k = \\int_{kT_b}^{(k+1)T_b} r(t)\\,dt,\\quad \\hat b_k=1\\ \\text{if}\\ z_k>0', equationWithValues: () => `z_k = \\sum_{n=kN}^{(k+1)N-1} r[n],\\; \\hat b_k=1\\ \\text{if}\\ z_k>0`, tabs: ['time', 'constellation'] }
    : { id: 'demod', label: 'Demodulator', sub: 'threshold / PPM', what: 'Compares received intensity to a threshold (OOK) or picks the largest slot (PPM).', why: 'A simple intensity decision recovers bits from the optical power signal.', equation: '\\hat b = 1\\ \\text{if}\\ r(kT) > \\gamma\\ \\text{else}\\ 0', equationWithValues: () => `\\hat b = 1\\ \\text{if}\\ \\bar r(kT) > P_{on}/2,\\ \\text{else}\\ 0`, tabs: ['time', 'eye'] }
  const sensor: BlockDef = channel === 'Acoustic'
    ? { id: 'sensor', label: 'Sensor', sub: 'hydrophone', what: 'Converts underwater pressure waves back into an electrical signal.', why: 'The hydrophone is the acoustic front-end that captures the arriving wave.', equation: 'v(t)=S\\,p(t)', equationWithValues: () => `v(t)=S\\,p(t),\\; S=-160\\,\\mathrm{dB\\ re\\ 1V/\\mu Pa\\ (ref)}`, tabs: ['time', 'spectrum'] }
    : channel === 'RF'
    ? { id: 'sensor', label: 'Sensor', sub: 'antenna', what: 'Picks up the electromagnetic field and turns it into a voltage.', why: 'The receive antenna couples the weakened field into the receiver chain.', equation: 'v(t)=G_r\\,E(t)', equationWithValues: () => `v(t)=G_r\\,E(t),\\; G_r\\ \\text{(receiver gain)}`, tabs: ['time', 'spectrum'] }
    : { id: 'sensor', label: 'Sensor', sub: 'photodiode', what: 'Converts incoming light power into an electrical current.', why: 'A photodiode translates optical intensity into a measurable signal.', equation: 'i(t)=R\\,P_r(t)', equationWithValues: (l) => `i(t)=0.4\\cdot ${fmt(Number(l.meta.prW)||0,4)}\\,\\mathrm{A\\ (peak\\ scale)}`, tabs: ['time'] }

  return [
    sensor,
    { id: 'filt', label: 'Filter', sub: 'band-pass', what: 'Keeps the frequency band of interest and rejects out-of-band noise.', why: 'Filtering improves SNR before synchronization and demodulation.', equation: 'y(t)=(r*h)(t)', equationWithValues: () => channel==='Acoustic' ? `y(t)=(r*h)(t),\\; \\text{passband }10\\text{–}14\\,\\mathrm{kHz}` : channel==='RF' ? `y(t)=(r*h)(t),\\; \\text{band-pass around }10\\,\\mathrm{kHz}` : `y(t)=(r*h)(t),\\; \\text{low-pass }B=10\\,\\mathrm{MHz}`, tabs: ['time', 'spectrum'] },
    { id: 'sync', label: 'Synchronize', sub: 'timing recovery', what: 'Aligns the receiver clock and compensates the modeled Doppler shift.', why: 'Correct timing ensures each symbol is evaluated at its transmitted boundary.', equation: '\\hat\\tau = \\arg\\max_\\tau \\left|\\int r(t)p(t-\\tau)dt\\right|', equationWithValues: () => `\\hat\\tau = \\arg\\max_\\tau |(r\\star p)(\\tau)|\\ \\text{(correlation peak)}`, tabs: ['time', 'eye'] },
    { id: 'eq', label: 'Equalizer', sub: channel === 'Acoustic' ? 'multipath cancellation' : 'channel bypass', what: channel === 'Acoustic' ? 'Removes the known delayed acoustic echoes before symbol decisions.' : 'No multipath equalization is applied in this simplified channel.', why: channel === 'Acoustic' ? 'The echo delays exceed one bit period; cancelling them prevents old bits from dominating the current symbol.' : 'The RF and optical models currently have no delayed multipath paths.', equation: 'x[n]=y[n]-\\sum_{k>0}a_kx[n-d_k]', equationWithValues: (l) => channel === 'Acoustic' ? `x[n]=y[n]-${fmt(Number(l.meta.echoGain1)||0.35,2)}x[n-${fmt(Number(l.meta.echoDelay1Samples)||101,0)}]-${fmt(Number(l.meta.echoGain2)||0.18,2)}x[n-${fmt(Number(l.meta.echoDelay2Samples)||230,0)}]` : 'x[n]=y[n]', tabs: ['time', 'spectrum'] },
    demod,
    { id: 'dec', label: 'PCM decoder', sub: '16-bit unpacking', what: 'Converts received 16-bit PCM samples back to audio after bit decisions.', why: 'With zero bit errors, decoding reproduces the quantized source waveform directly.', equation: '\\hat m[n]=Q_{16}^{-1}(\\hat b)', equationWithValues: (l) => `\\hat m[n]=Q_{16}^{-1}(\\hat b),\\; f_s=${fmt(Number(l.meta.audioSampleRate) || 48000,0)}\\,\\mathrm{Hz}`, tabs: ['time'] },
    { id: 'audio', label: 'Audio', sub: 'output', what: 'Plays the reconstructed PCM waveform through the speaker.', why: 'Compare the original recording with the audio recovered from the received bitstream.', equation: '\\hat m(t)=DAC(\\hat m[n])', equationWithValues: (l) => `\\hat m(t)=DAC(\\hat m[n]),\\; f_s=${fmt(Number(l.meta.audioSampleRate) || 48000,0)}\\,\\mathrm{Hz}`, tabs: ['time', 'spectrum'] },
  ]
}

function titleFor(kind: PopupKind) { return kind === 'tx' ? 'Transmitter' : kind === 'water' ? 'Underwater channel' : 'Receiver' }
function subtitleFor(kind: PopupKind) {
  if (kind === 'tx') return 'Tx ROV signal chain — click a block to inspect it'
  if (kind === 'water') return 'What happens to the signal in the water — click a block to inspect it'
  return 'Rx ROV recovery chain — click a block to inspect it'
}

function getSeries(link: LinkResult, kind: PopupKind, blockId: string) {
  const bucket = kind === 'tx' ? link.tx : kind === 'water' ? link.water : link.rx
  return bucket[blockId] || { input: new Float32Array(0), output: new Float32Array(0), sampleRate: 48000, labelX: 'Time (s)', labelY: 'Amplitude', domain: 'time' as const }
}

function downsample(arr: Float32Array, maxPoints: number): Float32Array {
  if (arr.length <= maxPoints) return arr
  const out = new Float32Array(maxPoints)
  const step = arr.length / maxPoints
  for (let i = 0; i < maxPoints; i++) {
    const start = Math.floor(i * step)
    const end = Math.min(arr.length, Math.floor((i + 1) * step))
    let min = Infinity, max = -Infinity
    for (let j = start; j < end; j++) { const v = arr[j]; if (v < min) min = v; if (v > max) max = v }
    out[i] = (i % 2 === 0) ? min : max
  }
  return out
}

function computeSpectrum(signal: Float32Array, sampleRate: number) {
  const N = Math.min(signal.length, 1024)
  const start = Math.max(0, Math.floor((signal.length - N) / 2))
  const bins = Math.floor(N / 2)
  const freq: number[] = []
  const mag: number[] = []
  let maxMag = -1e9
  for (let k = 0; k < bins; k++) {
    let re = 0, im = 0
    for (let n = 0; n < N; n++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / (N - 1))
      const s = signal[start + n] * w
      const a = (2 * Math.PI * k * n) / N
      re += s * Math.cos(a)
      im -= s * Math.sin(a)
    }
    const m = 20 * Math.log10(Math.sqrt(re * re + im * im) / N + 1e-12)
    freq.push((k * sampleRate) / N)
    mag.push(m)
    if (m > maxMag) maxMag = m
  }
  for (let i = 0; i < mag.length; i++) mag[i] = mag[i] - maxMag
  return { freq, mag }
}

function PlotCanvas({ input, output, sampleRate, tab, label }: { input: Float32Array; output: Float32Array; sampleRate: number; tab: Tab; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        const cr = e.contentRect
        setSize((prev) => (Math.abs(prev.w - cr.width) < 1 && Math.abs(prev.h - cr.height) < 1) ? prev : { w: cr.width, h: cr.height })
      }
    })
    ro.observe(canvas)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const dpr = window.devicePixelRatio || 1
    const cssW = canvas.clientWidth || 760
    const cssH = canvas.clientHeight || 340
    canvas.width = Math.floor(cssW * dpr)
    canvas.height = Math.floor(cssH * dpr)
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, cssW, cssH)

    const pad = { l: 58, r: 18, t: 22, b: 42 }
    const iw = cssW - pad.l - pad.r
    const ih = cssH - pad.t - pad.b
    ctx.fillStyle = '#F7FAFB'
    ctx.fillRect(0, 0, cssW, cssH)

    const drawGrid = (xLabel: string, yLabel: string, xTicks: string[], yTicks: string[]) => {
      ctx.strokeStyle = '#D5E3E7'
      ctx.lineWidth = 1
      for (let i = 0; i < 5; i++) { const y = pad.t + (i / 4) * ih; ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(pad.l + iw, y); ctx.stroke() }
      ctx.strokeStyle = '#E3ECEF'
      for (let i = 0; i < 7; i++) { const x = pad.l + (i / 6) * iw; ctx.beginPath(); ctx.moveTo(x, pad.t); ctx.lineTo(x, pad.t + ih); ctx.stroke() }
      ctx.strokeStyle = '#6A828C'
      ctx.beginPath(); ctx.moveTo(pad.l, pad.t); ctx.lineTo(pad.l, pad.t + ih); ctx.lineTo(pad.l + iw, pad.t + ih); ctx.stroke()
      ctx.fillStyle = '#5E7A86'
      ctx.font = '10px "IBM Plex Mono", monospace'
      ctx.textAlign = 'right'
      for (let i = 0; i < 5; i++) { const y = pad.t + (i / 4) * ih; ctx.fillText(yTicks[i] || '', pad.l - 8, y + 3) }
      ctx.textAlign = 'center'
      for (let i = 0; i < 7; i++) { const x = pad.l + (i / 6) * iw; ctx.fillText(xTicks[i] || '', x, pad.t + ih + 18) }
      ctx.fillStyle = '#3A5A66'
      ctx.font = '12px "IBM Plex Sans", sans-serif'
      ctx.textAlign = 'center'
      ctx.fillText(xLabel, pad.l + iw / 2, cssH - 6)
      ctx.save()
      ctx.translate(14, pad.t + ih / 2)
      ctx.rotate(-Math.PI / 2)
      ctx.textAlign = 'center'
      ctx.fillText(yLabel, 0, 0)
      ctx.restore()
    }

    const plotLine = (arr: Float32Array | number[], color: string, width: number, alpha: number, ymin: number, ymax: number, xmin = 0, xmax = arr.length - 1) => {
      const n = arr.length
      if (n < 2) return
      ctx.save()
      ctx.globalAlpha = alpha
      ctx.strokeStyle = color
      ctx.lineWidth = width
      ctx.beginPath()
      for (let i = 0; i < n; i++) {
        const t = n === 1 ? 0 : i / (n - 1)
        const x = pad.l + t * iw
        const v = (arr as any)[i] as number
        const yn = (v - ymin) / (ymax - ymin || 1)
        const y = pad.t + ih - yn * ih
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y)
      }
      ctx.stroke()
      ctx.restore()
    }

    if (tab === 'spectrum') {
      const si = computeSpectrum(input, sampleRate)
      const so = computeSpectrum(output, sampleRate)
      // limit to useful range
      const maxFreq = Math.min(sampleRate / 2, 20000)
      const limit = si.freq.findIndex((f) => f > maxFreq)
      const end = limit > 10 ? limit : si.freq.length
      const f = si.freq.slice(0, end)
      const mi = si.mag.slice(0, end)
      const mo = so.mag.slice(0, end)
      const xTicks = Array.from({ length: 7 }, (_, i) => fmt((maxFreq * i) / 6, 0))
      const yTicks = ['0', '-20', '-40', '-60', '-80']
      drawGrid('Frequency (Hz)', 'Magnitude (dB)', xTicks, yTicks)
      // map freq to 0..n-1 scale by plotting against index but we need x scaling by freq
      const drawSpec = (freqs: number[], mags: number[], color: string, width: number, alpha: number) => {
        if (freqs.length < 2) return
        ctx.save(); ctx.globalAlpha = alpha; ctx.strokeStyle = color; ctx.lineWidth = width; ctx.beginPath()
        for (let i = 0; i < freqs.length; i++) {
          const x = pad.l + (freqs[i] / maxFreq) * iw
          const v = mags[i]
          const yn = (v - (-80)) / (0 - (-80))
          const y = pad.t + ih - clamp(yn, 0, 1) * ih
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y)
        }
        ctx.stroke(); ctx.restore()
      }
      drawSpec(f, mi, '#8AA7B2', 1.5, 0.5)
      drawSpec(f, mo, '#1F6F86', 2.2, 1)
    } else if (tab === 'constellation') {
      const xTicks = ['-1.5', '-1', '-0.5', '0', '0.5', '1', '1.5']
      const yTicks = ['1.5', '0.75', '0', '-0.75', '-1.5']
      drawGrid('In-phase', 'Quadrature', xTicks, yTicks)
      const midX = pad.l + iw / 2
      const midY = pad.t + ih / 2
      ctx.strokeStyle = '#C2D5DB'; ctx.lineWidth = 1
      ctx.beginPath(); ctx.moveTo(pad.l, midY); ctx.lineTo(pad.l + iw, midY); ctx.stroke()
      ctx.beginPath(); ctx.moveTo(midX, pad.t); ctx.lineTo(midX, pad.t + ih); ctx.stroke()
      // take symbol samples (every spb-ish by looking at plateaus) - approximate by sampling evenly
      const n = Math.min(output.length, 4000)
      const step = Math.max(1, Math.floor(n / 200))
      ctx.fillStyle = '#1F6F86'
      for (let i = 0; i < n; i += step) {
        const v = output[i]
        const x = midX + clamp(v, -1.5, 1.5) * (iw / 3)
        const y = midY + ( (i%3===0?0.03:-0.02) * (ih/3) )
        ctx.globalAlpha = 0.65
        ctx.beginPath(); ctx.arc(x, y, 3.5, 0, Math.PI * 2); ctx.fill()
      }
      ctx.globalAlpha = 1
    } else if (tab === 'eye') {
      const xTicks = ['0', '0.2', '0.4', '0.6', '0.8', '1.0', '']
      const yTicks = ['1.0', '0.5', '0.0', '-0.5', '-1.0']
      drawGrid('Symbol time', 'Amplitude', xTicks, yTicks)
      // overlay segments
      const segLen = Math.max(8, Math.floor(output.length / 24))
      const traces = Math.min(24, Math.floor(output.length / segLen) - 1)
      ctx.strokeStyle = '#1F6F86'
      ctx.lineWidth = 1.2
      ctx.globalAlpha = 0.45
      for (let t = 0; t < traces; t++) {
        const start = t * segLen
        ctx.beginPath()
        for (let i = 0; i < segLen; i++) {
          const x = pad.l + (i / (segLen - 1)) * iw
          const v = output[start + i] ?? 0
          const y = pad.t + ih - ((clamp(v, -1.2, 1.2) + 1.2) / 2.4) * ih
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y)
        }
        ctx.stroke()
      }
      ctx.globalAlpha = 1
    } else {
      // time
      const n = Math.min(900, output.length)
      const outDs = downsample(output.length > n ? output.slice(0, n) : output, n)
      const inDs = downsample(input.length > n ? input.slice(0, n) : input, n)
      const durationMs = (outDs.length / sampleRate) * 1000
      const xTicks = Array.from({ length: 7 }, (_, i) => fmt((durationMs * i) / 6, 1))
      const yTicks = ['1.0', '0.5', '0.0', '-0.5', '-1.0']
      drawGrid('Time (ms)', 'Amplitude', xTicks, yTicks)
      plotLine(inDs, '#8AA7B2', 1.4, 0.45, -1.2, 1.2)
      plotLine(outDs, '#1F6F86', 2.1, 1, -1.2, 1.2)
    }

    // legend
    ctx.globalAlpha = 1
    const lx = cssW - pad.r - 160
    const ly = pad.t + 14
    if (tab === 'time' || tab === 'spectrum') {
      ctx.strokeStyle = '#8AA7B2'; ctx.lineWidth = 1.5; ctx.globalAlpha = 0.7
      ctx.beginPath(); ctx.moveTo(lx, ly); ctx.lineTo(lx + 18, ly); ctx.stroke()
      ctx.globalAlpha = 1; ctx.fillStyle = '#5E7A86'; ctx.font = '10px "IBM Plex Sans", sans-serif'; ctx.textAlign = 'left'
      ctx.fillText('Input', lx + 24, ly + 4)
      ctx.strokeStyle = '#1F6F86'; ctx.lineWidth = 2.2
      ctx.beginPath(); ctx.moveTo(lx, ly + 16); ctx.lineTo(lx + 18, ly + 16); ctx.stroke()
      ctx.fillStyle = '#3A5A66'; ctx.fillText('After this block', lx + 24, ly + 20)
    } else {
      ctx.fillStyle = '#3A5A66'; ctx.font = '10px "IBM Plex Sans", sans-serif'; ctx.textAlign = 'left'
      ctx.fillText('After this block', lx + 24, ly + 4)
      ctx.strokeStyle = '#1F6F86'; ctx.lineWidth = 2.2
      ctx.beginPath(); ctx.moveTo(lx, ly); ctx.lineTo(lx + 18, ly); ctx.stroke()
    }
  }, [input, output, sampleRate, tab, label, size.w, size.h])

  return <canvas ref={ref} className="plot-canvas" aria-label={`${label} ${tab} plot showing input and output signal`} role="img" />
}

function Eq({ tex }: { tex: string }) {
  const html = useMemo(() => {
    try {
      return katex.renderToString(tex, { throwOnError: false, displayMode: true, output: 'htmlAndMathml' })
    } catch {
      return null
    }
  }, [tex])
  if (!html) return <p className="equation mono">{tex}</p>
  return <div className="equation katex-eq" dangerouslySetInnerHTML={{ __html: html }} />
}

function audioBufferToWav(samples: Float32Array, sampleRate: number): Blob {
  // 16-bit PCM WAV
  const numChannels = 1
  const bitsPerSample = 16
  const blockAlign = (numChannels * bitsPerSample) / 8
  const byteRate = sampleRate * blockAlign
  const dataSize = samples.length * blockAlign
  const buffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(buffer)
  const writeString = (offset: number, str: string) => { for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i)) }
  writeString(0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeString(8, 'WAVE')
  writeString(12, 'fmt ')
  view.setUint32(16, 16, true) // PCM chunk size
  view.setUint16(20, 1, true) // PCM format
  view.setUint16(22, numChannels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, byteRate, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, bitsPerSample, true)
  writeString(36, 'data')
  view.setUint32(40, dataSize, true)
  let offset = 44
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true)
    offset += 2
  }
  return new Blob([buffer], { type: 'audio/wav' })
}

function playBuffer(samples: Float32Array, sampleRate: number, onEnd: () => void) {
  if (!samples || samples.length === 0) { onEnd(); return null }
  const AudioCtx = window.AudioContext || (window as any).webkitAudioContext

  // Prefer Web Audio for precise playback; fall back to <audio> element.
  if (AudioCtx) {
    try {
      const ctx = new AudioCtx()
      const buf = ctx.createBuffer(1, samples.length, sampleRate)
      const data = new Float32Array(samples.length)
      data.set(samples as any)
      buf.copyToChannel(data as any, 0)
      const src = ctx.createBufferSource()
      src.buffer = buf
      const gain = ctx.createGain()
      gain.gain.value = 0.95
      src.connect(gain)
      gain.connect(ctx.destination)

      let ended = false
      let stopped = false
      const finish = () => {
        if (ended) return
        ended = true
        try { ctx.close() } catch {}
        onEnd()
      }
      src.onended = finish
      const startPlayback = () => {
        if (stopped) { try { ctx.close() } catch {}; return }
        try {
          src.start(0)
        } catch (e) {
          console.error('Audio playback failed', e)
          finish()
        }
      }
      const p = ctx.state === 'suspended' ? ctx.resume() : Promise.resolve()
      p.then(startPlayback).catch((e) => { console.error('Audio resume failed', e); finish() })

      return {
        stop: () => {
          if (ended || stopped) return
          stopped = true
          ended = true
          try { src.onended = null; src.stop() } catch {}
          try { ctx.close() } catch {}
        },
      }
    } catch (e) {
      console.error('Web Audio unavailable, falling back to WAV', e)
      // fall through to WAV fallback
    }
  }

  try {
    const wav = audioBufferToWav(samples, sampleRate)
    const url = URL.createObjectURL(wav)
    const audio = new Audio(url)
    let ended = false
    const finish = () => {
      if (ended) return
      ended = true
      URL.revokeObjectURL(url)
      onEnd()
    }
    audio.onended = finish
    audio.onerror = () => { console.error('WAV audio playback failed'); finish() }
    void audio.play().catch((e) => { console.error('WAV audio play() failed', e); finish() })
    return {
      stop: () => {
        if (ended) return
        ended = true
        try { audio.pause(); audio.currentTime = 0 } catch {}
        URL.revokeObjectURL(url)
      },
    }
  } catch (e) {
    console.error('Audio fallback failed', e)
    onEnd()
    return null
  }
}

export default function DiagramPopup({ kind, channel, link, onClose }: { kind: PopupKind; channel: Channel; link: LinkResult; onClose: () => void }) {
  const blocks = useMemo(() => getBlocks(kind, channel), [kind, channel])
  const [selected, setSelected] = useState(0)
  const [tab, setTab] = useState<Tab>('time')
  const [playing, setPlaying] = useState<'original' | 'received' | 'recovered' | null>(null)
  const [audioError, setAudioError] = useState<string | null>(null)
  const stopRef = useRef<{ stop: () => void } | null>(null)

  useEffect(() => { setSelected(0) }, [kind, channel])
  useEffect(() => {
    const b = blocks[selected]
    if (b && !b.tabs.includes(tab)) setTab(b.tabs[0])
  }, [selected, blocks, tab])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      if (e.key === 'ArrowRight') setSelected((s) => Math.min(blocks.length - 1, s + 1))
      if (e.key === 'ArrowLeft') setSelected((s) => Math.max(0, s - 1))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, blocks.length])

  useEffect(() => () => { stopRef.current?.stop() }, [])

  const block = blocks[selected]
  const series = getSeries(link, kind, block.id)
  const accent = kind === 'tx' ? '#F2A900' : kind === 'rx' ? '#E4572E' : '#1F6F86'

  const togglePlay = (which: 'original' | 'received' | 'recovered') => {
    if (playing === which) { stopRef.current?.stop(); stopRef.current = null; setPlaying(null); return }
    stopRef.current?.stop()
    stopRef.current = null
    setAudioError(null)
    const samples = which === 'original' ? link.originalAudio : which === 'received' ? link.receivedAudio : link.recoveredAudio
    const sampleRate = which === 'original' ? (link.originalSampleRate || link.audioSampleRate) : link.audioSampleRate
    if (!samples || samples.length === 0) { setAudioError('No audio available for this signal.'); return }
    const handle = playBuffer(samples, sampleRate, () => {
      setPlaying((cur) => (cur === which ? null : cur))
      stopRef.current = null
    })
    if (handle) {
      stopRef.current = handle
      setPlaying(which)
    } else {
      setAudioError('Audio playback is not available in this browser.')
    }
  }

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label={titleFor(kind)} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal-panel">
        <div className="modal-head">
          <div>
            <p className="panel-label" style={{ color: accent }}>{kind === 'water' ? 'Channel' : kind === 'tx' ? 'Tx ROV' : 'Rx ROV'}</p>
            <h2 className="modal-title">{titleFor(kind)}</h2>
            <p className="modal-sub">{subtitleFor(kind)}</p>
          </div>
          <div className="modal-head-right">
            <span className="modal-channel-tag">{channel}</span>
            <button className="icon-btn close-btn" onClick={onClose} aria-label="Close"><X size={20} /></button>
          </div>
        </div>

        <div className="diagram-strip">
          {blocks.map((b, i) => (
            <div key={b.id} className="diagram-node-wrap">
              <button className={`diagram-node ${i === selected ? 'selected' : ''}`} onClick={() => setSelected(i)} style={i === selected ? { borderColor: accent, boxShadow: `0 0 0 1px ${accent}` } : undefined}>
                <span className="diagram-node-label">{b.label}</span>
                {b.sub && <span className="diagram-node-sub">{b.sub}</span>}
              </button>
              {i < blocks.length - 1 && <div className="diagram-arrow" aria-hidden="true"><span /></div>}
            </div>
          ))}
        </div>

        <div className="detail-layout">
          <div className="plot-area">
            <div className="plot-top">
              <div>
                <p className="panel-label">Signal after block</p>
                <p className="plot-block-name">{block.label}{block.sub ? <span className="plot-block-sub"> — {block.sub}</span> : null}</p>
              </div>
              <div className="tabs">
                {block.tabs.map((t) => (
                  <button key={t} className={`tab ${tab === t ? 'active' : ''}`} onClick={() => setTab(t)}>
                    {t === 'time' ? 'Time' : t === 'spectrum' ? 'Spectrum' : t === 'constellation' ? 'Constellation' : 'Eye'}
                  </button>
                ))}
              </div>
            </div>
            <div className="plot-frame">
              <PlotCanvas input={series.input} output={series.output} sampleRate={series.sampleRate} tab={tab} label={block.label} />
            </div>
            <div className="plot-nav">
              <button className="nav-btn" onClick={() => setSelected((s) => Math.max(0, s - 1))} disabled={selected === 0}><ChevronLeft size={16} /> <span>Previous</span></button>
              <span className="nav-pos mono">{selected + 1} / {blocks.length}</span>
              <button className="nav-btn" onClick={() => setSelected((s) => Math.min(blocks.length - 1, s + 1))} disabled={selected === blocks.length - 1}><span>Next</span> <ChevronRight size={16} /></button>
            </div>
          </div>

          <div className="explain-area">
            <div className="explain-block">
              <p className="panel-label">What this block does</p>
              <p className="explain-text">{block.what}</p>
              <p className="explain-text why">{block.why}</p>
            </div>
            <div className="explain-block">
              <p className="panel-label">Equation</p>
              <div className="equation-box"><Eq tex={block.equation} /></div>
              <p className="panel-label" style={{ marginTop: 12 }}>With current values</p>
              <div className="equation-box substituted"><Eq tex={block.equationWithValues(link, channel)} /></div>
            </div>
            <div className="explain-block">
              <p className="panel-label">Listen</p>
              <div className="listen-row">
                <button className="listen-btn" type="button" onClick={() => togglePlay('original')}>{playing === 'original' ? <Square size={13} /> : <Play size={13} />} <span>{playing === 'original' ? 'Stop' : 'Original'}</span></button>
                <button className="listen-btn" type="button" disabled={kind === 'tx'} onClick={() => togglePlay('received')}>{playing === 'received' ? <Square size={13} /> : <Play size={13} />} <span>{playing === 'received' ? 'Stop' : 'Raw received waveform'}</span></button>
                <button className="listen-btn" type="button" disabled={kind !== 'rx'} onClick={() => togglePlay('recovered')}>{playing === 'recovered' ? <Square size={13} /> : <Play size={13} />} <span>{playing === 'recovered' ? 'Stop' : 'Recovered'}</span></button>
              </div>
              <p className="listen-note">The raw received waveform contains the modulated carrier/pulses and noise, not recovered audio. Use Recovered to hear the decoded message. {link.airtimeNote}</p>
              {audioError && <p className="listen-note" style={{ color: '#A83E1C', fontStyle: 'normal' }}>{audioError}</p>}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
