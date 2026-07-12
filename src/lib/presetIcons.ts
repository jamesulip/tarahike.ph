import { Activity, Clapperboard, Eye, Film, Hand, Maximize, Mountain, Navigation, Orbit, Plane } from "@lucide/vue"
import type { Component } from "vue"

// Maps a camera preset key to its lucide glyph. Single source shared by the
// Upload preset row and the Preview grid picker.
export const PRESET_ICON: Record<string, Component> = {
  follow: Navigation,
  "first-person": Eye,
  "fly-along": Plane,
  orbit: Orbit,
  reveal: Maximize,
  scenic: Mountain,
  documentary: Film,
  relive: Clapperboard,
  strava: Activity,
  manual: Hand,
}
