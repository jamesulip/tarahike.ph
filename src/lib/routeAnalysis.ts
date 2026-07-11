// Route analysis + small spherical geometry, ported from the local reference
// app (src/lib/{geo,gpx}.js). Turns a parsed GpxTrack into the enriched route
// array the camera presets consume — cumulative distance, per-point bearing,
// smoothed gradient, and POI detection (summits/turns/vistas). Coordinates use
// `lng` (Mapbox-native) throughout this map layer.
import type { GpxTrack } from "./gpx"

const R_EARTH = 6371000
const toRad = (deg: number) => (deg * Math.PI) / 180
const toDeg = (rad: number) => (rad * 180) / Math.PI

export interface LngLat {
  lat: number
  lng: number
}

export function haversineDistance(a: LngLat, b: LngLat): number {
  const dLat = toRad(b.lat - a.lat)
  const dLng = toRad(b.lng - a.lng)
  const la1 = toRad(a.lat)
  const la2 = toRad(b.lat)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2
  return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(h)))
}

export function bearingDeg(a: LngLat, b: LngLat): number {
  const la1 = toRad(a.lat)
  const la2 = toRad(b.lat)
  const dLng = toRad(b.lng - a.lng)
  const y = Math.sin(dLng) * Math.cos(la2)
  const x = Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(dLng)
  return (toDeg(Math.atan2(y, x)) + 360) % 360
}

/** Destination point given a start, bearing (deg), distance (m). */
export function destinationPoint(start: LngLat, bearing: number, distance: number): LngLat {
  const dR = distance / R_EARTH
  const brng = toRad(bearing)
  const la1 = toRad(start.lat)
  const lo1 = toRad(start.lng)
  const la2 = Math.asin(Math.sin(la1) * Math.cos(dR) + Math.cos(la1) * Math.sin(dR) * Math.cos(brng))
  const lo2 = lo1 + Math.atan2(Math.sin(brng) * Math.sin(dR) * Math.cos(la1), Math.cos(dR) - Math.sin(la1) * Math.sin(la2))
  return { lat: toDeg(la2), lng: ((toDeg(lo2) + 540) % 360) - 180 }
}

export const lerp = (a: number, b: number, f: number) => a + (b - a) * f
/** Shortest-path lerp between two angles in degrees. */
export function lerpAngle(a: number, b: number, f: number): number {
  const diff = ((b - a + 540) % 360) - 180
  return (a + diff * f + 360) % 360
}
export const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v))

export type PoiType = "start" | "end" | "summit" | "turn" | "vista" | null

export interface RoutePoint {
  lng: number
  lat: number
  ele: number
  distM: number
  t: number
  bearing: number
  gradient: number
  isPOI: boolean
  poiType: PoiType
}

export interface RouteMeta {
  distanceKm: number
  elevationGainM: number
  elevationLossM: number
  durationSec: number | null
  hasTime: boolean
  bbox: { minLat: number; maxLat: number; minLng: number; maxLng: number }
}

// Rolling-average smoother for elevation/gradient noise.
function smooth(values: number[], window = 5): number[] {
  const half = Math.floor(window / 2)
  return values.map((_, i) => {
    const lo = Math.max(0, i - half)
    const hi = Math.min(values.length - 1, i + half)
    let sum = 0
    for (let j = lo; j <= hi; j++) sum += values[j]
    return sum / (hi - lo + 1)
  })
}

const SUMMIT_WINDOW = 6
const TURN_BEARING_THRESHOLD_DEG = 45
const TURN_SPAN_M = 60

