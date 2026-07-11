// Minimal JPEG EXIF reader — just what media alignment needs: the GPS fix and
// the capture time. Hand-rolled (the exifr dep was declined); JPEG APP1 only,
// so HEIC/PNG/videos return null and callers fall back to the file timestamp.

export interface ExifData {
  lat?: number
  lon?: number
  timeMs?: number
}

const TAG_EXIF_IFD = 0x8769
const TAG_GPS_IFD = 0x8825
const TAG_DATETIME = 0x0132
const TAG_DATETIME_ORIGINAL = 0x9003
const TAG_GPS_LAT_REF = 0x0001
const TAG_GPS_LAT = 0x0002
const TAG_GPS_LON_REF = 0x0003
const TAG_GPS_LON = 0x0004

export async function readExif(file: File): Promise<ExifData | null> {
  try {
    // EXIF lives in the first APP1 segment, always near the start of the file.
    const buf = await file.slice(0, 256 * 1024).arrayBuffer()
    return parseJpeg(new DataView(buf))
  } catch {
    return null
  }
}

function parseJpeg(v: DataView): ExifData | null {
  if (v.byteLength < 12 || v.getUint16(0) !== 0xffd8) return null // not a JPEG
  let off = 2
  while (off + 4 <= v.byteLength) {
    if (v.getUint8(off) !== 0xff) return null
    const marker = v.getUint8(off + 1)
    if (marker === 0xd9 || marker === 0xda) return null // image data starts — no EXIF
    const size = v.getUint16(off + 2)
    if (marker === 0xe1 && size >= 16 && ascii(v, off + 4, 4) === "Exif") return parseTiff(v, off + 10)
    off += 2 + size
  }
  return null
}

interface Entry {
  type: number
  count: number
  at: number // absolute offset of the value bytes
}

const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 }

function parseTiff(v: DataView, base: number): ExifData | null {
  const order = v.getUint16(base)
  if (order !== 0x4949 && order !== 0x4d4d) return null
  const le = order === 0x4949
  if (v.getUint16(base + 2, le) !== 42) return null

  const ifd0 = readIfd(v, base, base + v.getUint32(base + 4, le), le)
  const out: ExifData = {}

  const gpsPtr = ifd0.get(TAG_GPS_IFD)
  if (gpsPtr) {
    const gps = readIfd(v, base, base + v.getUint32(gpsPtr.at, le), le)
    const lat = coord(v, gps.get(TAG_GPS_LAT), le)
    const lon = coord(v, gps.get(TAG_GPS_LON), le)
    if (lat !== null && lon !== null) {
      out.lat = str(v, gps.get(TAG_GPS_LAT_REF)) === "S" ? -lat : lat
      out.lon = str(v, gps.get(TAG_GPS_LON_REF)) === "W" ? -lon : lon
    }
  }

  const exifPtr = ifd0.get(TAG_EXIF_IFD)
  const exifIfd = exifPtr ? readIfd(v, base, base + v.getUint32(exifPtr.at, le), le) : ifd0
  const stamp = parseDate(str(v, exifIfd.get(TAG_DATETIME_ORIGINAL)) ?? str(v, ifd0.get(TAG_DATETIME)))
  if (stamp !== null) out.timeMs = stamp

  return out.lat !== undefined || out.timeMs !== undefined ? out : null
}

function readIfd(v: DataView, base: number, ifdOff: number, le: boolean): Map<number, Entry> {
  const entries = new Map<number, Entry>()
  if (ifdOff < base || ifdOff + 2 > v.byteLength) return entries
  const n = v.getUint16(ifdOff, le)
  for (let i = 0; i < n; i++) {
    const e = ifdOff + 2 + i * 12
    if (e + 12 > v.byteLength) break
    const type = v.getUint16(e + 2, le)
    const count = v.getUint32(e + 4, le)
    const size = (TYPE_SIZE[type] ?? 1) * count
    const at = size <= 4 ? e + 8 : base + v.getUint32(e + 8, le)
    if (at + size <= v.byteLength) entries.set(v.getUint16(e, le), { type, count, at })
  }
  return entries
}

function ascii(v: DataView, at: number, len: number): string {
  let s = ""
  for (let i = 0; i < len; i++) s += String.fromCharCode(v.getUint8(at + i))
  return s
}

/** ASCII entry value, trimmed of its NUL terminator. */
function str(v: DataView, e?: Entry): string | null {
  if (!e || e.type !== 2 || e.count < 1) return null
  return ascii(v, e.at, e.count).replace(/\0+$/, "")
}

/** GPS latitude/longitude: three RATIONALs — degrees, minutes, seconds. */
function coord(v: DataView, e: Entry | undefined, le: boolean): number | null {
  if (!e || e.type !== 5 || e.count < 3) return null
  const r = (i: number) => v.getUint32(e.at + i * 8, le) / (v.getUint32(e.at + i * 8 + 4, le) || 1)
  const deg = r(0) + r(1) / 60 + r(2) / 3600
  return Number.isFinite(deg) ? deg : null
}

/** "YYYY:MM:DD HH:MM:SS" (camera-local, no zone) → epoch ms in local time. */
function parseDate(s: string | null): number | null {
  const m = s?.match(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/)
  if (!m) return null
  const t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime()
  return Number.isNaN(t) ? null : t
}
