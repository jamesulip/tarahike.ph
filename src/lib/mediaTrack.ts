// Build a GPX track from the media themselves — the no-GPX import fallback.
// Photo EXIF GPS fixes give the geometry; capture timestamps (EXIF
// DateTimeOriginal, else file mtime) give the order. The result is plain GPX
// text fed through the same importGpx/parseGpx pipeline as a real file, so
// validation and downstream behavior stay identical. Media without GPS (videos,
// HEIC/PNG) can't contribute geometry — they align to the built track by
// timestamp afterwards, exactly like they would on an imported GPX.

import { readExif } from "./exif"

export interface MediaTrackResult {
  gpxText: string
  name: string
  gpsCount: number // how many files carried a usable GPS fix
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

/** GPX text from the files' GPS fixes ordered by capture time, or null when
 * fewer than two files carry GPS (no geometry to build a route from). */
export async function buildGpxFromMedia(files: File[], name = "Photo route"): Promise<MediaTrackResult | null> {
  const pts: { lat: number; lon: number; timeMs: number }[] = []
  for (const f of files) {
    if (!f.type.startsWith("image")) continue // videos carry no EXIF here (JPEG-only reader)
    const exif = await readExif(f)
    if (exif?.lat === undefined || exif.lon === undefined) continue
    pts.push({ lat: exif.lat, lon: exif.lon, timeMs: exif.timeMs ?? f.lastModified })
  }
  if (pts.length < 2) return null
  pts.sort((a, b) => a.timeMs - b.timeMs)

  const trkpts = pts
    .map(
      (p) =>
        `      <trkpt lat="${p.lat.toFixed(7)}" lon="${p.lon.toFixed(7)}"><time>${new Date(p.timeMs).toISOString()}</time></trkpt>`,
    )
    .join("\n")
  const gpxText = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="tarahike" xmlns="http://www.topografix.com/GPX/1/1">
  <trk>
    <name>${esc(name)}</name>
    <trkseg>
${trkpts}
    </trkseg>
  </trk>
</gpx>
`
  return { gpxText, name, gpsCount: pts.length }
}
