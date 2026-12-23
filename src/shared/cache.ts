import { CACHE_DB_NAME, CACHE_DB_VERSION, CACHE_STORE_NAME } from "./constants";
import type { CacheEntry } from "./types";

let dbPromise: Promise<IDBDatabase> | null = null;

function openCacheDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(CACHE_DB_NAME, CACHE_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(CACHE_STORE_NAME)) {
        db.createObjectStore(CACHE_STORE_NAME, { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB open failed"));
  });
  return dbPromise;
}

export function makeCacheKey(
  bvid: string,
  cid: string,
  modelVersion: string
): string {
  return `${bvid}:${cid}:${modelVersion}`;
}

export async function getCachedEntry(
  bvid: string,
  cid: string,
  modelVersion: string
): Promise<CacheEntry | null> {
  const db = await openCacheDb();
  const key = makeCacheKey(bvid, cid, modelVersion);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CACHE_STORE_NAME, "readonly");
    const req = tx.objectStore(CACHE_STORE_NAME).get(key);
    req.onsuccess = () => resolve((req.result as CacheEntry | undefined) ?? null);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB get failed"));
  });
}

export async function putCachedEntry(entry: CacheEntry): Promise<void> {
  const db = await openCacheDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CACHE_STORE_NAME, "readwrite");
    const req = tx.objectStore(CACHE_STORE_NAME).put(entry);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error("IndexedDB put failed"));
  });
}

export async function clearAllCache(): Promise<void> {
  const db = await openCacheDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CACHE_STORE_NAME, "readwrite");
    const req = tx.objectStore(CACHE_STORE_NAME).clear();
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error("IndexedDB clear failed"));
  });
}
