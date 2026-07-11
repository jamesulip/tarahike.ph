import { createRouter, createWebHistory } from "vue-router"
import { track } from "@/composables/useRoute"
import { restored } from "@/composables/usePersistence"

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", name: "upload", component: () => import("@/pages/UploadPage.vue") },
    { path: "/preview", name: "preview", component: () => import("@/pages/PreviewPage.vue") },
    { path: "/editor", name: "editor", component: () => import("@/pages/EditorPage.vue") },
  ],
})

// Preview/editor need a loaded track. Wait for the IndexedDB restore first so a
// refresh keeps the saved project; bounce to upload only if there's still none.
router.beforeEach(async (to) => {
  await restored
  if (to.name !== "upload" && !track.value) return { name: "upload" }
})
