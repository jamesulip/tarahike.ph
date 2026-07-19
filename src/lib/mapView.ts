import maplibregl, { type Map as MapLibreMap } from "maplibre-gl"

interface DepthTransform {
  lngLatToCameraDepth(lngLat: maplibregl.LngLat, elevation: number): number
}

/** True when the location would genuinely render in front of the camera.
 * `map.project` happily "projects" points behind a tilted camera to mirrored
 * screen positions (and 3D terrain makes unproject round-trips unreliable — a
 * pixel's ray can hit a foreground slope far from the queried point), so ask
 * the transform for the point's camera depth instead: in-frustum points sit in
 * (0, 1); behind-camera ones land at ≥ 1. Keeps the route dot and media
 * markers from being stamped at phantom positions when a free-framed keyframe
 * looks away from them. */
export function inFrontOfCamera(map: MapLibreMap, lngLat: [number, number]): boolean {
  const tr = (map as unknown as { transform?: DepthTransform }).transform
  if (!tr?.lngLatToCameraDepth) return true // API drift — better to draw than to vanish
  const ll = maplibregl.LngLat.convert(lngLat)
  const elevation = map.queryTerrainElevation(ll) ?? 0
  const depth = tr.lngLatToCameraDepth(ll, elevation)
  return depth > 0 && depth < 1
}
