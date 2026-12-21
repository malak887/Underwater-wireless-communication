import { useEffect, useMemo, useState } from 'react'
import { X, ChevronLeft, ChevronRight, Play } from 'lucide-react'

export type PopupKind = 'tx' | 'water' | 'rx'
export type Channel = 'Acoustic' | 'RF' | 'Laser'

type BlockDef = {
  id: string
  label: string
  sub?: string
  what: string
  why: string
  equation: string
  equationSub: string
  tabs: ('time' | 'spectrum' | 'constellation' | 'eye')[]
}

function getBlocks(kind: PopupKind, channel: Channel): BlockDef[] {
  if (kind === 'tx') {
    const mod =
      channel === 'Acoustic'
        ? { label: 'Modulator', sub: 'BFSK', what: 'Maps each bit to one of two tones spaced by 1/Tb.', why: 'BFSK is robust for underwater acoustic links where phase is unreliable.', equation: 's(t) = A cos(2π f_i t),  i ∈ {0,1}', equationSub: 's(t) = A cos(2π · 11,800 t)  (bit 0)   /   A cos(2π · 12,200 t)  (bit 1)', tabs: ['time', 'spectrum'] as const }
        : channel === 'RF'
        ? { label: 'Modulator', sub: 'BPSK', what: 'Shifts the carrier phase by 0° or 180° to represent each bit.', why: 'BPSK gives the best noise tolerance for a simple coherent RF link.', equation: 's(t) = A cos(2π f_c t + π·(1-b))', equationSub: 's(t) = A cos(2π · 10,000 t + π·(1-b)),  b ∈ {0,1}', tabs: ['time', 'spectrum', 'constellation'] as const }
        : { label: 'Modulator', sub: 'OOK / PPM', what: 'Encodes bits as light-on/light-off (OOK) or as the position of a pulse (PPM).', why: 'Intensity modulation matches how LEDs/lasers are driven at baseband.', equation: 'x(t) = P_t · m(t),  m(t) ∈ {0,1}', equationSub: 'x(t) = 6 W · m(t),  bit 1 → 6 W,  bit 0 → 0 W', tabs: ['time', 'spectrum', 'eye'] as const }
    const trans =
      channel === 'Acoustic'
        ? { label: 'Transducer', sub: 'projector', what: 'Converts the electrical waveform into pressure waves in water.', why: 'An acoustic projector couples electrical energy into the underwater channel.', equation: 'SL = 170.8 + 10 log10(P_acoustic) + DI', equationSub: 'SL = 170.8 + 10 log10(5) + 0 = 177.8 dB re 1 µPa @ 1 m', tabs: ['time', 'spectrum'] as const }
        : channel === 'RF'
        ? { label: 'Antenna', sub: 'loop', what: 'Radiates the electrical signal as an electromagnetic field in water.', why: 'The antenna launches the RF field, but seawater attenuates it heavily.', equation: 'P_r = P_t · G · e^(−2αd)', equationSub: 'P_r = 5 · G · e^(−2·α·92)  (seawater, α set by conductivity)', tabs: ['time', 'spectrum'] as const }
        : { label: 'Laser', sub: '532 nm', what: 'Converts the modulated signal into a narrow optical beam.', why: 'Green/blue light (≈532 nm) travels farthest in clear water.', equation: 'P_r = P_t · η_t · η_r · G_geom · e^(−c·d)', equationSub: 'P_r = 6 · 0.9 · 0.9 · G_geom · e^(−0.151·92)', tabs: ['time'] as const }
    return [
      { id: 'msg', label: 'Message', sub: 'audio / data', what: 'The original information to send (a recorded sound or a chosen sample).', why: 'Every link starts with a source signal that we want to deliver to the receiver.', equation: 'm(t),  t ∈ [0, T]', equationSub: 'm(t) = whale-call.wav,  duration T (sample)', tabs: ['time', 'spectrum'] },
      { id: 'samp', label: 'Sample & quantize', sub: 'ADC', what: 'Measures the signal at regular intervals and rounds each value to a fixed level.', why: 'Digital processing needs discrete samples and finite-precision values.', equation: 'x[n] = Q(m(n·T_s))', equationSub: 'x[n] = Q(m(n / 8000)),  8 kHz sample rate, 8-bit levels', tabs: ['time', 'spectrum'] },
      { id: 'bits', label: 'Bits', sub: 'bitstream', what: 'Groups the quantized values into a stream of 0s and 1s.', why: 'The modulator works on bits, so the message must be represented digitally.', equation: 'b = {b_0, b_1, …, b_{N−1}},  b_k ∈ {0,1}', equationSub: 'b = {1,0,1,1,0,0,1,0,…}  (N bits for the selected sample)', tabs: ['time'] },
      { ...mod, id: 'mod' },
      { ...trans, id: 'txd' },
    ]
  }

  if (kind === 'water') {
    return [
      { id: 'loss', label: 'Loss', sub: 'spreading + absorption', what: 'Reduces signal strength as it spreads out and is absorbed by water.', why: 'Distance and water properties set how much power reaches the receiver.', equation: channel === 'Acoustic' ? 'TL = 15·log10(d) + α·d/1000' : channel === 'RF' ? 'L = e^(−2αd)' : 'L = e^(−c·d)', equationSub: channel === 'Acoustic' ? 'TL = 15·log10(92) + 1.187·0.092 = 29.6 dB' : channel === 'RF' ? 'L = e^(−2·α·92)  (α from seawater conductivity)' : 'L = e^(−0.151·92) = 9.3e-7 (clear water)', tabs: ['time'] },
      { id: 'multi', label: 'Multipath', sub: 'reflections', what: 'Adds delayed copies of the signal from surface and seabed reflections.', why: 'Multiple paths smear the waveform and can cancel or reinforce it.', equation: 'r(t) = Σ a_k · s(t − τ_k)', equationSub: 'r(t) = 1.0·s(t) + 0.35·s(t−2.1 ms) + 0.18·s(t−4.8 ms)', tabs: ['time', 'spectrum'] },
      { id: 'dop', label: 'Doppler', sub: 'motion', what: 'Shifts the signal frequency because the transmitter or receiver is moving.', why: 'Motion changes the observed wave period, which can detune the demodulator.', equation: 'f_r = f_c (1 + v/u)', equationSub: 'f_r = 12,000 · (1 + 0.5/1500) = 12,004 Hz', tabs: ['time', 'spectrum'] },
      { id: 'noise', label: 'Noise', sub: 'ambient / thermal', what: 'Adds random disturbances from the environment and the electronics.', why: 'Noise limits how reliably the receiver can tell symbols apart.', equation: channel === 'Laser' ? 'i_n² = 2q(R·Pr+R·Pbg+Idark)B + 4kTB/RL' : 'SNR = SL − TL − (NL + 10log10 B) + DI', equationSub: channel === 'Laser' ? 'noise current from shot + thermal terms (B = 10 MHz)' : 'SNR = 177.8 − 29.6 − (52.1) + 0 = 96.1 dB (example)', tabs: ['time', 'spectrum'] },
    ]
  }

  // rx
  const demod =
    channel === 'Acoustic'
      ? { label: 'Demodulator', sub: 'energy detector', what: 'Compares energy at the two FSK tones to decide each bit.', why: 'Noncoherent detection works without tracking the carrier phase.', equation: 'b̂ = argmax_i ∫ r(t)·cos(2π f_i t) dt', equationSub: 'choose f₀=11,800 Hz or f₁=12,200 Hz by larger energy', tabs: ['time', 'spectrum'] as const }
      : channel === 'RF'
      ? { label: 'Demodulator', sub: 'correlator', what: 'Correlates the received signal with a known carrier to recover the bit.', why: 'Coherent correlation maximizes SNR for BPSK in additive noise.', equation: 'z = ∫ r(t)·cos(2π f_c t) dt  ≷  0', equationSub: 'z = ∫ r(t)·cos(2π·10,000·t) dt,  decide 1 if z>0', tabs: ['time', 'constellation'] as const }
      : { label: 'Demodulator', sub: 'threshold / PPM', what: 'Compares received intensity to a threshold (OOK) or picks the largest slot (PPM).', why: 'A simple intensity decision recovers bits from the optical power signal.', equation: 'b̂ = 1 if r(kT) > γ else 0', equationSub: 'b̂ = 1 if received power > 0.5·P_peak, else 0', tabs: ['time', 'eye'] as const }
  const sensor =
    channel === 'Acoustic'
      ? { label: 'Sensor', sub: 'hydrophone', what: 'Converts underwater pressure waves back into an electrical signal.', why: 'The hydrophone is the acoustic front-end that captures the arriving wave.', equation: 'v(t) = S · p(t)', equationSub: 'v(t) = S · p(t),  S = hydrophone sensitivity (V/µPa)', tabs: ['time', 'spectrum'] as const }
      : channel === 'RF'
      ? { label: 'Sensor', sub: 'antenna', what: 'Picks up the electromagnetic field and turns it into a voltage.', why: 'The receive antenna couples the weakened field into the receiver chain.', equation: 'v(t) = G_r · E(t)', equationSub: 'v(t) = G_r · E(t),  with receive gain G_r', tabs: ['time', 'spectrum'] as const }
      : { label: 'Sensor', sub: 'photodiode', what: 'Converts incoming light power into an electrical current.', why: 'A photodiode translates optical intensity into a measurable signal.', equation: 'i(t) = R · P_r(t)', equationSub: 'i(t) = 0.4 · P_r(t)  (A),  R = 0.4 A/W', tabs: ['time'] as const }

  return [
    { ...sensor, id: 'sensor' },
    { id: 'filt', label: 'Filter', sub: 'band-pass', what: 'Keeps the frequency band of interest and rejects out-of-band noise.', why: 'Filtering improves SNR before synchronization and demodulation.', equation: 'y(t) = (r * h)(t)', equationSub: channel === 'Acoustic' ? 'band-pass 10–14 kHz around the 12 kHz carrier' : channel === 'RF' ? 'band-pass centered at 10 kHz' : 'low-pass matched to 10 MHz bandwidth', tabs: ['time', 'spectrum'] },
    { id: 'sync', label: 'Synchronize', sub: 'timing recovery', what: 'Aligns the receiver clock to symbol boundaries in the incoming signal.', why: 'Correct timing ensures each symbol is sampled at its best point.', equation: 'τ̂ = argmax_τ |∫ r(t)·p(t−τ) dt|', equationSub: 'τ̂ found by correlation peak (placeholder value)', tabs: ['time', 'eye'] },
    { ...demod, id: 'demod' },
    { id: 'dec', label: 'Decision', sub: 'bits → message', what: 'Groups recovered bits back into samples to reconstruct the message.', why: 'This reverses the bit-packing step so the original signal can be heard.', equation: 'm̂[n] = D({b̂_k})', equationSub: 'm̂[n] reconstructed from recovered bitstream (8-bit samples)', tabs: ['time'] },
    { id: 'audio', label: 'Audio', sub: 'output', what: 'Plays the reconstructed sound through the speaker.', why: 'Audio output lets you directly compare what was sent and what arrived.', equation: 'm̂(t) = DAC(m̂[n])', equationSub: 'playback at 8000 Hz sample rate', tabs: ['time', 'spectrum'] },
  ]
}

