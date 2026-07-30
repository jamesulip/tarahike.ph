// Strava integration — OAuth (authorization-code flow) + activity import.
// Pure client-side: the token exchange runs in the browser using the app's own
// API credentials from Vite env (VITE_STRAVA_CLIENT_ID / VITE_STRAVA_CLIENT_SECRET).
// Strava has no PKCE, so the secret ships in the bundle — fine for a personal
// deployment where the owner registers their own Strava API app; don't reuse a
// shared secret on a public host. Activities become plain GPX text fed through
// the same importGpx/parseGpx pipeline as an uploaded file.

const CLIENT_ID = import.meta.env.VITE_STRAVA_CLIENT_ID as string | undefined
const CLIENT_SECRET = import.meta.env.VITE_STRAVA_CLIENT_SECRET as string | undefined

/** True when both Strava API credentials are present in the env. */
export const stravaConfigured = !!CLIENT_ID && !!CLIENT_SECRET

const AUTH_KEY = "tarahike:strava:auth"
const STATE_KEY = "tarahike:strava:state"

export interface StravaAthlete {
  id: number
  firstname: string
  lastname: string
  profile?: string // avatar URL
}

export interface StravaAuth {
  accessToken: string
  refreshToken: string
  expiresAt: number // epoch seconds
  athlete: StravaAthlete
}

export interface StravaActivity {
  id: number
  name: string
  sportType: string // "Hike", "Run", "Ride", ...
  distanceM: number
  ascentM: number
  movingSec: number
  startDate: string // ISO
  hasGps: boolean // trainer/manual activities carry no track
}

// --- token storage (localStorage; best-effort like the rest of persistence) ---

export function loadStravaAuth(): StravaAuth | null {
  try {
    const raw = localStorage.getItem(AUTH_KEY)
    if (!raw) return null
    const a = JSON.parse(raw) as StravaAuth
    return a.accessToken && a.refreshToken ? a : null
  } catch {
    return null
  }
}

function saveAuth(auth: StravaAuth) {
  try {
    localStorage.setItem(AUTH_KEY, JSON.stringify(auth))
  } catch {
    // storage unavailable — the session still works until reload
  }
}

export function clearStravaAuth() {
  try {
    localStorage.removeItem(AUTH_KEY)
  } catch {
    // storage unavailable — nothing to clear
  }
}

// --- OAuth ---

/** Where Strava sends the user back: the project-setup screen. Strava only
 * validates the domain (Authorization Callback Domain), not the path. */
function redirectUri() {
  return `${location.origin}/new`
}

/** Build the Strava authorize URL (and stash a CSRF state). Caller navigates. */
export function stravaAuthorizeUrl(): string {
  if (!CLIENT_ID) throw new Error("Strava isn't configured — set VITE_STRAVA_CLIENT_ID and VITE_STRAVA_CLIENT_SECRET.")
  const state = crypto.randomUUID()
  try {
    sessionStorage.setItem(STATE_KEY, state)
  } catch {
    // storage unavailable — state check degrades gracefully on return
  }
  const q = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: redirectUri(),
    response_type: "code",
    approval_prompt: "auto",
    scope: "read,activity:read_all",
    state,
  })
  return `https://www.strava.com/oauth/authorize?${q}`
}

interface TokenResponse {
  access_token: string
  refresh_token: string
  expires_at: number
  athlete?: StravaAthlete
}

/** Turn a Strava error response into a human-readable Error. The one every new
 * developer hits: apps are "Inactive" until the owning account has an active
 * Strava subscription (Developer Program Standard Tier requirement). */
async function httpError(res: Response, fallback: string): Promise<Error> {
  try {
    const body = await res.clone().json()
    const e = body?.errors?.[0]
    if (e?.resource === "Application" && e?.code === "Inactive")
      return new Error("Your Strava API app is inactive — Strava requires a subscription on the app owner's account. Reactivate it at strava.com/settings/api.")
    if (typeof body?.message === "string" && body.message) return new Error(`${fallback} — ${body.message}.`)
  } catch {
    // body wasn't JSON — fall through to the generic message
  }
  return new Error(`${fallback} (${res.status}).`)
}

async function tokenRequest(params: Record<string, string>): Promise<TokenResponse> {
  if (!CLIENT_ID || !CLIENT_SECRET) throw new Error("Strava isn't configured — set VITE_STRAVA_CLIENT_ID and VITE_STRAVA_CLIENT_SECRET.")
  const res = await fetch("https://www.strava.com/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, ...params }),
  })
  if (!res.ok) throw await httpError(res, "Strava sign-in failed")
  return res.json()
}

