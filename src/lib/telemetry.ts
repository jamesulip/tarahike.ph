import { analyzeRoute, sampleRouteAtT, type RoutePoint } from "./routeAnalysis"
import type { GpxTrack } from "./gpx"

// Telemetry series for the data overlay widgets (and their export compositing):
// a downsampled elevation profile for the graph, plus a smoothed speed series
// derived from the GPX timestamps when the track has them. Pure — no Vue.

export interface ProfilePoint {
  t: number // distance fraction 0–1
  ele: number
}

export interface Telemetry {
  route: RoutePoint[] // analyzeRoute output, kept for sampleRouteAtT
  profile: ProfilePoint[] // ~240 samples for the elevation graph
  eleMin: number
  eleMax: number
  totalDistM: number
  hasTime: boolean
  /** km/h by distance fraction, smoothed over a ≥60 s centered window; null = no GPX timestamps. */
  speedByT: { t: number; kmh: number }[] | null
}

const PROFILE_SAMPLES = 240
const SPEED_WINDOW_MS = 60_000

export function buildTelemetry(track: GpxTrack): Telemetry {
  const { route, meta } = analyzeRoute(track)
  const totalDistM = route[route.length - 1].distM

  const profile: ProfilePoint[] = []
  for (let i = 0; i <= PROFILE_SAMPLES; i++) {
    const t = i / PROFILE_SAMPLES
    profile.push({ t, ele: sampleRouteAtT(route, t).ele })
  }
  let eleMin = Infinity
  let eleMax = -Infinity
  for (const p of profile) {
    eleMin = Math.min(eleMin, p.ele)
    eleMax = Math.max(eleMax, p.ele)
  }

  // Speed at each source point: widen a centered window until it spans ≥60 s of
  // recorded time, then average distance/time across it — GPS pace is far too
  // noisy point-to-point to display raw.
  let speedByT: Telemetry["speedByT"] = null
  if (meta.hasTime) {
    const times = track.points.map((p) => p.time!)
    speedByT = route.map((p, i) => {
      let j = i
      let k = i
      while (times[k] - times[j] < SPEED_WINDOW_MS && (j > 0 || k < route.length - 1)) {
        if (j > 0) j--
        if (k < route.length - 1) k++
      }
      const dtMs = times[k] - times[j]
      const dM = route[k].distM - route[j].distM
      return { t: p.t, kmh: dtMs > 0 ? (dM / dtMs) * 3600 : 0 }
    })
  }

  return { route, profile, eleMin, eleMax, totalDistM, hasTime: meta.hasTime, speedByT }
}

const cache = new WeakMap<GpxTrack, Telemetry>()

/** Memoized per track object — the editor calls this every frame. */
export function telemetryForTrack(track: GpxTrack): Telemetry {
  let t = cache.get(track)
  if (!t) {
    t = buildTelemetry(track)
    cache.set(track, t)
  }
  return t
}

export interface TelemetrySample {
  ele: number
  distM: number
  speedKmh: number | null
  gradePct: number
}

/** Instantaneous readouts at a route progress fraction (0–1). */
export function telemetryAt(tele: Telemetry, progress: number): TelemetrySample {
  const p = Math.min(Math.max(progress, 0), 1)
  const at = sampleRouteAtT(tele.route, p)
  let speedKmh: number | null = null
  const s = tele.speedByT
  if (s) {
    // binary search the speed series by distance fraction, lerp between neighbours
    let lo = 0
    let hi = s.length - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (s[mid].t <= p) lo = mid
      else hi = mid
    }
    const span = s[hi].t - s[lo].t
    const f = span > 0 ? (p - s[lo].t) / span : 0
    speedKmh = s[lo].kmh + (s[hi].kmh - s[lo].kmh) * Math.min(Math.max(f, 0), 1)
  }
  return { ele: at.ele, distM: at.distM, speedKmh, gradePct: at.gradient * 100 }
}
