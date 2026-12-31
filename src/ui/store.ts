/** Persistence: small state in localStorage, the GTFS zip in IndexedDB. */

const DB = "geo-game-helper";
const STORE = "files";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

type SavedFiles = { name: string; files: { name: string; data: Uint8Array }[] };
export const saveFile = (key: string, value: SavedFiles) => saveValue(key, value);
export const loadFile = (key: string) => loadValue<Partial<SavedFiles>>(key);

export async function saveValue(key: string, value: unknown): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Storage is a convenience only.
  }
}

export async function loadValue<T>(key: string): Promise<T | undefined> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const req = db.transaction(STORE).objectStore(STORE).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return undefined;
  }
}

export function saveJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(`${DB}:${key}`, JSON.stringify(value));
  } catch {
    // ignore quota errors
  }
}

export function loadJson<T>(key: string): T | undefined {
  try {
    const s = localStorage.getItem(`${DB}:${key}`);
    return s ? (JSON.parse(s) as T) : undefined;
  } catch {
    return undefined;
  }
}
