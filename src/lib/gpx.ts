import { haversineDistance } from "./geo"

export interface GpxPoint {
  lon: number
  lat: number
  ele?: number
  time?: number // epoch ms
}

export interface GpxBounds {
  west: number
  south: number
  east: number
  north: number
}

export interface GpxTrack {
  name: string
  points: GpxPoint[]
  bounds: GpxBounds
}

// Stationary-break removal. When you stop and mill around, GPS keeps logging
// jittery points in a small area. A run that stays within STOP_RADIUS_M for at
// least STOP_MIN_SEC (or STOP_MIN_POINTS when there's no time data) is a break —
// collapse it to a single point so it doesn't pollute the route or camera path.
const STOP_RADIUS_M = 12
const STOP_MIN_SEC = 20
const STOP_MIN_POINTS = 8

function centroid(points: GpxPoint[], a: number, b: number): GpxPoint {
  let lat = 0
  let lon = 0
  let ele = 0
  let eleN = 0
  for (let k = a; k <= b; k++) {
    lat += points[k].lat
    lon += points[k].lon
    if (points[k].ele !== undefined) {
      ele += points[k].ele!
      eleN++
    }
  }
  const c = b - a + 1
  return { lat: lat / c, lon: lon / c, ele: eleN ? ele / eleN : undefined, time: points[a].time }
}

export function cleanTrack(points: GpxPoint[]): GpxPoint[] {
  const out: GpxPoint[] = []
  const n = points.length
  let i = 0
  while (i < n) {
    // Extend a run while it stays within the stop radius of its anchor.
    let j = i
    while (j + 1 < n && haversineDistance(points[i], points[j + 1]) <= STOP_RADIUS_M) j++

    const dwellSec =
      points[i].time !== undefined && points[j].time !== undefined
        ? (points[j].time! - points[i].time!) / 1000
        : undefined
    const isStop = j > i && (dwellSec !== undefined ? dwellSec >= STOP_MIN_SEC : j - i + 1 >= STOP_MIN_POINTS)

    if (isStop) {
      out.push(centroid(points, i, j))
      i = j + 1
    } else {
      out.push(points[i])
      i++
    }
  }
  return out
}

export function computeBounds(points: GpxPoint[]): GpxBounds {
  let west = Infinity
  let south = Infinity
  let east = -Infinity
  let north = -Infinity
  for (const p of points) {
    west = Math.min(west, p.lon)
    east = Math.max(east, p.lon)
    south = Math.min(south, p.lat)
    north = Math.max(north, p.lat)
  }
  return { west, south, east, north }
}

export function parseGpx(xml: string, name = "route"): GpxTrack {
  const doc = new DOMParser().parseFromString(xml, "application/xml")
  if (doc.querySelector("parsererror")) throw new Error("Could not parse GPX — malformed XML.")

  const points: GpxPoint[] = []
  for (const trkpt of doc.querySelectorAll("trkpt")) {
    const lat = Number(trkpt.getAttribute("lat"))
    const lon = Number(trkpt.getAttribute("lon"))
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue
    const ele = trkpt.querySelector("ele")?.textContent
    const time = trkpt.querySelector("time")?.textContent
    const t = time ? Date.parse(time) : NaN
    points.push({ lon, lat, ele: ele ? Number(ele) : undefined, time: Number.isNaN(t) ? undefined : t })
  }

  if (points.length === 0) throw new Error("No track points found in GPX file.")
  const cleaned = cleanTrack(points)
  // Prefer the embedded track name (Strava imports and most exports carry one)
  // over the filename fallback.
  const trkName = doc.querySelector("trk > name")?.textContent?.trim()
  return { name: trkName || name, points: cleaned, bounds: computeBounds(cleaned) }
}

/** Running haversine sum in metres; cum[0] = 0, length = points.length. */
export function cumulativeDistances(points: GpxPoint[]): number[] {
  const cum = [0]
  for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + haversineDistance(points[i - 1], points[i]))
  return cum
}

export function trackStats(track: GpxTrack): { distanceM: number; ascentM: number; durationSec?: number } {
  const { points } = track
  const cum = cumulativeDistances(points)
  let ascentM = 0
  for (let i = 1; i < points.length; i++) {
    const d = (points[i].ele ?? NaN) - (points[i - 1].ele ?? NaN)
    if (d > 0) ascentM += d
  }
  const first = points[0]?.time
  const last = points[points.length - 1]?.time
  const durationSec = first !== undefined && last !== undefined ? (last - first) / 1000 : undefined
  return { distanceM: cum[cum.length - 1] ?? 0, ascentM, durationSec }
}

/**
 * Snap a GPS coordinate (photo EXIF) to the nearest track point by distance.
 * Returns null when the nearest point is over maxM away — the shot wasn't
 * taken on this route, so the caller falls back to time alignment.
 */
export function alignByLocation(
  track: GpxTrack,
  cum: number[],
  lat: number,
  lon: number,
  maxM = 1000,
): { index: number; distanceM: number; progress: number } | null {
  let best = -1
  let bestD = Infinity
  track.points.forEach((p, i) => {
    const d = haversineDistance(p, { lat, lon })
    if (d < bestD) {
      bestD = d
      best = i
    }
  })
  if (best < 0 || bestD > maxM) return null
  const total = cum[cum.length - 1] || 1
  return { index: best, distanceM: cum[best], progress: cum[best] / total }
}

/**
 * Snap an epoch-ms timestamp to the nearest track point by time.
 * Returns null when no point carries a time (can't align by timestamp), or when
 * the nearest point is further than `maxGapMs` away — a photo from a different
 * day must stay unplaced rather than pile up at the track's start/end.
 * `cum` is passed in so a batch of media shares one cumulativeDistances() pass.
 */
export function alignByTime(
  track: GpxTrack,
  cum: number[],
  epochMs: number,
  maxGapMs = 30 * 60 * 1000,
): { index: number; distanceM: number; progress: number } | null {
  let best = -1
  let bestGap = Infinity
  track.points.forEach((p, i) => {
    if (p.time === undefined) return
    const gap = Math.abs(p.time - epochMs)
    if (gap < bestGap) {
      bestGap = gap
      best = i
    }
  })
  if (best < 0 || bestGap > maxGapMs) return null
  const total = cum[cum.length - 1] || 1
  return { index: best, distanceM: cum[best], progress: cum[best] / total }
}
