import type { Keyframe } from "./keyframes"
import type { RouteMedia } from "@/composables/useRoute"

// IndexedDB store for the single in-progress project. One record ("current")
// holds the raw GPX text plus everything derived state can't rebuild: media
// metadata, chosen preset, and the edited keyframe timeline. Best-effort —
// callers catch failures (private browsing, quota) and carry on in-memory.

export interface SavedProject {
  gpxText: string
  gpxName: string
  presetIdx: number
  media: RouteMedia[]
  timelineKey: string | null // useKeyframes' initializedFor — null = editor never opened
  keyframes: Keyframe[]
  density: number
  videoSec: number | null // target video length; null = real time
  savedAt: number
}

const DB_NAME = "tarahike"
const STORE = "project"
const MEDIA_STORE = "mediaFiles" // media id → Blob, written once at upload (not on every autosave)
const KEY = "current"

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE)
      if (!db.objectStoreNames.contains(MEDIA_STORE)) db.createObjectStore(MEDIA_STORE)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function run<T>(storeName: string, mode: IDBTransactionMode, op: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb()
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = op(db.transaction(storeName, mode).objectStore(storeName))
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
  } finally {
    db.close()
  }
}

export async function saveProject(p: SavedProject): Promise<void> {
  await run(STORE, "readwrite", (s) => s.put(p, KEY))
}

export async function loadProject(): Promise<SavedProject | null> {
  return (await run(STORE, "readonly", (s) => s.get(KEY) as IDBRequest<SavedProject | undefined>)) ?? null
}

export async function clearProject(): Promise<void> {
  await run(STORE, "readwrite", (s) => s.delete(KEY))
  await run(MEDIA_STORE, "readwrite", (s) => s.clear())
}

export async function saveMediaBlob(id: number, blob: Blob): Promise<void> {
  await run(MEDIA_STORE, "readwrite", (s) => s.put(blob, id))
}

export async function loadMediaBlob(id: number): Promise<Blob | null> {
  return (await run(MEDIA_STORE, "readonly", (s) => s.get(id) as IDBRequest<Blob | undefined>)) ?? null
}

export async function deleteMediaBlob(id: number): Promise<void> {
  await run(MEDIA_STORE, "readwrite", (s) => s.delete(id))
}

export async function clearMediaBlobs(): Promise<void> {
  await run(MEDIA_STORE, "readwrite", (s) => s.clear())
}
