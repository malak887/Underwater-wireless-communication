import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Mic, Upload, Send, Settings, Waves, Radio, Sun, X, SlidersHorizontal } from 'lucide-react'
import Rov from './components/Rov'
import DiagramPopup, { type PopupKind, type Channel } from './components/DiagramPopup'
import { transmissionLossDb, sourceLevelDb, noiseLevelDb, acousticSnrDb, medwinSoundSpeedMps, acousticDelayMs } from './sim/acoustic'
import { rfAlphaNpPerM, rfReceivedPowerW, rfDelayMs } from './sim/rf'
import { opticalReceivedPowerW, opticalSnrDb, opticalDelayMs, BEAM_ATTENUATION_PER_M } from './sim/optical'
import { berBfskNoncoherent, berBpskCoherent, berOok } from './sim/comm'

const CHANNEL_META: Record<Channel, { icon: typeof Waves; color: string; note: string }> = {
  Acoustic: { icon: Waves, color: '#7DD3E0', note: 'Pressure waves · long reach' },
  RF: { icon: Radio, color: '#B7D7A8', note: 'EM field · fades fast in water' },
  Laser: { icon: Sun, color: '#7EC8E3', note: 'Narrow optical beam · line of sight' },
}

const SAMPLES = ['whale-call.wav', 'ping-sequence.wav', 'voice-note.wav']

function clamp(n: number, a: number, b: number) {
  return Math.max(a, Math.min(b, n))
}

const K_B = 1.380649e-23

// Readouts from the real channel calculations (Step 3).
function computeReadout(channel: Channel, distanceM: number, powerW: number, noiseLevel0to10: number, water: 'Clear' | 'Coastal' | 'Turbid', _speedMps: number) {
  const d = Math.max(1, distanceM)
  let receivedDbm: number
  let snrDb: number
  let delayMs: number
  let ber: number

  if (channel === 'Acoustic') {
    const fkHz = 12
    const bandwidthHz = 4000
    const shipping = 0.5
    // Noise slider (0..10) maps to wind speed (0..15 m/s) as an ambient-noise control.
    const windMs = (noiseLevel0to10 / 10) * 15
    const sl = sourceLevelDb(powerW, 0)
    const tl = transmissionLossDb(d, fkHz)
    const nl = noiseLevelDb(fkHz, shipping, windMs, bandwidthHz)
    // Hydrophone sensitivity reference maps acoustic SPL to an electrical dBm-equivalent for display.
    const sensitivityDb = -160 // dB re 1 V/uPa (display reference)
    receivedDbm = sl - tl + sensitivityDb - 120
    snrDb = acousticSnrDb({ pAcousticW: powerW, diTxDb: 0, dM: d, fkHz, shipping, windMs, bandwidthHz, diRxDb: 0 })
    const cSound = medwinSoundSpeedMps(15, 35, 10)
    delayMs = acousticDelayMs(d, cSound)
    const snrLin = Math.pow(10, snrDb / 10)
    ber = berBfskNoncoherent(snrLin)
  } else if (channel === 'RF') {
    const sigma = 4 // S/m seawater
    const epsR = 80
    const fHz = 10000 // 10 kHz default
    const bandwidthHz = 1000
    const tempK = 293
    const noiseFigureLinear = 10 // 10 dB, stated assumption
    const gainLinear = 1e-3 // small effective gain in water, stated assumption
    const alpha = rfAlphaNpPerM(fHz, sigma, epsR)
    const prW = rfReceivedPowerW(powerW, gainLinear, alpha, d)
    receivedDbm = 10 * Math.log10(Math.max(1e-30, prW) * 1000)
    // Noise slider scales an extra environment-noise factor (what-if control).
    const extraNoise = Math.pow(10, noiseLevel0to10 / 10)
    const snrLin = (prW / (K_B * tempK * bandwidthHz * noiseFigureLinear)) / extraNoise
    snrDb = 10 * Math.log10(Math.max(1e-30, snrLin))
    delayMs = rfDelayMs(d, sigma, epsR, fHz)
    ber = berBpskCoherent(snrLin)
  } else {
    const waterKey = water.toLowerCase() as 'clear' | 'coastal' | 'turbid'
    const cPerM = BEAM_ATTENUATION_PER_M[waterKey]
    const prW = opticalReceivedPowerW({
      ptW: Math.max(0.1, powerW),
      etaT: 0.9, etaR: 0.9,
      apertureAreaM2: Math.PI * Math.pow(0.025, 2),
      distanceM: d, fullBeamAngleDeg: 10, cosPsi: 1,
      cPerM,
    })
    receivedDbm = 10 * Math.log10(Math.max(1e-30, prW) * 1000)
    // Noise slider scales background light as a practical water-noise control.
    const pbg = 1e-6 * Math.pow(10, noiseLevel0to10 / 5)
    const snrLin = Math.pow(10, opticalSnrDb({ prW, responsivityAPerW: 0.4, backgroundPowerW: pbg, darkCurrentA: 1e-9, bandwidthHz: 10e6, loadResistanceOhm: 50, tempK: 293 }) / 10)
    snrDb = 10 * Math.log10(Math.max(1e-30, snrLin))
    delayMs = opticalDelayMs(d)
    ber = berOok(snrLin)
  }

  ber = clamp(ber, 1e-9, 0.5)
  return { receivedDbm, snrDb, delayMs, ber }
}

