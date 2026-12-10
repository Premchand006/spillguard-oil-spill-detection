// Detection history kept in the browser (IndexedDB), with the overlay and
// mask PNGs stored next to each record.

const DB_NAME = "spillguard";
const DB_VERSION = 1;
const STORE = "detections";
const LEGACY_KEY = "spillguard_history"; // localStorage key used by the first web build

let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE, { keyPath: "id", autoIncrement: true });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).then(migrateLegacy).catch((err) => {
    dbPromise = null;
    throw err;
  });
  return dbPromise;
}

function tx(db, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const result = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(result && "result" in result ? result.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error("Storage transaction aborted"));
  });
}

// One-time import of history saved by the first web build. Best effort: a
// failure is logged and never blocks the store.
async function migrateLegacy(db) {
  let legacy = null;
  try { legacy = JSON.parse(localStorage.getItem(LEGACY_KEY) || "null"); } catch { /* unreadable or disabled */ }
  if (Array.isArray(legacy) && legacy.length) {
    try {
      await tx(db, "readwrite", (s) => legacy.forEach((r) => s.add(r)));
    } catch (err) {
      console.warn("Could not import earlier history", err);
    }
  }
  try { localStorage.removeItem(LEGACY_KEY); } catch { /* storage disabled */ }
  return db;
}

/** Save a record with its overlay and mask blobs. Resolves to the new id. */
export async function addDetection(record, overlay, mask) {
  const db = await open();
  return tx(db, "readwrite", (s) => s.add({ ...record, overlay, mask }));
}

/** All records, oldest first. */
export async function listDetections() {
  const db = await open();
  return tx(db, "readonly", (s) => s.getAll());
}

export async function clearDetections() {
  const db = await open();
  return tx(db, "readwrite", (s) => s.clear());
}
