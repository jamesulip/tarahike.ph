import { bearingBetween, haversineDistance, turnMagnitude } from "./geo"
import { resampleByDistance, SPEED_MS } from "./camera"
import type { GpxPoint, GpxTrack } from "./gpx"

// Ported from gpx-route-test/src/lib/keyframes.ts. Google-Earth-Studio-style
// keyframing: analyze the route, place keyframes at meaningful spots (even
// spacing + detected POIs) shaped by the preset, then interpolate the full
// Mapbox camera between them on a time axis with a cardinal spline.

export interface Keyframe {
  id: number
  t: number // seconds on the timeline
  lng: number
  lat: number
  zoom: number
  bearing: number
  pitch: number
}

export interface CamState {
  lng: number
  lat: number
  zoom: number
  bearing: number
  pitch: number
}

const clamp = (x: number, lo: number, hi: number) => Math.min(Math.max(x, lo), hi)

const TENSION = 0.5
const KF_BUDGET_M = 16_000
const MAX_KFS = 60
const MAX_POIS = 12
const DWELL_S = 10
const MAX_PAN_DPS = 15
const MAX_ZOOM_PS = 0.2 // zoom levels per second between keyframes
const MAX_PITCH_DPS = 4 // pitch degrees per second between keyframes

// Catmull-Rom via cubic Hermite with finite-difference tangents on uneven knots.
function hermite(p1: number, p2: number, m1: number, m2: number, s: number): number {
  const s2 = s * s
  const s3 = s2 * s
  return (2 * s3 - 3 * s2 + 1) * p1 + (s3 - 2 * s2 + s) * m1 + (-2 * s3 + 3 * s2) * p2 + (s3 - s2) * m2
}

function splineAt(ts: number[], vs: number[], i: number, t: number): number {
  const n = vs.length
  const t1 = ts[i]
  const t2 = ts[i + 1]
  const dt = t2 - t1
  const s = clamp((t - t1) / dt, 0, 1)
  const v0 = vs[Math.max(0, i - 1)]
  const v3 = vs[Math.min(n - 1, i + 2)]
  const t0 = ts[Math.max(0, i - 1)]
  const t3 = ts[Math.min(n - 1, i + 2)]
  const m1 = ((vs[i + 1] - v0) / Math.max(t2 - t0, 1e-9)) * dt * TENSION
  const m2 = ((v3 - vs[i]) / Math.max(t3 - t1, 1e-9)) * dt * TENSION
  return hermite(vs[i], vs[i + 1], m1, m2, s)
}

/** Interpolated camera at time t. Keyframes must be sorted by t. */
export function cameraAt(kfs: Keyframe[], t: number): CamState | null {
  if (kfs.length === 0) return null
  if (t <= kfs[0].t || kfs.length === 1) return kfs[0]
  const last = kfs[kfs.length - 1]
  if (t >= last.t) return last

  let i = 0
  while (kfs[i + 1].t < t) i++

  const ts = kfs.map((k) => k.t)
  const brg = [kfs[0].bearing]
  for (let j = 1; j < kfs.length; j++) brg.push(brg[j - 1] + ((kfs[j].bearing - kfs[j - 1].bearing + 540) % 360) - 180)

  return {
    lng: splineAt(ts, kfs.map((k) => k.lng), i, t),
    lat: splineAt(ts, kfs.map((k) => k.lat), i, t),
    zoom: splineAt(ts, kfs.map((k) => k.zoom), i, t),
    bearing: ((splineAt(ts, brg, i, t) % 360) + 360) % 360,
    pitch: splineAt(ts, kfs.map((k) => k.pitch), i, t),
  }
}

export type CinematicPreset =
  | "follow"
  | "first-person"
  | "fly-along"
  | "orbit"
  | "reveal"
  | "scenic"
  | "documentary"
  | "cinematic"
  | "relive"

interface Analysis {
  pts: GpxPoint[]
  cum: number[]
  total: number
  bearing: number[]
  ele: number[]
  pois: { k: number; kind: "turn" | "peak" }[]
}

