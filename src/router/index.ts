import { createRouter, createWebHistory } from "vue-router"
import { track } from "@/composables/useRoute"
import { restored } from "@/composables/usePersistence"

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", name: "projects", component: () => import("@/pages/ProjectsPage.vue") },
    { path: "/new", name: "upload", component: () => import("@/pages/UploadPage.vue") },
    { path: "/preview", name: "preview", component: () => import("@/pages/PreviewPage.vue") },
    { path: "/editor", name: "editor", component: () => import("@/pages/EditorPage.vue") },
    { path: "/export", name: "export", component: () => import("@/pages/ExportPage.vue") },
  ],
})

// Preview/editor need a loaded track. Wait for the IndexedDB restore first so a
// refresh keeps the last-open project; bounce to the project list if none loads.
router.beforeEach(async (to) => {
  await restored
  if (to.name !== "projects" && to.name !== "upload" && !track.value) return { name: "projects" }
})
