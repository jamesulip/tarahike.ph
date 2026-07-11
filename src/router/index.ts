import { createRouter, createWebHistory } from "vue-router"
import { track } from "@/composables/useRoute"

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", name: "upload", component: () => import("@/pages/UploadPage.vue") },
    { path: "/preview", name: "preview", component: () => import("@/pages/PreviewPage.vue") },
    { path: "/editor", name: "editor", component: () => import("@/pages/EditorPage.vue") },
  ],
})

// Preview/editor need a loaded track; bounce to upload otherwise (deep link / refresh).
router.beforeEach((to) => {
  if (to.name !== "upload" && !track.value) return { name: "upload" }
})