/** Exchange the ?code from the OAuth redirect for tokens. Returns the auth. */
export async function completeStravaAuth(code: string, state: string | null): Promise<StravaAuth> {
  let expected: string | null = null
  try {
    expected = sessionStorage.getItem(STATE_KEY)
    sessionStorage.removeItem(STATE_KEY)
  } catch {
    // storage unavailable — skip the state check
  }
  if (expected && state !== expected) throw new Error("Strava sign-in didn't match this session — try again.")
  const t = await tokenRequest({ grant_type: "authorization_code", code })
  if (!t.athlete) throw new Error("Strava sign-in failed — no athlete returned.")
  const auth: StravaAuth = {
    accessToken: t.access_token,
    refreshToken: t.refresh_token,
    expiresAt: t.expires_at,
    athlete: t.athlete,
  }
  saveAuth(auth)
  return auth
}

/** Current access token, refreshed when within a minute of expiry.
 * Clears stored auth (and rethrows) when the refresh is rejected. */
async function validToken(): Promise<string> {
  const auth = loadStravaAuth()
  if (!auth) throw new Error("Not connected to Strava.")
  if (auth.expiresAt - 60 > Date.now() / 1000) return auth.accessToken
  try {
    const t = await tokenRequest({ grant_type: "refresh_token", refresh_token: auth.refreshToken })
    const next: StravaAuth = { ...auth, accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: t.expires_at }
    saveAuth(next)
    return next.accessToken
  } catch (e) {
    clearStravaAuth()
    throw e
  }
}

/** Revoke the app's access (best-effort) and forget the stored tokens. */
export async function stravaDeauthorize() {
  const auth = loadStravaAuth()
  clearStravaAuth()
  if (!auth) return
  try {
    await fetch(`https://www.strava.com/oauth/deauthorize?access_token=${encodeURIComponent(auth.accessToken)}`, { method: "POST" })
  } catch {
    // network failure — tokens are already forgotten locally
  }
}

// --- API ---

async function api<T>(path: string): Promise<T> {
  const token = await validToken()
  const res = await fetch(`https://www.strava.com/api/v3${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (res.status === 401) {
    clearStravaAuth()
    throw new Error("Strava session expired — connect again.")
  }
  if (res.status === 429) throw new Error("Strava rate limit reached — try again in a few minutes.")
  if (!res.ok) throw await httpError(res, "Strava request failed")
  return res.json()
}

interface RawActivity {
  id: number
  name: string
  sport_type?: string
  type?: string
  distance: number
  total_elevation_gain: number
  moving_time: number
  start_date: string
  start_latlng?: number[]
  map?: { summary_polyline?: string | null }
}

/** One page of the athlete's activities, newest first. */
export async function listStravaActivities(page = 1, perPage = 30): Promise<StravaActivity[]> {
  const raw = await api<RawActivity[]>(`/athlete/activities?page=${page}&per_page=${perPage}`)
  return raw.map((a) => ({
    id: a.id,
    name: a.name,
    sportType: a.sport_type ?? a.type ?? "Workout",
    distanceM: a.distance,
    ascentM: a.total_elevation_gain,
    movingSec: a.moving_time,
    startDate: a.start_date,
    hasGps: !!a.map?.summary_polyline || (a.start_latlng?.length ?? 0) > 0,
  }))
}

interface Stream<T> {
  data: T[]
}
interface ActivityStreams {
  latlng?: Stream<[number, number]>
  altitude?: Stream<number>
  time?: Stream<number> // seconds since start
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

/** Fetch an activity's GPS streams and render them as GPX text, so the import
 * flows through the exact same pipeline as an uploaded file. */
export async function stravaActivityGpx(activity: StravaActivity): Promise<{ gpxText: string; fileName: string }> {
  const streams = await api<ActivityStreams>(
    `/activities/${activity.id}/streams?keys=latlng,altitude,time&key_by_type=true`,
  )
  const latlng = streams.latlng?.data
  if (!latlng?.length) throw new Error("That activity has no GPS track.")
  const alt = streams.altitude?.data
  const time = streams.time?.data
  const startMs = Date.parse(activity.startDate)

  const trkpts = latlng
    .map(([lat, lon], i) => {
      const ele = alt?.[i] !== undefined ? `<ele>${alt[i].toFixed(1)}</ele>` : ""
      const t = time?.[i] !== undefined ? `<time>${new Date(startMs + time[i] * 1000).toISOString()}</time>` : ""
      return `      <trkpt lat="${lat.toFixed(7)}" lon="${lon.toFixed(7)}">${ele}${t}</trkpt>`
    })
    .join("\n")

  const gpxText = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="tarahike (Strava import)" xmlns="http://www.topografix.com/GPX/1/1">
  <trk>
    <name>${esc(activity.name)}</name>
    <trkseg>
${trkpts}
    </trkseg>
  </trk>
</gpx>
`
  const slug = activity.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "strava_activity"
  return { gpxText, fileName: `${slug}.gpx` }
}