const SAMPLE_M = 50

function analyzeRoute(track: GpxTrack, lookAhead: number, density: number): Analysis {
  const pts = resampleByDistance(track.points, SAMPLE_M)
  const n = pts.length
  const cum = [0]
  for (let i = 1; i < n; i++) cum.push(cum[i - 1] + haversineDistance(pts[i - 1], pts[i]))
  const ele = pts.map((p) => p.ele ?? 0)

  const bearing: number[] = []
  for (let i = 0; i < n; i++)
    bearing.push(bearingBetween(pts[Math.max(0, i - lookAhead)], pts[Math.min(n - 1, i + lookAhead)]))

  const minSep = Math.max(500, cum[n - 1] / (MAX_POIS * density))
  const localBrg = (i: number) => bearingBetween(pts[Math.max(0, i - 2)], pts[Math.min(n - 1, i + 2)])
  const pois: Analysis["pois"] = []
  let lastPoiAt = -Infinity
  for (let i = 4; i < n - 4; i++) {
    if (cum[i] - lastPoiAt < minSep) continue
    const turn = turnMagnitude(localBrg(i - 3), localBrg(i + 3))
    const win = ele.slice(Math.max(0, i - 10), Math.min(n, i + 11))
    const isPeak = ele[i] >= Math.max(...win) && ele[i] - Math.min(...win) > 30
    if (turn > 50) pois.push({ k: i, kind: "turn" })
    else if (isPeak) pois.push({ k: i, kind: "peak" })
    else continue
    lastPoiAt = cum[i]
  }
  return { pts, cum, total: cum[n - 1], bearing, ele, pois }
}

interface Style {
  zoom: number
  pitch: number
  side: number
  speed: number
  spacing: number
  lookAhead: number
}

const STYLES: Record<CinematicPreset, Style> = {
  follow: { zoom: 15.2, pitch: 66, side: 0, speed: 1, spacing: 400, lookAhead: 6 },
  "first-person": { zoom: 16, pitch: 74, side: 0, speed: 1.15, spacing: 300, lookAhead: 4 },
  "fly-along": { zoom: 14.8, pitch: 60, side: 80, speed: 1, spacing: 450, lookAhead: 8 },
  orbit: { zoom: 15, pitch: 62, side: 0, speed: 1, spacing: 450, lookAhead: 6 },
  reveal: { zoom: 14.6, pitch: 60, side: 0, speed: 1, spacing: 400, lookAhead: 6 },
  scenic: { zoom: 12.8, pitch: 52, side: 40, speed: 0.8, spacing: 600, lookAhead: 10 },
  documentary: { zoom: 14, pitch: 58, side: 0, speed: 0.9, spacing: 800, lookAhead: 12 },
  cinematic: { zoom: 15, pitch: 64, side: 0, speed: 1, spacing: 400, lookAhead: 6 },
  relive: { zoom: 15, pitch: 62, side: 0, speed: 1, spacing: 450, lookAhead: 8 },
}

const CINEMATIC_SHOTS = [
  { zoom: 12.6, pitch: 50, side: 30 },
  { zoom: 15.4, pitch: 68, side: 0 },
  { zoom: 14.6, pitch: 60, side: 85 },
  { zoom: 12.8, pitch: 52, side: -40 },
  { zoom: 15.2, pitch: 66, side: 0 },
]

