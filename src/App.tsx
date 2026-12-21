import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { Mic, Upload, Send, Settings, Waves, Radio, Sun, X, SlidersHorizontal } from 'lucide-react'
import Rov from './components/Rov'
import DiagramPopup, { type PopupKind, type Channel } from './components/DiagramPopup'
import { computeLink } from './sim/link'
import { loadCodec2, prepareSpeechPayload } from './sim/codec2'
import type { Codec2Module } from 'arkszept-js-media/src/arkszept_codec2.js'

const CHANNEL_META: Record<Channel, { icon: typeof Waves; color: string; note: string }> = {
  Acoustic: { icon: Waves, color: '#7DD3E0', note: 'Pressure waves · long reach' },
  RF: { icon: Radio, color: '#B7D7A8', note: 'EM field · fades fast in water' },
  Laser: { icon: Sun, color: '#7EC8E3', note: 'Narrow optical beam · line of sight' },
}

type MessageSource = { name: string; samples: Float32Array; sampleRate: number } | null

function makeDefaultMessage(durationSec = 1.0, sampleRate = 48000): { samples: Float32Array; sampleRate: number } {
  const n = Math.floor(durationSec * sampleRate)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate
    // a simple voiced-like synthetic sample
    out[i] = 0.55 * Math.sin(2 * Math.PI * 220 * t) + 0.25 * Math.sin(2 * Math.PI * 440 * t) + 0.15 * Math.sin(2 * Math.PI * 660 * t) * Math.sin(2 * Math.PI * 3 * t)
  }
  return { samples: out, sampleRate }
}

const DEFAULT_MESSAGE = makeDefaultMessage()

