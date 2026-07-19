<script setup lang="ts">
// Projects home — Screen 0, desktop/web redesign. A widescreen gallery: sticky
// top bar, a "Welcome back" band with lifetime stats + a Continue card for the
// last-open project, and a searchable/sortable/filterable project grid (or list).
// Card thumbnails draw the project's real route silhouette from its stored GPX
// (decorative — no static-map imagery). All open/delete behavior matches the
// original: tap opens the editor if a timeline exists, else preview; trash has an
// inline confirm; "New project" starts a draft and heads to the upload flow.
import { computed, onMounted, ref } from "vue"
import { useRouter } from "vue-router"
import { LayoutGrid, List, Mountain, Pencil, Play, Plus, Route as RouteIcon, Search, Trash2 } from "@lucide/vue"
import { Button } from "@/components/ui/button"
import { activeProjectId, deleteProject, openProject, projects, refreshProjects, startDraft } from "@/composables/usePersistence"
import type { StoredProject } from "@/lib/projectStore"

const router = useRouter()
const confirmId = ref<string | null>(null)

const q = ref("")
const filter = ref<"all" | "timeline" | "draft">("all")
const sort = ref<"recent" | "name" | "distance">("recent")
const view = ref<"grid" | "list">("grid")

onMounted(refreshProjects)

function newProject() {
  startDraft()
  router.push({ name: "upload" })
}

async function open(p: StoredProject) {
  if (await openProject(p.id)) router.push({ name: p.timelineKey ? "editor" : "preview" })
}

async function remove(id: string) {
  confirmId.value = null
  await deleteProject(id)
}

// The last-open project (restored on startup) — the "Continue" card.
const resumeProject = computed(() => projects.value.find((p) => p.id === activeProjectId.value) ?? null)

// Lifetime stats — all derived from stored summaries (no fabricated metrics).
const totalDistanceKm = computed(() => projects.value.reduce((s, p) => s + (p.summary?.distanceM ?? 0), 0) / 1000)
const totalAscentM = computed(() => projects.value.reduce((s, p) => s + (p.summary?.ascentM ?? 0), 0))

const visible = computed(() => {
  let list = projects.value
  const query = q.value.trim().toLowerCase()
  if (query) list = list.filter((p) => p.name.toLowerCase().includes(query))
  if (filter.value === "draft") list = list.filter((p) => !p.timelineKey)
  else if (filter.value === "timeline") list = list.filter((p) => !!p.timelineKey)
  const out = [...list]
  if (sort.value === "name") out.sort((a, b) => a.name.localeCompare(b.name))
  else if (sort.value === "distance") out.sort((a, b) => (b.summary?.distanceM ?? 0) - (a.summary?.distanceM ?? 0))
  else out.sort((a, b) => b.savedAt - a.savedAt)
  return out
})

const km = (m: number) => `${(m / 1000).toFixed(1)} km`
const ascent = (m: number) => `+${Math.round(m)} m`
const when = (ts: number) => new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" })

// ---- decorative cover: hashed gradient hue + the real route silhouette --------
function hash(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return h
}
const COVER_HUES = [95, 150, 205, 30, 268, 175, 45]
function coverStyle(id: string) {
  const hue = COVER_HUES[hash(id) % COVER_HUES.length]
  return { background: `linear-gradient(150deg, hsl(${hue} 30% 44%), hsl(150 34% 17%))` }
}

// Parse trkpt lat/lon straight from the stored GPX and fit a normalized path into
// a 300×140 box (north up). Memoized per project — cheap, and it's their actual
// route, not a stand-in. Returns null when the text has too few points to draw.
const thumbCache = new Map<string, string | null>()
function routeThumb(id: string, gpxText: string): string | null {
  if (thumbCache.has(id)) return thumbCache.get(id)!
  let d: string | null = null
  try {
    const pts: [number, number][] = []
    for (const tag of gpxText.match(/<trkpt\b[^>]*>/g) ?? []) {
      const la = tag.match(/lat="(-?\d+(?:\.\d+)?)"/)
      const lo = tag.match(/lon="(-?\d+(?:\.\d+)?)"/)
      if (la && lo) pts.push([parseFloat(lo[1]), parseFloat(la[1])]) // [x=lon, y=lat]
    }
    if (pts.length >= 2) {
      const step = Math.max(1, Math.floor(pts.length / 64))
      const s = pts.filter((_, i) => i % step === 0)
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
      for (const [x, y] of s) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
      const W = 300, H = 140, pad = 22
      const spanX = maxX - minX || 1, spanY = maxY - minY || 1
      const scale = Math.min((W - 2 * pad) / spanX, (H - 2 * pad) / spanY)
      const ox = (W - spanX * scale) / 2, oy = (H - spanY * scale) / 2
      d = s
        .map(([x, y], i) => `${i ? "L" : "M"}${(ox + (x - minX) * scale).toFixed(1)} ${(H - (oy + (y - minY) * scale)).toFixed(1)}`)
        .join(" ")
    }
  } catch {
    d = null // unparseable GPX — cover falls back to the gradient + glyph
  }
  thumbCache.set(id, d)
  return d
}
</script>