export function generateKeyframes(
  track: GpxTrack,
  preset: CinematicPreset = "cinematic",
  startId = 1,
  density = 1,
): Keyframe[] {
  const base = STYLES[preset]
  const { pts, cum, total, bearing, pois, ele } = analyzeRoute(track, base.lookAhead, density)
  const n = pts.length

  const byK = new Map<number, "turn" | "peak" | undefined>()
  const count = clamp(Math.round((Math.min(total, KF_BUDGET_M) * density) / base.spacing), 3, MAX_KFS)
  for (let i = 0; i <= count; i++) byK.set(Math.min(n - 1, Math.round((i / count) * (n - 1))), undefined)
  for (const p of pois) byK.set(p.k, p.kind)
  const anchors = [...byK.entries()]
    .map(([k, poi]) => ({ k, poi }))
    .sort((a, b) => a.k - b.k)
    .filter(
      (a, i, all) =>
        i === 0 || i === all.length - 1 || a.poi || !all.some((o) => o.poi && Math.abs(cum[o.k] - cum[a.k]) < 200),
    )

  const kfs: Keyframe[] = []
  let id = startId
  let t = 0
  let prevK = anchors[0].k

  for (const a of anchors) {
    const k = a.k
    let { zoom, pitch, side, speed } = base
    if (preset === "cinematic") ({ zoom, pitch, side } = CINEMATIC_SHOTS[Math.floor((cum[k] / total) * 4.999)])

    if (a.poi === "peak") {
      zoom -= 0.8
      pitch -= 5
    }
    if (a.poi === "turn") speed *= 0.7

    if (preset === "reveal") {
      const f = Math.min(cum[k] / (total * 0.2), 1)
      zoom = 16.8 + (zoom - 16.8) * f
      pitch = 84 + (pitch - 84) * f
    }

    if (preset === "relive") {
      const f = Math.min(cum[k] / (total * 0.12), (total - cum[k]) / (total * 0.12), 1)
      zoom = 11.8 + (zoom - 11.8) * f
      pitch = 45 + (pitch - 45) * f
    }

    // Terrain-aware anti-clip via the route's own elevation envelope.
    let relief = 0
    const win = Math.round(1000 / SAMPLE_M)
    for (let j = Math.max(0, k - win); j <= Math.min(n - 1, k + win); j++) relief = Math.max(relief, ele[j] - ele[k])
    if (relief > 40) {
      pitch -= Math.min(24, (relief - 40) / 12)
      zoom -= Math.min(1, (relief - 40) / 400)
    }

    t += (cum[k] - cum[prevK]) / (SPEED_MS * speed)
    prevK = k
    kfs.push({ id: id++, t, lng: pts[k].lon, lat: pts[k].lat, zoom, bearing: (bearing[k] + side + 360) % 360, pitch })

    const orbits = (preset === "orbit" || preset === "cinematic") && a.poi === "peak"
    if (orbits) {
      for (const step of [120, 240, 360]) {
        t += DWELL_S
        kfs.push({
          id: id++,
          t,
          lng: pts[k].lon,
          lat: pts[k].lat,
          zoom: zoom + 0.5,
          bearing: (bearing[k] + side + step + 360) % 360,
          pitch,
        })
      }
    }
  }

  // Rescale so playback finishes when the constant-speed route marker does.
  if (t > 0) {
    const markerDur = ((resampleByDistance(track.points, 15).length - 1) * 15) / SPEED_MS
    const s = markerDur / t
    for (const k of kfs) k.t *= s
  }

  // Hard ceiling on camera change rate between keyframes — bearing pan, plus
  // zoom/pitch so dense keyframes can't make the framing flutter shot-to-shot.
  // Deliberate sweeps (reveal/relive) move far slower than these limits.
  for (let i = 1; i < kfs.length; i++) {
    const dt = kfs[i].t - kfs[i - 1].t
    const delta = ((kfs[i].bearing - kfs[i - 1].bearing + 540) % 360) - 180
    const maxD = MAX_PAN_DPS * dt
    kfs[i].bearing = (kfs[i - 1].bearing + clamp(delta, -maxD, maxD) + 360) % 360
    kfs[i].zoom = kfs[i - 1].zoom + clamp(kfs[i].zoom - kfs[i - 1].zoom, -MAX_ZOOM_PS * dt, MAX_ZOOM_PS * dt)
    kfs[i].pitch = kfs[i - 1].pitch + clamp(kfs[i].pitch - kfs[i - 1].pitch, -MAX_PITCH_DPS * dt, MAX_PITCH_DPS * dt)
  }

  return kfs
}