export function analyzeRoute(track: GpxTrack): { route: RoutePoint[]; meta: RouteMeta } {
  const src = track.points.map((p) => ({ lat: p.lat, lng: p.lon, ele: p.ele ?? 0, time: p.time }))
  if (src.length < 2) throw new Error("GPX track needs at least two points.")

  const smoothedEle = smooth(src.map((p) => p.ele), 5)

  const distM = [0]
  for (let i = 1; i < src.length; i++) distM.push(distM[i - 1] + haversineDistance(src[i - 1], src[i]))
  const totalDistM = distM[distM.length - 1]

  const bearings = src.map((p, i) =>
    i < src.length - 1 ? bearingDeg(p, src[i + 1]) : bearingDeg(src[i - 1], p),
  )

  let gainM = 0
  let lossM = 0
  for (let i = 1; i < smoothedEle.length; i++) {
    const d = smoothedEle[i] - smoothedEle[i - 1]
    if (d > 0) gainM += d
    else lossM += -d
  }

  const gradient = smoothedEle.map((e, i) => {
    if (i === 0) return 0
    const run = distM[i] - distM[i - 1]
    return run > 0 ? (e - smoothedEle[i - 1]) / run : 0
  })

  const hasTime = src.every((p) => p.time !== undefined)
  const durationSec = hasTime ? (src[src.length - 1].time! - src[0].time!) / 1000 : null

  const poiType: PoiType[] = new Array(src.length).fill(null)
  poiType[0] = "start"
  poiType[src.length - 1] = "end"

  // Summits: local maxima in smoothed elevation.
  for (let i = SUMMIT_WINDOW; i < src.length - SUMMIT_WINDOW; i++) {
    let isMax = true
    for (let j = i - SUMMIT_WINDOW; j <= i + SUMMIT_WINDOW; j++) {
      if (j !== i && smoothedEle[j] >= smoothedEle[i]) {
        isMax = false
        break
      }
    }
    if (isMax) poiType[i] = "summit"
  }

  // Turns: bearing change over a short distance (switchbacks).
  for (let i = 1; i < src.length; i++) {
    if (poiType[i]) continue
    let j = i
    while (j > 0 && distM[i] - distM[j] < TURN_SPAN_M) j--
    if (j === i) continue
    const diff = Math.abs(((bearings[i] - bearings[j] + 540) % 360) - 180)
    if (diff > TURN_BEARING_THRESHOLD_DEG) poiType[i] = "turn"
  }

  // Vistas: local relief proxy.
  const RELIEF_WINDOW = 10
  for (let i = RELIEF_WINDOW; i < src.length - RELIEF_WINDOW; i++) {
    if (poiType[i]) continue
    let minE = Infinity
    let maxE = -Infinity
    for (let j = i - RELIEF_WINDOW; j <= i + RELIEF_WINDOW; j++) {
      minE = Math.min(minE, smoothedEle[j])
      maxE = Math.max(maxE, smoothedEle[j])
    }
    if (maxE - minE > 40 && smoothedEle[i] > (minE + maxE) / 2) poiType[i] = "vista"
  }

  const route: RoutePoint[] = src.map((p, i) => ({
    lng: p.lng,
    lat: p.lat,
    ele: smoothedEle[i],
    distM: distM[i],
    t: totalDistM > 0 ? distM[i] / totalDistM : 0,
    bearing: bearings[i],
    gradient: gradient[i],
    isPOI: !!poiType[i],
    poiType: poiType[i],
  }))

  const lats = src.map((p) => p.lat)
  const lngs = src.map((p) => p.lng)
  return {
    route,
    meta: {
      distanceKm: totalDistM / 1000,
      elevationGainM: Math.round(gainM),
      elevationLossM: Math.round(lossM),
      durationSec,
      hasTime,
      bbox: { minLat: Math.min(...lats), maxLat: Math.max(...lats), minLng: Math.min(...lngs), maxLng: Math.max(...lngs) },
    },
  }
}

/** Interpolate the enriched route at a distance fraction t in [0,1]. */
export function sampleRouteAtT(route: RoutePoint[], t: number): RoutePoint {
  const tc = clamp(t, 0, 1)
  if (tc <= route[0].t) return route[0]
  for (let i = 1; i < route.length; i++) {
    if (tc <= route[i].t) {
      const a = route[i - 1]
      const b = route[i]
      const span = b.t - a.t
      const f = span > 0 ? (tc - a.t) / span : 0
      return {
        lng: a.lng + (b.lng - a.lng) * f,
        lat: a.lat + (b.lat - a.lat) * f,
        ele: a.ele + (b.ele - a.ele) * f,
        distM: a.distM + (b.distM - a.distM) * f,
        t: tc,
        bearing: a.bearing,
        gradient: a.gradient,
        isPOI: false,
        poiType: null,
      }
    }
  }
  return route[route.length - 1]
}

/** Suggested cinematic video duration (sec) — demo pacing, clamped 22–90. */
export function suggestedVideoDurationSec(distanceKm: number): number {
  return Math.round(clamp(22 + distanceKm * 2.4, 22, 90))
}

export const formatDistanceKm = (km: number) => `${km.toFixed(1)} km`
export const formatElevation = (m: number) => `${m >= 0 ? "+" : ""}${Math.round(m)} m`
export function formatDuration(totalSec: number): string {
  const s = Math.round(totalSec)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`
}