function titleFor(kind: PopupKind) {
  if (kind === 'tx') return 'Transmitter'
  if (kind === 'water') return 'Underwater channel'
  return 'Receiver'
}

function subtitleFor(kind: PopupKind) {
  if (kind === 'tx') return 'Tx ROV signal chain — click a block to inspect it'
  if (kind === 'water') return 'What happens to the signal in the water — click a block to inspect it'
  return 'Rx ROV recovery chain — click a block to inspect it'
}

function WavePlot({ kind, label }: { kind: 'time' | 'spectrum' | 'constellation' | 'eye'; label: string }) {
  // Placeholder plot that looks like an instrument trace.
  const w = 760
  const h = 320
  const pad = { l: 54, r: 20, t: 20, b: 44 }
  const iw = w - pad.l - pad.r
  const ih = h - pad.t - pad.b
  const midY = pad.t + ih / 2

  const inputPath = useMemo(() => {
    const pts: string[] = []
    for (let i = 0; i <= 200; i++) {
      const t = i / 200
      const x = pad.l + t * iw
      const y =
        kind === 'spectrum'
          ? pad.t + ih - (Math.exp(-Math.pow((t - 0.35) * 8, 2)) * 0.75 + Math.exp(-Math.pow((t - 0.65) * 10, 2)) * 0.25) * ih * 0.85 - 8
          : kind === 'constellation'
          ? midY
          : midY - Math.sin(t * Math.PI * 10) * (ih * 0.28) * Math.exp(-Math.abs(t - 0.5) * 0.6)
      pts.push(`${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`)
    }
    return pts.join(' ')
  }, [kind, iw, ih, midY, pad.l, pad.t])

  const outPath = useMemo(() => {
    const pts: string[] = []
    for (let i = 0; i <= 240; i++) {
      const t = i / 240
      const x = pad.l + t * iw
      let y = midY
      if (kind === 'time') {
        const env = 0.15 + 0.7 * Math.exp(-Math.pow((t - 0.45) * 2.2, 2))
        y = midY - Math.sin(t * Math.PI * 18) * ih * 0.32 * env
      } else if (kind === 'spectrum') {
        const peak = Math.exp(-Math.pow((t - 0.38) * 9, 2)) * 0.85 + Math.exp(-Math.pow((t - 0.62) * 9, 2)) * 0.82
        const noise = 0.03 + 0.02 * Math.sin(t * 140)
        y = pad.t + ih - (peak + noise) * ih * 0.85 - 6
      } else if (kind === 'constellation') {
        // draw as points later; keep a baseline
        y = midY
      } else {
        // eye: multiple traces
        y = midY
      }
      pts.push(`${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`)
    }
    return pts.join(' ')
  }, [kind, iw, ih, midY, pad.l, pad.t])

  const constellationPoints = useMemo(() => {
    const pts: { x: number; y: number }[] = []
    for (let i = 0; i < 28; i++) {
      const bit = i % 2 === 0 ? -1 : 1
      pts.push({
        x: pad.l + iw / 2 + bit * iw * 0.22 + (Math.sin(i * 2.1) * iw * 0.025),
        y: midY + Math.cos(i * 1.7) * ih * 0.06,
      })
    }
    return pts
  }, [iw, ih, midY, pad.l])

  const eyeTraces = useMemo(() => {
    return [0, 1, 2, 3, 4].map((k) => {
      const pts: string[] = []
      for (let i = 0; i <= 120; i++) {
        const t = i / 120
        const x = pad.l + t * iw
        const phase = (k - 2) * 0.25
        const y = midY - Math.sin((t + phase) * Math.PI) * ih * 0.32 * (0.85 + k * 0.03)
        pts.push(`${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`)
      }
      return pts.join(' ')
    })
  }, [iw, ih, midY, pad.l])

  const xLabel = kind === 'time' ? 'Time (ms)' : kind === 'spectrum' ? 'Frequency (kHz)' : kind === 'constellation' ? 'In-phase' : 'Time (symbol)'
  const yLabel = kind === 'time' ? 'Amplitude' : kind === 'spectrum' ? 'Magnitude (dB)' : kind === 'constellation' ? 'Quadrature' : 'Amplitude'

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="plot-svg" role="img" aria-label={`${label} ${kind} plot`}>
      <rect x={0} y={0} width={w} height={h} fill="#F7FAFB" />
      {/* grid */}
      {Array.from({ length: 5 }).map((_, i) => {
        const y = pad.t + (i / 4) * ih
        return <line key={`gy${i}`} x1={pad.l} y1={y} x2={w - pad.r} y2={y} stroke="#D5E3E7" strokeWidth="1" />
      })}
      {Array.from({ length: 7 }).map((_, i) => {
        const x = pad.l + (i / 6) * iw
        return <line key={`gx${i}`} x1={x} y1={pad.t} x2={x} y2={pad.t + ih} stroke="#E3ECEF" strokeWidth="1" />
      })}
      {/* axes */}
      <line x1={pad.l} y1={pad.t} x2={pad.l} y2={pad.t + ih} stroke="#6A828C" strokeWidth="1" />
      <line x1={pad.l} y1={pad.t + ih} x2={w - pad.r} y2={pad.t + ih} stroke="#6A828C" strokeWidth="1" />
      {/* y ticks */}
      {Array.from({ length: 5 }).map((_, i) => {
        const y = pad.t + (i / 4) * ih
        const v = (1 - i / 2).toFixed(1)
        return (
          <g key={`yt${i}`}>
            <line x1={pad.l - 4} y1={y} x2={pad.l} y2={y} stroke="#6A828C" />
            <text x={pad.l - 8} y={y + 4} textAnchor="end" fontSize="10" fontFamily="'IBM Plex Mono', monospace" fill="#5E7A86">{v}</text>
          </g>
        )
      })}
      {/* x ticks */}
      {Array.from({ length: 7 }).map((_, i) => {
        const x = pad.l + (i / 6) * iw
        const v = (i * (kind === 'spectrum' ? 4 : 2)).toString()
        return (
          <g key={`xt${i}`}>
            <line x1={x} y1={pad.t + ih} x2={x} y2={pad.t + ih + 4} stroke="#6A828C" />
            <text x={x} y={pad.t + ih + 18} textAnchor="middle" fontSize="10" fontFamily="'IBM Plex Mono', monospace" fill="#5E7A86">{v}</text>
          </g>
        )
      })}
      {/* labels */}
      <text x={pad.l + iw / 2} y={h - 6} textAnchor="middle" fontSize="12" fontFamily="'IBM Plex Sans', sans-serif" fill="#3A5A66">{xLabel}</text>
      <text transform={`translate(14 ${pad.t + ih / 2}) rotate(-90)`} textAnchor="middle" fontSize="12" fontFamily="'IBM Plex Sans', sans-serif" fill="#3A5A66">{yLabel}</text>

      {/* input (faint) */}
      {kind !== 'constellation' && kind !== 'eye' && (
        <path d={inputPath} fill="none" stroke="#8AA7B2" strokeWidth="1.5" opacity="0.45" />
      )}

      {/* output */}
      {kind === 'constellation' ? (
        <g>
          <line x1={pad.l} y1={midY} x2={w - pad.r} y2={midY} stroke="#C2D5DB" />
          <line x1={pad.l + iw / 2} y1={pad.t} x2={pad.l + iw / 2} y2={pad.t + ih} stroke="#C2D5DB" />
          {constellationPoints.map((p, i) => (
            <circle key={i} cx={p.x} cy={p.y} r={4} fill="#1F6F86" opacity={0.75} />
          ))}
        </g>
      ) : kind === 'eye' ? (
        <g>
          {eyeTraces.map((d, i) => (
            <path key={i} d={d} fill="none" stroke="#1F6F86" strokeWidth="1.6" opacity={0.55} />
          ))}
        </g>
      ) : (
        <path d={outPath} fill="none" stroke="#1F6F86" strokeWidth="2.2" />
      )}

      {/* legend */}
      <g transform={`translate(${w - pad.r - 150} ${pad.t + 10})`}>
        {kind !== 'constellation' && kind !== 'eye' && (
          <g>
            <line x1="0" y1="0" x2="18" y2="0" stroke="#8AA7B2" strokeWidth="1.5" opacity="0.7" />
            <text x="24" y="4" fontSize="10" fontFamily="'IBM Plex Sans', sans-serif" fill="#5E7A86">Input</text>
          </g>
        )}
        <g transform={`translate(0 ${kind === 'constellation' || kind === 'eye' ? 0 : 16})`}>
          <line x1="0" y1="0" x2="18" y2="0" stroke="#1F6F86" strokeWidth="2.2" />
          <text x="24" y="4" fontSize="10" fontFamily="'IBM Plex Sans', sans-serif" fill="#3A5A66">After this block</text>
        </g>
      </g>
      <text x={pad.l + 8} y={pad.t + 16} fontSize="10" fontFamily="'IBM Plex Sans', sans-serif" fill="#6A828C" fontStyle="italic">Placeholder signal (Step 2)</text>
    </svg>
  )
}

