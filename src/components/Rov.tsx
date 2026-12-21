import { useId } from 'react'

type Props = {
  x: number
  y: number
  label: 'Tx' | 'Rx'
  color: string
  flip?: boolean
  dragging?: boolean
  onPointerDown?: (e: React.PointerEvent) => void
}

export default function Rov({ x, y, label, color, flip, dragging, onPointerDown }: Props) {
  const id = useId()
  const gradId = `rov-body-${id}`
  const glassId = `rov-glass-${id}`
  // The drawing faces right by default (nose to the right). flip mirrors it.
  const scaleX = flip ? -1 : 1
  return (
    <g
      transform={`translate(${x} ${y}) scale(${scaleX} 1)`}
      onPointerDown={onPointerDown}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); (e.currentTarget as any).dispatchEvent(new MouseEvent('click', { bubbles: true })) } }}
      tabIndex={0}
      role="button"
      aria-label={`${label === 'Tx' ? 'Transmitter' : 'Receiver'} ROV - click to inspect, drag to move`}
      style={{ cursor: dragging ? 'grabbing' : 'grab' }}
      className="rov-group"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="1" />
          <stop offset="100%" stopColor={color} stopOpacity="0.72" />
        </linearGradient>
        <linearGradient id={glassId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#D9F3F7" stopOpacity="0.95" />
          <stop offset="100%" stopColor="#7FB9C8" stopOpacity="0.75" />
        </linearGradient>
      </defs>

      {/* soft ground shadow */}
      <ellipse cx="0" cy="52" rx="78" ry="8" fill="#08202C" opacity="0.25" />

      {/* propeller guard / tail */}
      <g className="rov-prop">
        <rect x="-108" y="-10" width="26" height="20" rx="6" fill="#8C7A5A" opacity="0.9" />
        <line x1="-118" y1="-18" x2="-118" y2="18" stroke="#8C7A5A" strokeWidth="4" strokeLinecap="round" />
        <line x1="-126" y1="-10" x2="-110" y2="10" stroke="#8C7A5A" strokeWidth="2.5" strokeLinecap="round" opacity="0.8" />
        <line x1="-110" y1="-10" x2="-126" y2="10" stroke="#8C7A5A" strokeWidth="2.5" strokeLinecap="round" opacity="0.8" />
        <ellipse cx="-118" cy="0" rx="5" ry="16" fill="none" stroke="#A99678" strokeWidth="2" opacity="0.9" />
      </g>

      {/* main hull - based on submarine-svgrepo-com.svg silhouette */}
      <path
        d="M -70 38 C -95 38 -112 20 -112 0 C -112 -20 -95 -38 -70 -38 L 70 -38 C 100 -38 120 -18 120 0 C 120 18 100 38 70 38 Z"
        fill={`url(#${gradId})`}
      />
      {/* hull highlight */}
      <path
        d="M -70 -30 L 68 -30 C 90 -30 106 -16 110 -4 C 96 -14 80 -20 62 -20 L -70 -20 C -86 -20 -96 -10 -100 0 C -98 -16 -86 -30 -70 -30 Z"
        fill="#FFFFFF"
        opacity="0.18"
      />
      {/* hull lower shadow */}
      <path
        d="M -95 10 C -88 24 -74 32 -60 32 L 70 32 C 92 32 106 20 112 6 C 104 22 88 36 68 36 L -68 36 C -84 36 -96 26 -100 14 Z"
        fill="#08202C"
        opacity="0.12"
      />

      {/* conning tower */}
      <path
        d="M -10 -38 L 10 -38 L 22 -72 C 24 -80 20 -86 12 -86 L -8 -86 C -18 -86 -22 -78 -20 -68 Z"
        fill={`url(#${gradId})`}
      />
      <path d="M -6 -84 L 10 -84 C 14 -84 16 -80 15 -74 L 8 -44 L -4 -44 Z" fill="#FFFFFF" opacity="0.12" />

      {/* periscope */}
      <rect x="6" y="-118" width="8" height="36" rx="2" fill="#8C7A5A" />
      <rect x="6" y="-122" width="28" height="8" rx="2" fill="#8C7A5A" />
      <rect x="30" y="-124" width="5" height="12" rx="1.5" fill="#A99678" />

      {/* top rail */}
      <rect x="-28" y="-46" width="60" height="6" rx="2" fill="#8C7A5A" opacity="0.85" />

      {/* portholes */}
      {[-40, 0, 40].map((cx) => (
        <g key={cx}>
          <circle cx={cx} cy="2" r="15" fill="#1A4A5A" opacity="0.35" />
          <circle cx={cx} cy="2" r="13" fill={`url(#${glassId})`} />
          <circle cx={cx} cy="2" r="13" fill="none" stroke="#EAF6F8" strokeWidth="2.5" opacity="0.9" />
          <circle cx={cx - 4} cy="-2" r="4" fill="#FFFFFF" opacity="0.55" />
        </g>
      ))}

      {/* front lamp */}
      <g transform="translate(108 6)">
        <path d="M 0 -8 L 18 -14 L 18 14 L 0 8 Z" fill="#F6E7A8" opacity="0.25" />
        <rect x="-4" y="-7" width="10" height="14" rx="3" fill="#D8CFA8" />
        <circle cx="6" cy="0" r="4" fill="#FFF6C9" />
      </g>

      {/* side fins */}
      <path d="M -20 38 L -5 54 L 25 54 L 35 38 Z" fill={color} opacity="0.55" />
      <path d="M -20 -38 L -5 -52 L 25 -52 L 35 -38 Z" fill={color} opacity="0.45" />

      {/* label plate */}
      <g transform={`scale(${scaleX} 1)`}>
        <rect x="-22" y="58" width="44" height="22" rx="11" fill="#13242B" opacity="0.55" />
        <text
          x="0"
          y="73"
          textAnchor="middle"
          fontSize="12"
          fontFamily="'IBM Plex Mono', monospace"
          fontWeight="600"
          fill="#E8EFF1"
          letterSpacing="0.08em"
        >
          {label}
        </text>
      </g>
    </g>
  )
}
