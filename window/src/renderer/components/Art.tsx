/** The same evening as the backdrop, small: drawn from fixed seeds, so it never changes. */
const random = (seed: number) => {
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  for (let i = 0; i < 4; i++) next()
  return next
}

/** One ridge line by midpoint displacement. */
export function ridge(w: number, h: number, y: number, rough: number, seed: number, peaks: number): string {
  const rnd = random(seed)
  let points = Array.from({ length: peaks * 2 + 1 }, (_, i) => y + (i % 2 ? -1 : 0.55) * rough * (0.15 + rnd() * 0.85))
  let amp = rough * 0.34
  for (let k = 0; k < 5; k++) {
    const next: number[] = []
    points.forEach((p, i) => {
      next.push(p)
      if (i < points.length - 1) next.push((p + points[i + 1]!) / 2 + (rnd() - 0.5) * amp)
    })
    points = next
    amp *= 0.52
  }
  const line = points.map((p, i) => `L${((i * w) / (points.length - 1)).toFixed(1)} ${p.toFixed(1)}`).join('')
  return `M0 ${h}${line}L${w} ${h}Z`
}

function Stars({ count, w, h, seed }: { count: number; w: number; h: number; seed: number }) {
  const rnd = random(seed)
  return Array.from({ length: count }, (_, i) => (
    <circle key={i} className="star" cx={(rnd() * w).toFixed(1)} cy={(rnd() * h + 6).toFixed(1)} r={i % 7 ? 0.8 : 1.3} />
  ))
}

export function Art({ kind }: { kind: 'lens' | 'horizon' }) {
  const wide = kind === 'horizon'
  const [w, h] = wide ? [900, 250] : [176, 176]
  const [x, y, r] = wide ? [450, 142, 30] : [116, 88, 15]
  return (
    <span className={`art ${kind}`} aria-hidden="true">
      <svg
        viewBox={`0 0 ${w} ${h}`}
        {...(wide ? { preserveAspectRatio: 'xMidYMid slice' } : { width: 176, height: 176 })}
      >
        <defs>
          <linearGradient id={`${kind}-sky`} x1="0" y1="0" x2="0" y2="1">
            <stop className="sky0" offset="0" />
            <stop className="sky1" offset=".48" />
            <stop className="sky2" offset=".72" />
          </linearGradient>
          <radialGradient id={`${kind}-halo`}>
            <stop className="h0" offset="0" />
            <stop className="h1" offset="1" />
          </radialGradient>
        </defs>
        <rect width={w} height={h} fill={`url(#${kind}-sky)`} />
        <Stars count={wide ? 34 : 9} w={w} h={Math.round(h * 0.34)} seed={wide ? 17 : 29} />
        <circle cx={x} cy={y} r={r * 4.5} fill={`url(#${kind}-halo)`} />
        <circle className="sun" cx={x} cy={y} r={r} />
        <path className="r2" d={ridge(w, h, h * 0.59, h * 0.17, wide ? 977 : 41, wide ? 4 : 2)} />
        <path className="r3" d={ridge(w, h, h * 0.72, h * 0.13, wide ? 2311 : 311, wide ? 5 : 2)} />
        <path className="r4" d={ridge(w, h, h * 0.85, h * 0.09, wide ? 5903 : 97, wide ? 4 : 2)} />
        {!wide && (
          <>
            <path d="M50 138l11 8-11 8" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
            <rect className="cur" x="70" y="152" width="17" height="3.5" rx="1" />
          </>
        )}
      </svg>
    </span>
  )
}