export default function DiagramPopup({
  kind,
  channel,
  onClose,
}: {
  kind: PopupKind
  channel: Channel
  onClose: () => void
}) {
  const blocks = useMemo(() => getBlocks(kind, channel), [kind, channel])
  const [selected, setSelected] = useState(0)
  const [tab, setTab] = useState<'time' | 'spectrum' | 'constellation' | 'eye'>('time')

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

  const block = blocks[selected]
  const accent = kind === 'tx' ? '#F2A900' : kind === 'rx' ? '#E4572E' : '#1F6F86'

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
            <button className="icon-btn close-btn" onClick={onClose} aria-label="Close">
              <X size={20} />
            </button>
          </div>
        </div>

        <div className="diagram-strip">
          {blocks.map((b, i) => (
            <div key={b.id} className="diagram-node-wrap">
              <button
                className={`diagram-node ${i === selected ? 'selected' : ''}`}
                onClick={() => setSelected(i)}
                style={i === selected ? { borderColor: accent, boxShadow: `0 0 0 1px ${accent}` } : undefined}
              >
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
              <WavePlot kind={tab} label={block.label} />
            </div>
            <div className="plot-nav">
              <button className="nav-btn" onClick={() => setSelected((s) => Math.max(0, s - 1))} disabled={selected === 0}>
                <ChevronLeft size={16} /> <span>Previous</span>
              </button>
              <span className="nav-pos mono">{selected + 1} / {blocks.length}</span>
              <button className="nav-btn" onClick={() => setSelected((s) => Math.min(blocks.length - 1, s + 1))} disabled={selected === blocks.length - 1}>
                <span>Next</span> <ChevronRight size={16} />
              </button>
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
              <div className="equation-box">
                <p className="equation mono">{block.equation}</p>
              </div>
              <p className="panel-label" style={{ marginTop: 12 }}>With current values</p>
              <div className="equation-box substituted">
                <p className="equation mono">{block.equationSub}</p>
              </div>
            </div>
            <div className="explain-block">
              <p className="panel-label">Listen</p>
              <div className="listen-row">
                <button className="listen-btn" type="button"><Play size={13} /> <span>Original</span></button>
                <button className="listen-btn" type="button" disabled={kind === 'tx'}><Play size={13} /> <span>Received (before recovery)</span></button>
                <button className="listen-btn" type="button" disabled={kind !== 'rx'}><Play size={13} /> <span>Recovered</span></button>
              </div>
              <p className="listen-note">Audio playback is wired in Step 4. Buttons show the available listen points.</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
