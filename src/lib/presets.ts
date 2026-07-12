// The camera presets shown in the UI (Upload preset row + Preview grid).
// `key` maps to CinematicPreset in keyframes.ts and to glyphs in presetIcons.ts.
// Only APPEND here — presetIdx is persisted per project as an index into this
// list (usePersistence remaps older saves via presetKey).
export interface CameraPreset {
  key: string
  name: string
  tag: string
  desc: string
}

export const CAMERA_PRESETS: CameraPreset[] = [
  { key: "follow", name: "Follow", tag: "Default", desc: "Trails behind at a fixed distance and height." },
  { key: "first-person", name: "First Person", tag: "POV", desc: "Low over the trail, looking down the path ahead." },
  { key: "fly-along", name: "Fly Along", tag: "Chase", desc: "Parallels the route from a steady altitude." },
  { key: "orbit", name: "Orbit", tag: "Feature", desc: "Circles a fixed point — summits, viewpoints." },
  { key: "reveal", name: "Reveal", tag: "Intro", desc: "Pulls back wide, then pushes toward the start." },
  { key: "scenic", name: "Scenic", tag: "Vista", desc: "Biases toward detected viewpoints along the way." },
  { key: "documentary", name: "Documentary", tag: "Edited", desc: "Cuts between shots keyed to climbs and POIs." },
  { key: "relive", name: "Relive", tag: "Chase", desc: "Dives in from a wide overview, chases the dot, pulls back out." },
  { key: "strava", name: "Strava", tag: "Calm", desc: "High, steady glide with slow, even pans." },
]

// Not a generated shot style: start from a blank timeline and frame every
// keyframe yourself in the editor. Kept out of CAMERA_PRESETS so the Upload
// preset-count row stays honest; the Preview grid appends it.
export const MANUAL_PRESET: CameraPreset = {
  key: "manual",
  name: "Manual",
  tag: "Custom",
  desc: "You set the camera and drop keyframes yourself.",
}
