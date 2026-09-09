const DB_NAME = 'gwen-pwa-drafts';
const STORE = 'drafts';
const VERSION = 1;
const LS_KEY = 'gwen.pwa.uploadDrafts.v1';
/** localStorage is a last-resort fallback; quota is a few MB. Never dump a 15 MB scan there. */
const LS_MAX_BYTES = 1_500_000;
const MAX_DRAFTS = 20;

export type UploadDraftRecord = {
  id: string;
  name: string;
  type: string;
  lastModified: number;
  bytes: ArrayBuffer;
  savedAt: number;
};

type LsDraft = {
  id: string;
  name: string;
  type: string;
  lastModified: number;
  bytesB64: string;
  savedAt: number;
};

function bufToB64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function b64ToBuf(b64: string): ArrayBuffer {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function readLs(): UploadDraftRecord[] {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as LsDraft[];
    return parsed.map((row) => ({
      id: row.id,
      name: row.name,
      type: row.type,
      lastModified: row.lastModified,
      bytes: b64ToBuf(row.bytesB64),
      savedAt: row.savedAt,
    }));
  } catch {
    return [];
  }
}

function writeLs(rows: UploadDraftRecord[]): void {
  const payload: LsDraft[] = rows.map((row) => ({
    id: row.id,
    name: row.name,
    type: row.type,
    lastModified: row.lastModified,
    bytesB64: bufToB64(row.bytes),
    savedAt: row.savedAt,
  }));
  localStorage.setItem(LS_KEY, JSON.stringify(payload));
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });
}

async function saveIdb(record: UploadDraftRecord): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
    tx.objectStore(STORE).put(record);
  });
  db.close();
}

async function listIdb(): Promise<UploadDraftRecord[]> {
  const db = await openDb();
  const rows = await new Promise<UploadDraftRecord[]>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () => resolve((req.result as UploadDraftRecord[]) ?? []);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB read failed'));
  });
  db.close();
  return rows;
}

async function deleteIdb(id: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete failed'));
    tx.objectStore(STORE).delete(id);
  });
  db.close();
}

export async function saveUploadDraft(file: File): Promise<string> {
  const id = `draft-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const bytes = await file.arrayBuffer();
  const record: UploadDraftRecord = {
    id,
    name: file.name,
    type: file.type || 'application/octet-stream',
    lastModified: file.lastModified,
    bytes,
    savedAt: Date.now(),
  };
  try {
    const existing = await listIdb();
    if (existing.length >= MAX_DRAFTS) {
      const oldest = [...existing].sort((a, b) => a.savedAt - b.savedAt)[0];
      if (oldest) await deleteIdb(oldest.id);
    }
    await saveIdb(record);
  } catch {
    if (record.bytes.byteLength <= LS_MAX_BYTES) {
      const rows = readLs().filter((row) => row.id !== id);
      writeLs([...rows, record].slice(-MAX_DRAFTS));
    }
  }
  return id;
}

export async function listUploadDrafts(): Promise<UploadDraftRecord[]> {
  let idbRows: UploadDraftRecord[] = [];
  try {
    idbRows = await listIdb();
  } catch {
    idbRows = [];
  }
  const seen = new Set(idbRows.map((row) => row.id));
  const merged = [...idbRows, ...readLs().filter((row) => !seen.has(row.id))];
  return merged.sort((a, b) => a.savedAt - b.savedAt);
}

export async function deleteUploadDraft(id: string): Promise<void> {
  try {
    await deleteIdb(id);
  } catch {
    /* IndexedDB unavailable */
  }
  try {
    writeLs(readLs().filter((row) => row.id !== id));
  } catch {
    /* quota / private mode */
  }
}

export function draftToFile(draft: UploadDraftRecord): File {
  return new File([draft.bytes], draft.name, {
    type: draft.type,
    lastModified: draft.lastModified,
  });
}

export function isLikelyOfflineError(err: Error): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  return /network|offline|Failed to fetch|ERR_INTERNET|timeout|ECONNREFUSED|127\.0\.0\.1:3000/i.test(
    err.message,
  );
}