function clamp(n: number, a: number, b: number) {
  return Math.max(a, Math.min(b, n))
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
  const [rxX, setRxX] = useState(510)
  const rovY = 470
  const [dragging, setDragging] = useState<'tx' | 'rx' | null>(null)
  const [showSettings, setShowSettings] = useState(false)
  const [power, setPower] = useState(5) // W
  const [water, setWater] = useState<'Clear' | 'Coastal' | 'Turbid'>('Clear')
  const [noise, setNoise] = useState(4) // 0-10
  const [speed, setSpeed] = useState(0.5) // m/s relative
  const [message, setMessage] = useState<MessageSource>(null)
  const [codec2, setCodec2] = useState<Codec2Module | null>(null)
  const [codecError, setCodecError] = useState<string | null>(null)
  const [recording, setRecording] = useState(false)
  const [recordError, setRecordError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [pulseKey, setPulseKey] = useState(0)
  const [popup, setPopup] = useState<PopupKind | null>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const dragStart = useRef<{ id: 'tx' | 'rx'; x: number; y: number; moved: boolean } | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const recordChunksRef = useRef<Blob[]>([])
  const recordStreamRef = useRef<MediaStream | null>(null)

  useEffect(() => {
    let active = true
    loadCodec2().then((module) => {
      if (active) setCodec2(module)
    }).catch((error: unknown) => {
      console.error(error)
      if (active) setCodecError(error instanceof Error ? error.message : String(error))
    })
    return () => { active = false }
  }, [])

  const minX = 170
  const maxX = 1270
  const minGap = 220

  const distanceM = useMemo(() => {
    const px = Math.abs(rxX - txX)
    // map pixels to metres: 100px = 10m
    return Math.round((px / 10) * 10) / 10
  }, [txX, rxX])

  const speechPayload = useMemo(() => {
    if (!codec2) return null
    const msg = message ?? { name: 'default-tone', samples: DEFAULT_MESSAGE.samples, sampleRate: DEFAULT_MESSAGE.sampleRate }
    return prepareSpeechPayload(codec2, msg.samples, msg.sampleRate)
  }, [codec2, message])

  const link = useMemo(() => {
    if (!codec2 || !speechPayload) return null
    const msg = message ?? { name: 'default-tone', samples: DEFAULT_MESSAGE.samples, sampleRate: DEFAULT_MESSAGE.sampleRate }
    return computeLink({
      channel,
      codec2,
      speechPayload,
      distanceM,
      powerW: power,
      noise0to10: noise,
      water,
      speedMps: speed,
      messageSamples: msg.samples,
      messageSampleRate: msg.sampleRate,
      messageName: msg.name,
    })
  }, [codec2, speechPayload, channel, distanceM, power, noise, water, speed, message])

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

  const stopRecording = () => {
    const mr = mediaRecorderRef.current
    if (mr && mr.state !== 'inactive') mr.stop()
    mediaRecorderRef.current = null
    if (recordStreamRef.current) {
      recordStreamRef.current.getTracks().forEach((t) => t.stop())
      recordStreamRef.current = null
    }
  }

  const onRecord = async () => {
    setRecordError(null)
    if (recording) {
      stopRecording()
      setRecording(false)
      return
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setRecordError('Microphone not available in this browser.')
      return
    }
    if (typeof MediaRecorder === 'undefined') {
      setRecordError('Recording is not supported in this browser.')
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      recordStreamRef.current = stream
      const chunks: Blob[] = []
      recordChunksRef.current = chunks
      const mr = new MediaRecorder(stream)
      mediaRecorderRef.current = mr
      mr.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data) }
      mr.onstop = async () => {
        try {
          const blob = new Blob(chunks, { type: mr.mimeType || 'audio/webm' })
          const arrayBuf = await blob.arrayBuffer()
          const AudioCtx = window.AudioContext || (window as any).webkitAudioContext
          const ctx = new AudioCtx()
          const decoded = await ctx.decodeAudioData(arrayBuf.slice(0))
          const samples = decoded.getChannelData(0).slice(0)
          const sampleRate = decoded.sampleRate
          await ctx.close()
          if (samples.length > 0) {
            setMessage({ name: `mic-recording-${new Date().toLocaleTimeString()}.wav`, samples, sampleRate })
          } else {
            setRecordError('Recording was empty.')
          }
        } catch (err) {
          console.error(err)
          setRecordError('Could not decode recording.')
        } finally {
          setRecording(false)
          if (recordStreamRef.current) {
            recordStreamRef.current.getTracks().forEach((t) => t.stop())
            recordStreamRef.current = null
          }
        }
      }
      mr.start()
      setRecording(true)
    } catch (err) {
      console.error(err)
      setRecordError('Microphone permission denied.')
      setRecording(false)
    }
  }

  const onPickSample = () => {
    fileInputRef.current?.click()
  }

  const onSampleFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setRecordError(null)
    try {
      const arrayBuf = await file.arrayBuffer()
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext
      const ctx = new AudioCtx()
      const decoded = await ctx.decodeAudioData(arrayBuf.slice(0))
      const samples = decoded.getChannelData(0).slice(0)
      const sampleRate = decoded.sampleRate
      await ctx.close()
      if (samples.length === 0) {
        setRecordError('Selected audio file was empty.')
        return
      }
      setMessage({ name: file.name, samples, sampleRate })
    } catch (err) {
      console.error(err)
      setRecordError('Could not load that audio file.')
    }
  }

  useEffect(() => {
    if (!showSettings) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setShowSettings(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [showSettings])

  useEffect(() => {
    return () => {
      const mr = mediaRecorderRef.current
      if (mr && mr.state !== 'inactive') { try { mr.stop() } catch {} }
      if (recordStreamRef.current) { recordStreamRef.current.getTracks().forEach((t) => t.stop()) }
    }
  }, [])

  if (!link) {
    return (
      <div className="app">
        <p role={codecError ? 'alert' : 'status'} style={{ padding: 32, color: '#31505B' }}>
          {codecError ? `Speech codec failed to load: ${codecError}` : 'Loading Codec2 speech codec…'}
        </p>
      </div>
    )
  }

  const readout = link.readout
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
        <rect x="0" y="140" width="1440" height="670" fill="url(#waterGrad)" className="water-hit" onClick={() => setPopup('water')} tabIndex={0} role="button" aria-label="Open underwater channel details" onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setPopup('water') } }} />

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
            <p className="sample-name">Sample: <span className="mono">{(message?.name) || 'default-tone (synthetic)'}</span></p>
            {recordError && <p className="sample-name" style={{ color: '#A83E1C' }}>{recordError}</p>}
            <input ref={fileInputRef} type="file" accept="audio/*" onChange={onSampleFile} style={{ display: 'none' }} />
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
            <p className="settings-foot">Settings affect the live link model and readout.</p>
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
          link={link}
          onClose={() => setPopup(null)}
        />
      )}
    </div>
  )
}
