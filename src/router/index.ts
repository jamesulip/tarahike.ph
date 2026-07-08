import { createRouter, createWebHistory } from "vue-router"
import UploadPage from "@/pages/UploadPage.vue"

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", name: "upload", component: UploadPage },
  ],
})
