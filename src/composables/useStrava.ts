// Shared Strava connection state — athlete session, the fetched activity list,
// and the import action. Module-level refs like useRoute/useKeyframes, so the
// upload screen and the picker drawer stay in sync.
import { ref } from "vue"
import {
  completeStravaAuth,
  listStravaActivities,
  loadStravaAuth,
  stravaActivityGpx,
  stravaAuthorizeUrl,
  stravaConfigured,
  stravaDeauthorize,
  type StravaActivity,
  type StravaAthlete,
} from "@/lib/strava"
import { gpxError, importGpx, track } from "@/composables/useRoute"

export { stravaConfigured }
export type { StravaActivity }

const PAGE_SIZE = 30

export const stravaAthlete = ref<StravaAthlete | null>(loadStravaAuth()?.athlete ?? null)
export const stravaActivities = ref<StravaActivity[]>([])
export const stravaError = ref<string | null>(null)
export const loadingActivities = ref(false)
export const hasMoreActivities = ref(true)
export const importingId = ref<number | null>(null)

let page = 0

/** Send the user to Strava's consent screen (full-page redirect). */
export function connectStrava() {
  stravaError.value = null
  try {
    location.href = stravaAuthorizeUrl()
  } catch (e) {
    stravaError.value = e instanceof Error ? e.message : "Couldn't start Strava sign-in."
  }
}

/** Handle the OAuth redirect back to /new. Returns true when the query held a
 * Strava callback (caller then cleans the URL and opens the picker). */
export async function handleStravaCallback(query: URLSearchParams): Promise<boolean> {
  if (query.get("error")) {
    stravaError.value = "Strava access was declined."
    return true
  }
  const code = query.get("code")
  if (!code) return false
  try {
    const auth = await completeStravaAuth(code, query.get("state"))
    stravaAthlete.value = auth.athlete
  } catch (e) {
    stravaError.value = e instanceof Error ? e.message : "Strava sign-in failed."
  }
  return true
}

/** Forget the connection (revokes app access on Strava, best-effort). */
export async function disconnectStrava() {
  stravaAthlete.value = null
  stravaActivities.value = []
  hasMoreActivities.value = true
  page = 0
  await stravaDeauthorize()
}

/** Fetch the next page of activities (or the first — call with reset). */
export async function loadStravaActivities(reset = false) {
  if (loadingActivities.value) return
  if (reset) {
    page = 0
    stravaActivities.value = []
    hasMoreActivities.value = true
  }
  if (!hasMoreActivities.value) return
  loadingActivities.value = true
  stravaError.value = null
  try {
    const batch = await listStravaActivities(page + 1, PAGE_SIZE)
    page++
    stravaActivities.value = [...stravaActivities.value, ...batch]
    hasMoreActivities.value = batch.length === PAGE_SIZE
  } catch (e) {
    stravaError.value = e instanceof Error ? e.message : "Couldn't load activities."
    if (!loadStravaAuth()) stravaAthlete.value = null // session was invalidated
  } finally {
    loadingActivities.value = false
  }
}

/** Pull the activity's GPS streams and load them as this project's route.
 * Returns true on success (the track is set; the upload screen advances). */
export async function importStravaActivity(activity: StravaActivity): Promise<boolean> {
  if (importingId.value !== null) return false
  importingId.value = activity.id
  stravaError.value = null
  try {
    const { gpxText, fileName } = await stravaActivityGpx(activity)
    await importGpx(new File([gpxText], fileName)) // reports failures via gpxError, doesn't throw
    if (!track.value) {
      stravaError.value = gpxError.value ?? "Couldn't import that activity."
      return false
    }
    return true
  } catch (e) {
    stravaError.value = e instanceof Error ? e.message : "Couldn't import that activity."
    if (!loadStravaAuth()) stravaAthlete.value = null // session was invalidated
    return false
  } finally {
    importingId.value = null
  }
}