<template>
  <div class="flex min-h-screen w-full flex-col bg-background">
    <!-- top bar -->
    <nav class="sticky top-0 z-20 border-b border-border bg-background/80 backdrop-blur">
      <div class="mx-auto flex h-[62px] w-full max-w-6xl items-center gap-4 px-5 sm:px-8">
        <div class="flex items-center gap-2.5 font-serif text-[16px] font-bold text-foreground">
          <span class="flex size-[30px] items-center justify-center rounded-[9px] bg-primary text-primary-foreground shadow-[0_2px_8px_hsl(16_58%_45%/0.4)]">
            <Mountain :size="16" />
          </span>
          tarahike<span class="font-medium text-muted-foreground">.ph</span>
        </div>
        <div class="flex-1"></div>
        <Button variant="primary" size="sm" @click="newProject">
          <Plus :size="14" />
          New project
        </Button>
      </div>
    </nav>

    <main class="mx-auto w-full max-w-6xl flex-1 px-5 pb-20 sm:px-8">
      <!-- empty state -->
      <div v-if="!projects.length" class="flex flex-1 flex-col items-center justify-center gap-3 py-32 text-center">
        <div class="flex size-14 items-center justify-center rounded-full bg-muted text-primary">
          <Mountain :size="26" />
        </div>
        <div>
          <div class="font-serif text-[18px] font-semibold text-foreground">No projects yet</div>
          <div class="mt-1 text-[13px] text-muted-foreground">Load a GPX track and turn the hike into a flyover.</div>
        </div>
        <Button variant="primary" size="md" class="mt-2" @click="newProject">
          <Plus :size="15" />
          Start your first project
        </Button>
      </div>

      <template v-else>
        <!-- welcome + continue band -->
        <section class="grid gap-5 py-8 lg:grid-cols-[1.1fr_1fr]">
          <div class="flex flex-col justify-center">
            <h1 class="font-serif text-[30px] font-semibold tracking-[-0.01em] text-foreground">
              {{ resumeProject ? "Welcome back" : "Projects" }}
            </h1>
            <p class="mt-1.5 max-w-md text-[14px] text-muted-foreground">
              Turn a hike into a cinematic flyover. Pick up where you left off, or drop a new GPX to start.
            </p>
            <div class="mt-6 grid grid-cols-3 gap-3">
              <div class="rounded-[12px] border border-border bg-card p-3.5">
                <div class="font-serif text-[22px] font-semibold leading-none text-foreground">{{ projects.length }}</div>
                <div class="mt-1.5 text-[11px] font-medium text-muted-foreground">{{ projects.length === 1 ? "Route" : "Routes" }}</div>
              </div>
              <div class="rounded-[12px] border border-border bg-card p-3.5">
                <div class="font-serif text-[22px] font-semibold leading-none text-foreground">{{ totalDistanceKm.toFixed(1) }} km</div>
                <div class="mt-1.5 text-[11px] font-medium text-muted-foreground">Total distance</div>
              </div>
              <div class="rounded-[12px] border border-border bg-card p-3.5">
                <div class="font-serif text-[22px] font-semibold leading-none text-foreground">{{ ascent(totalAscentM) }}</div>
                <div class="mt-1.5 text-[11px] font-medium text-muted-foreground">Total ascent</div>
              </div>
            </div>
          </div>

          <!-- continue card (last-open project) -->
          <div
            v-if="resumeProject"
            class="group relative flex min-h-[210px] cursor-pointer flex-col justify-end overflow-hidden rounded-[16px] border border-border text-white shadow-[0_12px_32px_-8px_rgba(0,0,0,0.35)]"
            @click="open(resumeProject)"
          >
            <div class="absolute inset-0" :style="coverStyle(resumeProject.id)"></div>
            <svg
              v-if="routeThumb(resumeProject.id, resumeProject.gpxText)"
              class="absolute inset-0 h-full w-full" viewBox="0 0 300 140" preserveAspectRatio="xMidYMid meet"
            >
              <path :d="routeThumb(resumeProject.id, resumeProject.gpxText)!" fill="none" stroke="rgba(0,0,0,0.3)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" />
              <path :d="routeThumb(resumeProject.id, resumeProject.gpxText)!" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" opacity="0.9" />
            </svg>
            <div class="absolute inset-0 bg-gradient-to-b from-transparent via-transparent to-[rgba(8,14,10,0.82)]"></div>
            <div class="absolute left-4 right-4 top-4 flex items-center justify-between">
              <span class="rounded-full bg-white/20 px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider backdrop-blur">Continue</span>
              <span class="text-[12px] text-white/80">Updated {{ when(resumeProject.savedAt) }}</span>
            </div>
            <div class="relative p-5">
              <h3 class="font-serif text-[20px] font-semibold">{{ resumeProject.name }}</h3>
              <div class="mt-1 flex gap-2.5 text-[12.5px] tabular-nums text-white/85">
                <template v-if="resumeProject.summary">
                  <span>{{ km(resumeProject.summary.distanceM) }}</span>
                  <span>{{ ascent(resumeProject.summary.ascentM) }}</span>
                </template>
                <span>{{ resumeProject.media.length }} media</span>
              </div>
              <div class="mt-3.5">
                <Button variant="primary" size="sm" @click.stop="open(resumeProject)">
                  <component :is="resumeProject.timelineKey ? Pencil : Play" :size="14" />
                  {{ resumeProject.timelineKey ? "Continue editing" : "Open preview" }}
                </Button>
              </div>
            </div>
          </div>
        </section>

        <!-- toolbar -->
        <div class="flex flex-wrap items-center gap-3 pb-4">
          <h2 class="font-serif text-[19px] font-semibold text-foreground">Your projects</h2>
          <span class="text-[13px] text-muted-foreground">{{ visible.length }} {{ visible.length === 1 ? "route" : "routes" }}</span>
          <div class="flex-1"></div>

          <!-- search -->
          <div class="flex items-center gap-2 rounded-[10px] border border-border bg-card px-3 py-2">
            <Search :size="15" class="text-muted-foreground" />
            <input
              v-model="q"
              type="text"
              placeholder="Search routes"
              class="w-32 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground sm:w-40"
            />
          </div>

          <!-- filter chips -->
          <div class="flex gap-1.5">
            <button
              v-for="f in (['all', 'timeline', 'draft'] as const)"
              :key="f"
              class="rounded-[9px] border px-3 py-2 text-[12.5px] font-semibold capitalize transition-colors"
              :class="filter === f ? 'border-primary/30 bg-primary/10 text-primary' : 'border-border bg-card text-muted-foreground hover:text-foreground'"
              @click="filter = f"
            >
              {{ f === "all" ? "All" : f === "timeline" ? "Edited" : "Drafts" }}
            </button>
          </div>

          <!-- sort -->
          <select
            v-model="sort"
            class="cursor-pointer rounded-[9px] border border-border bg-card px-3 py-2 text-[12.5px] font-semibold text-foreground outline-none"
            aria-label="Sort projects"
          >
            <option value="recent">Sort: Recent</option>
            <option value="name">Sort: Name</option>
            <option value="distance">Sort: Distance</option>
          </select>

          <!-- grid / list -->
          <div class="flex gap-1 rounded-[9px] bg-muted p-[3px]">
            <button
              class="flex size-[30px] items-center justify-center rounded-[7px] transition-colors"
              :class="view === 'grid' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground'"
              aria-label="Grid view" @click="view = 'grid'"
            >
              <LayoutGrid :size="15" />
            </button>
            <button
              class="flex size-[30px] items-center justify-center rounded-[7px] transition-colors"
              :class="view === 'list' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground'"
              aria-label="List view" @click="view = 'list'"
            >
              <List :size="15" />
            </button>
          </div>
        </div>

        <!-- GRID -->
        <div v-if="view === 'grid'" class="grid grid-cols-1 gap-4 pb-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          <!-- new project tile -->
          <button
            class="flex min-h-[200px] flex-col items-center justify-center rounded-[15px] border border-dashed border-border bg-card p-6 text-center text-muted-foreground transition-colors hover:border-primary/55 hover:bg-primary/[0.04]"
            @click="newProject"
          >
            <span class="mb-3 flex size-12 items-center justify-center rounded-full bg-primary/12 text-primary">
              <Plus :size="22" />
            </span>
            <span class="text-[14px] font-semibold text-foreground">New project</span>
            <span class="mt-0.5 text-[12px]">Import a GPX to start</span>
          </button>

          <div
            v-for="p in visible"
            :key="p.id"
            class="group relative cursor-pointer overflow-hidden rounded-[15px] border border-border bg-card transition-all hover:-translate-y-[3px] hover:shadow-[0_12px_32px_-8px_rgba(0,0,0,0.35)]"
            @click="open(p)"
          >
            <div class="relative h-32 overflow-hidden" :style="coverStyle(p.id)">
              <svg v-if="routeThumb(p.id, p.gpxText)" class="absolute inset-0 h-full w-full" viewBox="0 0 300 140" preserveAspectRatio="xMidYMid meet">
                <path :d="routeThumb(p.id, p.gpxText)!" fill="none" stroke="rgba(0,0,0,0.3)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" />
                <path :d="routeThumb(p.id, p.gpxText)!" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" opacity="0.9" />
              </svg>
              <RouteIcon v-else :size="26" class="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-white/60" />

              <span
                class="absolute left-2.5 top-2.5 rounded-[6px] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide backdrop-blur"
                :class="p.timelineKey ? 'bg-primary/90 text-primary-foreground' : 'bg-white/85 text-muted-foreground'"
              >
                {{ p.timelineKey ? "Edited" : "Draft" }}
              </span>

              <!-- delete (hover) with inline confirm -->
              <button
                v-if="confirmId !== p.id"
                class="absolute right-2.5 top-2.5 flex size-7 items-center justify-center rounded-[8px] bg-white/90 text-foreground opacity-0 shadow-sm transition-all hover:text-destructive group-hover:opacity-100"
                :aria-label="`Delete ${p.name}`"
                @click.stop="confirmId = p.id"
              >
                <Trash2 :size="14" />
              </button>
              <button
                v-else
                class="absolute right-2.5 top-2.5 rounded-full bg-destructive px-3 py-1 text-[11px] font-semibold text-white shadow-sm"
                @click.stop="remove(p.id)"
              >
                Delete
              </button>
            </div>
            <div class="p-3">
              <div class="truncate text-[14px] font-semibold text-foreground">{{ p.name }}</div>
              <div class="mt-1 flex flex-wrap gap-x-2.5 text-[11.5px] tabular-nums text-muted-foreground">
                <template v-if="p.summary">
                  <span>{{ km(p.summary.distanceM) }}</span>
                  <span>{{ ascent(p.summary.ascentM) }}</span>
                </template>
                <span>{{ p.media.length }} media</span>
              </div>
              <div class="mt-1.5 text-[10.5px] text-muted-foreground/80">Updated {{ when(p.savedAt) }}</div>
            </div>
          </div>

          <div v-if="!visible.length" class="col-span-full py-16 text-center text-[13px] text-muted-foreground">
            No routes match “{{ q }}”.
          </div>
        </div>

        <!-- LIST -->
        <div v-else class="flex flex-col gap-2 pb-8">
          <div
            v-for="p in visible"
            :key="p.id"
            class="group flex cursor-pointer items-center gap-3.5 rounded-[14px] border border-border bg-card p-2.5 transition-colors hover:bg-muted/50"
            @click="open(p)"
          >
            <div class="relative size-16 shrink-0 overflow-hidden rounded-[10px]" :style="coverStyle(p.id)">
              <svg v-if="routeThumb(p.id, p.gpxText)" class="absolute inset-0 h-full w-full" viewBox="0 0 300 140" preserveAspectRatio="xMidYMid meet">
                <path :d="routeThumb(p.id, p.gpxText)!" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" opacity="0.9" />
              </svg>
              <RouteIcon v-else :size="18" class="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-white/60" />
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2">
                <span class="truncate text-[13.5px] font-semibold text-foreground">{{ p.name }}</span>
                <span
                  class="shrink-0 rounded-[5px] px-1.5 py-px text-[9.5px] font-bold uppercase tracking-wide"
                  :class="p.timelineKey ? 'bg-primary/15 text-primary' : 'bg-muted text-muted-foreground'"
                >
                  {{ p.timelineKey ? "Edited" : "Draft" }}
                </span>
              </div>
              <div class="mt-0.5 flex flex-wrap gap-x-2.5 text-[11.5px] tabular-nums text-muted-foreground">
                <template v-if="p.summary">
                  <span>{{ km(p.summary.distanceM) }}</span>
                  <span>{{ ascent(p.summary.ascentM) }}</span>
                </template>
                <span>{{ p.media.length }} media</span>
                <span class="text-muted-foreground/80">· Updated {{ when(p.savedAt) }}</span>
              </div>
            </div>
            <button
              v-if="confirmId !== p.id"
              class="flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              :aria-label="`Delete ${p.name}`"
              @click.stop="confirmId = p.id"
            >
              <Trash2 :size="15" />
            </button>
            <button
              v-else
              class="shrink-0 rounded-full bg-destructive/10 px-3 py-1.5 text-[11px] font-semibold text-destructive"
              @click.stop="remove(p.id)"
            >
              Delete
            </button>
          </div>

          <div v-if="!visible.length" class="py-16 text-center text-[13px] text-muted-foreground">
            No routes match “{{ q }}”.
          </div>
        </div>
      </template>
    </main>
  </div>
</template>
