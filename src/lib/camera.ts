import { haversineDistance } from "./geo"
import type { GpxPoint } from "./gpx"

// Arc-length resampling used by the keyframe generator (ported from
// gpx-route-test/src/lib/camera.ts — only the pieces keyframes.ts needs).

export const SPEED_MS = 16 // constant playback speed along the route

const clamp = (x: number, lo: number, hi: number) => Math.min(Math.max(x, lo), hi)
const lerp = (a: number, b: number, f: number) => a + (b - a) * f

function lerpPoint(a: GpxPoint, b: GpxPoint, f: number): GpxPoint {
  return {
    lat: lerp(a.lat, b.lat, f),
    lon: lerp(a.lon, b.lon, f),
    ele: a.ele !== undefined && b.ele !== undefined ? lerp(a.ele, b.ele, f) : (a.ele ?? b.ele),
    time: a.time !== undefined && b.time !== undefined ? lerp(a.time, b.time, f) : a.time,
  }
}

/** Resample a polyline to evenly-spaced points — the camera's arc-length base. */
export function resampleByDistance(points: GpxPoint[], stepM: number): GpxPoint[] {
  const n = points.length
  if (n < 2 || stepM <= 0) return points.slice()
  const cum = new Array<number>(n)
  cum[0] = 0
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + haversineDistance(points[i - 1], points[i])
  const total = cum[n - 1]

  const out: GpxPoint[] = []
  let k = 0
  for (let target = 0; target <= total + 1e-6; target += stepM) {
    while (k < n - 2 && cum[k + 1] < target) k++
    const segLen = cum[k + 1] - cum[k]
    const f = segLen > 0 ? clamp((target - cum[k]) / segLen, 0, 1) : 0
    out.push(lerpPoint(points[k], points[k + 1], f))
  }
  return out.length >= 2 ? out : points.slice()
}