function formatBer(ber: number) {
  if (ber >= 0.1) return ber.toFixed(2)
  const exp = Math.floor(Math.log10(ber))
  const mant = ber / Math.pow(10, exp)
  return `${mant.toFixed(1)}e${exp}`
}

export default function App() {
  const [channel, setChannel] = useState<Channel>('Acoustic')
  const [txX, setTxX] = useState(260)
  const [rxX, setRxX] = useState(1180)
  const rovY = 470
  const [dragging, setDragging] = useState<'tx' | 'rx' | null>(null)
  const [showSettings, setShowSettings] = useState(false)
  const [power, setPower] = useState(5) // W
  const [water, setWater] = useState<'Clear' | 'Coastal' | 'Turbid'>('Clear')
  const [noise, setNoise] = useState(4) // 0-10
  const [speed, setSpeed] = useState(0.5) // m/s relative
  const [sampleIdx, setSampleIdx] = useState(0)
  const [recording, setRecording] = useState(false)
  const [sending, setSending] = useState(false)
  const [pulseKey, setPulseKey] = useState(0)
  const [popup, setPopup] = useState<PopupKind | null>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const dragStart = useRef<{ id: 'tx' | 'rx'; x: number; y: number; moved: boolean } | null>(null)

  const minX = 170
  const maxX = 1270
  const minGap = 220

  const distanceM = useMemo(() => {
    const px = Math.abs(rxX - txX)
    // map pixels to metres: 100px = 10m
    return Math.round((px / 10) * 10) / 10
  }, [txX, rxX])

  const readout = useMemo(() => {
    return computeReadout(channel, distanceM, power, noise, water, speed)
  }, [channel, distanceM, power, noise, water, speed])

  const clientToSvgX = useCallback((clientX: number) => {
    const svg = svgRef.current
    if (!svg) return clientX
    const rect = svg.getBoundingClientRect()
    return ((clientX - rect.left) / rect.width) * 1440
  }, [])

  useEffect(() => {
    if (!dragging) return
    const onMove = (e: PointerEvent) => {
      const x = clientToSvgX(e.clientX)
      if (dragStart.current) {
        const dx = Math.abs(e.clientX - dragStart.current.x)
        const dy = Math.abs(e.clientY - dragStart.current.y)
        if (dx > 5 || dy > 5) dragStart.current.moved = true
      }
      if (dragging === 'tx') {
        setTxX(clamp(x, minX, rxX - minGap))
      } else {
        setRxX(clamp(x, txX + minGap, maxX))
      }
    }
    const onUp = () => {
      const ds = dragStart.current
      if (ds && !ds.moved) {
        setPopup(ds.id)
      }
      dragStart.current = null
      setDragging(null)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [dragging, rxX, txX, clientToSvgX])

  const onSend = () => {
    setSending(true)
    setPulseKey((k) => k + 1)
    window.setTimeout(() => setSending(false), 1600)
  }

  const onRecord = () => {
    // Placeholder toggle (real mic capture comes in later steps)
    setRecording((r) => !r)
  }

  const onPickSample = () => {
    setSampleIdx((i) => (i + 1) % SAMPLES.length)
  }

  const linkOpacity = clamp(1.1 - distanceM / 140, 0.15, 1)
  const midX = (txX + rxX) / 2
  const linkTopY = rovY - 30

  const ChannelIcon = CHANNEL_META[channel].icon

  return (
    <div className="app">
      <svg
        ref={svgRef}
        className="scene"
        viewBox="0 0 1440 810"
        preserveAspectRatio="xMidYMid slice"
        role="img"
        aria-label="Underwater communication scene showing two ROVs connected by a wireless link"
      >
        <defs>
          <linearGradient id="skyGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#D7EEF2" />
            <stop offset="60%" stopColor="#A9D7E2" />
            <stop offset="100%" stopColor="#7FB9C8" />
          </linearGradient>
          <linearGradient id="waterGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#2F8A9E" />
            <stop offset="25%" stopColor="#1F6F86" />
            <stop offset="65%" stopColor="#145266" />
            <stop offset="100%" stopColor="#0B2A3A" />
          </linearGradient>
          <linearGradient id="seabedGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#7A6A50" />
            <stop offset="100%" stopColor="#4A3D2E" />
          </linearGradient>
          <linearGradient id="rayGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#E9F8FB" stopOpacity="0.55" />
            <stop offset="100%" stopColor="#E9F8FB" stopOpacity="0" />
          </linearGradient>
          <filter id="softGlow">
            <feGaussianBlur stdDeviation="3" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
          <filter id="beamGlow">
            <feGaussianBlur stdDeviation="6" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
          <pattern id="seabedTex" x="0" y="0" width="120" height="40" patternUnits="userSpaceOnUse">
            <path d="M0 40 Q20 28 40 34 T80 30 T120 36 V40 Z" fill="#5C4D3A" opacity="0.35" />
          </pattern>
          {/* acoustic arc path reused */}
          <path id="acousticArc" d={`M ${txX + 90} ${linkTopY} Q ${midX} ${linkTopY - 120} ${rxX - 90} ${linkTopY}`} />
        </defs>

        {/* SKY */}
        <rect x="0" y="0" width="1440" height="140" fill="url(#skyGrad)" />
        {/* distant hills */}
        <path d="M0 120 L80 90 L160 110 L260 70 L360 105 L480 75 L600 110 L720 80 L860 110 L980 78 L1100 108 L1220 85 L1340 110 L1440 95 L1440 140 L0 140 Z" fill="#A7C8CF" opacity="0.55" />
        {/* surface line */}
        <path d="M0 140 L1440 140" stroke="#D7EFF3" strokeWidth="2" opacity="0.8" />

        {/* WATER */}
        <rect x="0" y="140" width="1440" height="670" fill="url(#waterGrad)" className="water-hit" onClick={() => setPopup('water')} />

        {/* light rays */}
        <g className="rays" style={{ pointerEvents: 'none' }}>
          <polygon points="320,140 420,140 620,720 260,720" fill="url(#rayGrad)" />
          <polygon points="620,140 700,140 860,720 560,720" fill="url(#rayGrad)" opacity="0.7" />
          <polygon points="980,140 1080,140 1260,720 900,720" fill="url(#rayGrad)" opacity="0.6" />
        </g>

        {/* caustic shimmer */}
        <g className="caustics" opacity="0.18" style={{ pointerEvents: 'none' }}>
          {Array.from({ length: 12 }).map((_, i) => (
            <ellipse key={i} cx={120 + i * 110} cy={190 + (i % 3) * 18} rx={70} ry={10} fill="#D9F3F7" />
          ))}
        </g>

        {/* animated waves (surface) */}
        <g className="waves-group">
          <path className="wave wave-back" d="M-100 155 C 50 135, 150 175, 300 155 S 550 135, 700 155 S 950 175, 1100 155 S 1350 135, 1500 155 V 140 H -100 Z" fill="#9FD3DD" opacity="0.55" />
          <path className="wave wave-mid" d="M-100 148 C 80 168, 180 128, 330 148 S 580 168, 730 148 S 980 128, 1130 148 S 1380 168, 1540 148 V 140 H -100 Z" fill="#CBEAEF" opacity="0.5" />
          <path className="wave wave-front" d="M-100 142 C 60 152, 160 132, 310 142 S 560 152, 710 142 S 960 132, 1110 142 S 1360 152, 1520 142 V 138 H -100 Z" fill="#E6F6F8" opacity="0.7" />
        </g>

        {/* floating particles / plankton */}
        <g className="particles" style={{ pointerEvents: 'none' }}>
          {[
            [120, 260, 2.2, 14], [280, 340, 1.8, 18], [420, 520, 2.5, 16], [560, 260, 1.5, 20],
            [700, 600, 2.0, 15], [860, 320, 1.6, 22], [980, 560, 2.3, 17], [1120, 280, 1.7, 19],
            [1260, 480, 2.1, 16], [1340, 360, 1.4, 21], [200, 620, 1.9, 18], [640, 430, 1.3, 23],
            [1180, 620, 2.0, 15], [500, 700, 1.6, 20], [900, 700, 1.8, 17],
          ].map(([cx, cy, r, dur], i) => (
            <circle key={i} cx={cx} cy={cy} r={r} fill="#D2EDF2" opacity={0.25 + (i % 3) * 0.1} className="particle" style={{ animationDuration: `${dur}s`, animationDelay: `${i * 0.7}s` }} />
          ))}
        </g>

        {/* seabed */}
        <g>
          <path d="M0 700 C 120 680, 220 730, 360 700 S 600 660, 760 700 S 980 740, 1140 695 S 1320 670, 1440 700 V 810 H 0 Z" fill="url(#seabedGrad)" />
          <path d="M0 700 C 120 680, 220 730, 360 700 S 600 660, 760 700 S 980 740, 1140 695 S 1320 670, 1440 700 V 810 H 0 Z" fill="url(#seabedTex)" />
          {/* rocks / kelp hints */}
          <path d="M80 760 C 90 720, 100 720, 110 760" fill="none" stroke="#3E6A4A" strokeWidth="4" strokeLinecap="round" opacity="0.7" />
          <path d="M100 762 C 115 715, 125 715, 130 762" fill="none" stroke="#4A7A56" strokeWidth="3.5" strokeLinecap="round" opacity="0.6" />
          <path d="M1280 755 C 1295 710, 1310 710, 1325 755" fill="none" stroke="#3E6A4A" strokeWidth="4" strokeLinecap="round" opacity="0.6" />
          <ellipse cx="360" cy="760" rx="40" ry="14" fill="#5A4A38" opacity="0.6" />
          <ellipse cx="1050" cy="770" rx="55" ry="16" fill="#5A4A38" opacity="0.55" />
          <ellipse cx="700" cy="780" rx="30" ry="10" fill="#6A5A46" opacity="0.5" />
        </g>

        {/* distance guide on seafloor */}
        <g opacity="0.55">
          <line x1={txX} y1={rovY + 95} x2={rxX} y2={rovY + 95} stroke="#D2EDF2" strokeWidth="1" strokeDasharray="6 6" />
          <line x1={txX} y1={rovY + 85} x2={txX} y2={rovY + 105} stroke="#D2EDF2" strokeWidth="1" />
          <line x1={rxX} y1={rovY + 85} x2={rxX} y2={rovY + 105} stroke="#D2EDF2" strokeWidth="1" />
          <text x={midX} y={rovY + 118} textAnchor="middle" fontSize="13" fontFamily="'IBM Plex Mono', monospace" fill="#D2EDF2" letterSpacing="0.06em">
            {distanceM.toFixed(0)} m
          </text>
        </g>

        {/* LINK VISUALIZATION */}
        <g className="link" style={{ opacity: linkOpacity }}>
          {channel === 'Acoustic' && (
            <g>
              {/* main arc */}
              <path
                d={`M ${txX + 95} ${linkTopY} Q ${midX} ${linkTopY - 150} ${rxX - 95} ${linkTopY}`}
                fill="none"
                stroke="#7DD3E0"
                strokeWidth="2.5"
                strokeDasharray="8 10"
                className="acoustic-wave"
              />
              {/* reflected rays */}
              <path
                d={`M ${txX + 95} ${linkTopY + 20} Q ${midX - 120} ${rovY + 140} ${midX} ${rovY + 150} Q ${midX + 120} ${rovY + 140} ${rxX - 95} ${linkTopY + 20}`}
                fill="none"
                stroke="#7DD3E0"
                strokeWidth="1.2"
                strokeDasharray="5 8"
                opacity="0.45"
              />
              <path
                d={`M ${txX + 95} ${linkTopY - 10} Q ${midX} 190 ${rxX - 95} ${linkTopY - 10}`}
                fill="none"
                stroke="#A9E6EF"
                strokeWidth="1"
                strokeDasharray="4 10"
                opacity="0.35"
              />
              {/* expanding wavefronts near Tx */}
              {[0, 1, 2].map((i) => (
                <path
                  key={i}
                  d={`M ${txX + 100} ${linkTopY - 25 - i * 18} Q ${txX + 150 + i * 25} ${linkTopY - 10} ${txX + 100} ${linkTopY + 25 + i * 18}`}
                  fill="none"
                  stroke="#7DD3E0"
                  strokeWidth="1.5"
                  opacity={0.5 - i * 0.12}
                  className="ping"
                  style={{ animationDelay: `${i * 0.4}s` }}
                />
              ))}
            </g>
          )}

          {channel === 'RF' && (
            <g>
              {/* fading field lobes */}
              {[0, 1, 2, 3, 4].map((i) => {
                const t = i / 4
                const cxp = txX + 100 + (rxX - txX - 200) * t
                const rxR = 30 + t * 40
                const ryR = 35 + t * 60
                const op = 0.28 * (1 - t * 0.85)
                return <ellipse key={i} cx={cxp} cy={linkTopY} rx={rxR} ry={ryR} fill="#B7D7A8" opacity={op} />
              })}
              <path
                d={`M ${txX + 95} ${linkTopY} L ${rxX - 95} ${linkTopY}`}
                fill="none"
                stroke="#B7D7A8"
                strokeWidth="1.5"
                strokeDasharray="3 10"
                opacity="0.5"
              />
              {/* little antenna sparks at tx */}
              {[ -18, 0, 18].map((dy, i) => (
                <path key={i} d={`M ${txX + 105} ${linkTopY + dy} q 18 ${-dy * 0.3} 36 0`} fill="none" stroke="#D4EDC8" strokeWidth="1.2" opacity={0.35 - Math.abs(dy) * 0.005} />
              ))}
              <text x={midX} y={linkTopY - 70} textAnchor="middle" fontSize="11" fontFamily="'IBM Plex Sans', sans-serif" fill="#B7D7A8" opacity="0.8" letterSpacing="0.08em">
                rapid attenuation in seawater
              </text>
            </g>
          )}

          {channel === 'Laser' && (
            <g>
              {/* narrow beam */}
              <polygon
                points={`${txX + 100},${linkTopY - 3} ${rxX - 100},${linkTopY - 10} ${rxX - 100},${linkTopY + 10} ${txX + 100},${linkTopY + 3}`}
                fill="#7EC8E3"
                opacity="0.18"
                filter="url(#beamGlow)"
              />
              <line
                x1={txX + 100}
                y1={linkTopY}
                x2={rxX - 100}
                y2={linkTopY}
                stroke="#A8E3F2"
                strokeWidth="2.2"
                opacity="0.9"
              />
              <line
                x1={txX + 100}
                y1={linkTopY}
                x2={rxX - 100}
                y2={linkTopY}
                stroke="#E6FAFF"
                strokeWidth="0.8"
                opacity="0.9"
              />
              {/* scatter particles along beam */}
              {Array.from({ length: 18 }).map((_, i) => {
                const t = (i + 1) / 19
                const px = txX + 100 + (rxX - txX - 200) * t
                const py = linkTopY + Math.sin(i * 1.7) * (6 + i * 0.3)
                return <circle key={i} cx={px} cy={py} r={1.2 + (i % 3) * 0.4} fill="#C9F1FA" opacity={0.55 - t * 0.35} />
              })}
              {/* receiver glow */}
              <circle cx={rxX - 95} cy={linkTopY} r="10" fill="#A8E3F2" opacity="0.25" filter="url(#softGlow)" />
            </g>
          )}

          {/* send pulse */}
          {sending && (
            <circle key={pulseKey} r="8" fill={CHANNEL_META[channel].color} className="send-pulse">
              <animateMotion
                dur="1.2s"
                repeatCount="1"
                path={`M ${txX + 100} ${linkTopY} L ${rxX - 100} ${linkTopY}`}
              />
              <animate attributeName="opacity" values="0.9;0.9;0" dur="1.2s" repeatCount="1" />
              <animate attributeName="r" values="5;9;5" dur="1.2s" repeatCount="1" />
            </circle>
          )}
        </g>

        {/* ROVs */}
        <g className={`rov-bob ${dragging === 'tx' ? 'no-bob' : ''}`}>
          <Rov
            x={txX}
            y={rovY}
            label="Tx"
            color="#F2A900"
            flip={false}
            dragging={dragging === 'tx'}
            onPointerDown={(e) => { e.preventDefault(); dragStart.current = { id: 'tx', x: e.clientX, y: e.clientY, moved: false }; setDragging('tx') }}
          />
        </g>
        <g className={`rov-bob rov-bob-b ${dragging === 'rx' ? 'no-bob' : ''}`}>
          <Rov
            x={rxX}
            y={rovY}
            label="Rx"
            color="#E4572E"
            flip={true}
            dragging={dragging === 'rx'}
            onPointerDown={(e) => { e.preventDefault(); dragStart.current = { id: 'rx', x: e.clientX, y: e.clientY, moved: false }; setDragging('rx') }}
          />
        </g>

        {/* click hints above ROVs (for step 2, subtle now) */}
        <g style={{ pointerEvents: 'none' }}>
          <text x={txX} y={rovY - 140} textAnchor="middle" fontSize="11" fontFamily="'IBM Plex Sans', sans-serif" fill="#E8EFF1" opacity="0.35" letterSpacing="0.12em">
            TRANSMITTER
          </text>
          <text x={rxX} y={rovY - 140} textAnchor="middle" fontSize="11" fontFamily="'IBM Plex Sans', sans-serif" fill="#E8EFF1" opacity="0.35" letterSpacing="0.12em">
            RECEIVER
          </text>
        </g>

        {/* water label */}
        <g style={{ pointerEvents: 'none' }}>
          <text x={midX} y={250} textAnchor="middle" fontSize="11" fontFamily="'IBM Plex Sans', sans-serif" fill="#D2EDF2" opacity="0.30" letterSpacing="0.25em">
            UNDERWATER CHANNEL
          </text>
        </g>
      </svg>

      {/* HUD OVERLAY */}
      <div className="hud">
        <header className="masthead">
          <div className="masthead-left">
            <p className="eyebrow">Underwater wireless communication</p>
            <h1>Link visualizer</h1>
          </div>
          <div className="masthead-right">
            <span className="status-pill">
              <span className={`status-dot ${sending ? 'active' : ''}`} />
              {sending ? 'Transmitting' : 'Ready'}
            </span>
          </div>
        </header>

        <div className="controls-left">
          <div className="panel-block">
            <p className="panel-label">Channel</p>
            <div className="channel-switch" role="radiogroup" aria-label="Channel">
              {(Object.keys(CHANNEL_META) as Channel[]).map((c) => {
                const Icon = CHANNEL_META[c].icon
                const active = c === channel
                return (
                  <button
                    key={c}
                    role="radio"
                    aria-checked={active}
                    className={`channel-btn ${active ? 'active' : ''}`}
                    onClick={() => setChannel(c)}
                  >
                    <Icon size={16} strokeWidth={1.8} />
                    <span>{c}</span>
                  </button>
                )
              })}
            </div>
            <p className="channel-note">
              <ChannelIcon size={13} strokeWidth={1.8} style={{ color: CHANNEL_META[channel].color, verticalAlign: -2 }} />
              <span>{CHANNEL_META[channel].note}</span>
            </p>
          </div>

          <div className="panel-block">
            <p className="panel-label">Signal</p>
            <div className="signal-actions">
              <button className={`action-btn ${recording ? 'recording' : ''}`} onClick={onRecord}>
                <Mic size={15} strokeWidth={1.8} />
                <span>{recording ? 'Recording…' : 'Record mic'}</span>
              </button>
              <button className="action-btn" onClick={onPickSample}>
                <Upload size={15} strokeWidth={1.8} />
                <span>Pick sample</span>
              </button>
              <button className="action-btn primary" onClick={onSend} disabled={sending}>
                <Send size={15} strokeWidth={1.8} />
                <span>{sending ? 'Sending…' : 'Send'}</span>
              </button>
            </div>
            <p className="sample-name">Sample: <span className="mono">{SAMPLES[sampleIdx]}</span></p>
          </div>
        </div>

        <div className="readout">
          <div className="readout-header">
            <span className="panel-label">Link readout</span>
            <span className="readout-distance mono">{distanceM.toFixed(0)} m</span>
          </div>
          <div className="readout-grid">
            <div className="readout-item">
              <span className="readout-k">Received power</span>
              <span className="readout-v mono">{readout.receivedDbm.toFixed(1)} <small>dBm</small></span>
            </div>
            <div className="readout-item">
              <span className="readout-k">SNR</span>
              <span className="readout-v mono">{readout.snrDb.toFixed(1)} <small>dB</small></span>
            </div>
            <div className="readout-item">
              <span className="readout-k">BER</span>
              <span className="readout-v mono">{formatBer(readout.ber)}</span>
            </div>
            <div className="readout-item">
              <span className="readout-k">Delay</span>
              <span className="readout-v mono">
                {readout.delayMs >= 1 ? readout.delayMs.toFixed(2) : (readout.delayMs * 1000).toFixed(2)} <small>{readout.delayMs >= 1 ? 'ms' : 'µs'}</small>
              </span>
            </div>
          </div>
          <p className="readout-note">Readout computed from the channel equations (Step 3). Drag an ROV to change distance.</p>
        </div>

        <button className="settings-btn" onClick={() => setShowSettings(true)} aria-label="Open settings">
          <SlidersHorizontal size={18} strokeWidth={1.8} />
          <span>Settings</span>
        </button>

        {showSettings && (
          <div className="settings-panel" role="dialog" aria-label="Settings">
            <div className="settings-head">
              <div className="settings-title">
                <Settings size={16} strokeWidth={1.8} />
                <span>Settings</span>
              </div>
              <button className="icon-btn" onClick={() => setShowSettings(false)} aria-label="Close settings">
                <X size={18} />
              </button>
            </div>
            <div className="settings-body">
              <label className="field">
                <div className="field-row">
                  <span>Transmit power</span>
                  <span className="mono field-val">{power.toFixed(1)} W</span>
                </div>
                <input type="range" min={0.5} max={20} step={0.5} value={power} onChange={(e) => setPower(Number(e.target.value))} />
              </label>
              <label className="field">
                <div className="field-row">
                  <span>Water type</span>
                  <span className="mono field-val">{water}</span>
                </div>
                <select value={water} onChange={(e) => setWater(e.target.value as typeof water)}>
                  <option value="Clear">Clear</option>
                  <option value="Coastal">Coastal</option>
                  <option value="Turbid">Turbid</option>
                </select>
              </label>
              <label className="field">
                <div className="field-row">
                  <span>Noise level</span>
                  <span className="mono field-val">{noise.toFixed(0)} / 10</span>
                </div>
                <input type="range" min={0} max={10} step={1} value={noise} onChange={(e) => setNoise(Number(e.target.value))} />
              </label>
              <label className="field">
                <div className="field-row">
                  <span>Relative speed</span>
                  <span className="mono field-val">{speed.toFixed(1)} m/s</span>
                </div>
                <input type="range" min={0} max={5} step={0.1} value={speed} onChange={(e) => setSpeed(Number(e.target.value))} />
              </label>
            </div>
            <p className="settings-foot">Settings apply to the placeholder readout in Step 1.</p>
          </div>
        )}

        <div className="hint-bar">
          <span className="hint-dot" style={{ background: '#F2A900' }} /> drag or click Tx
          <span className="hint-sep" />
          <span className="hint-dot" style={{ background: '#E4572E' }} /> drag or click Rx
          <span className="hint-sep" />
          <span className="hint-muted">click the water to inspect the channel</span>
        </div>
      </div>

      {popup && (
        <DiagramPopup
          kind={popup}
          channel={channel}
          onClose={() => setPopup(null)}
        />
      )}
    </div>
  )
}
