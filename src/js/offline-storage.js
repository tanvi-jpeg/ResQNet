// ResQNet — Local Offline Storage (IndexedDB with localStorage fallback)
// Stores pending SOS requests, messages, relay queue, and duplicate suppression cache.

const DB_NAME = 'resqnet_offline_db';
const DB_VERSION = 1;
const STORES = ['emergencies', 'messages', 'relay_queue', 'seen_ids', 'preferences'];

const LS_PREFIX = 'resqnet_ls_';
let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  dbPromise = new Promise((resolve) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of STORES) {
        if (!db.objectStoreNames.contains(name)) {
          const keyPath = name === 'seen_ids' || name === 'preferences' ? 'id' : 'id';
          db.createObjectStore(name, { keyPath });
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
  return dbPromise;
}

function lsRead(store) {
  try {
    const raw = localStorage.getItem(LS_PREFIX + store);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function lsWrite(store, arr) {
  try {
    localStorage.setItem(LS_PREFIX + store, JSON.stringify(arr));
  } catch {
    // Ignore storage quota errors gracefully
  }
}

export async function putRecord(store, record) {
  const id = record.id || record.emergencyId || record.messageId || record.message_id;
  const item = { ...record, id };
  const db = await openDb();
  if (!db) {
    const list = lsRead(store).filter((r) => r.id !== id);
    list.push(item);
    lsWrite(store, list);
    return item;
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(item);
    tx.oncomplete = () => resolve(item);
    tx.onerror = () => reject(tx.error);
  });
}

export async function getAllRecords(store) {
  const db = await openDb();
  if (!db) return lsRead(store);
  return new Promise((resolve) => {
    const tx = db.transaction(store, 'readonly');
    const req = tx.objectStore(store).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => resolve([]);
  });
}

export async function getRecord(store, id) {
  const db = await openDb();
  if (!db) return lsRead(store).find((r) => r.id === id) || null;
  return new Promise((resolve) => {
    const tx = db.transaction(store, 'readonly');
    const req = tx.objectStore(store).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => resolve(null);
  });
}

export async function deleteRecord(store, id) {
  const db = await openDb();
  if (!db) {
    lsWrite(store, lsRead(store).filter((r) => r.id !== id));
    return;
  }
  return new Promise((resolve) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

// Duplicate Suppression Cache (mirrors Android Room seen IDs table)
export async function hasSeenMessageId(messageId) {
  const entry = await getRecord('seen_ids', messageId);
  return Boolean(entry);
}

export async function markMessageIdSeen(messageId, meta = {}) {
  return putRecord('seen_ids', {
    id: messageId,
    seenAt: Date.now(),
    ...meta,
  });
}

// Offline SOS helpers
export async function saveOfflineEmergency(emergency) {
  return putRecord('emergencies', {
    ...emergency,
    id: emergency.emergencyId,
    syncStatus: emergency.syncStatus || 'pending',
    savedAt: Date.now(),
  });
}

export async function getOfflineEmergencies() {
  const list = await getAllRecords('emergencies');
  return list.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
}

// Offline message helpers
export async function saveOfflineMessage(message) {
  const id = message.messageId || message.message_id;
  await markMessageIdSeen(id, { emergencyId: message.emergencyId || message.emergency_id });
  return putRecord('messages', {
    ...message,
    id,
    syncStatus: message.syncStatus || 'pending',
    savedAt: Date.now(),
  });
}

export async function getOfflineMessages(emergencyId = null) {
  const list = await getAllRecords('messages');
  const filtered = emergencyId
    ? list.filter((m) => (m.emergencyId || m.emergency_id) === emergencyId)
    : list;
  return filtered.sort((a, b) => (a.savedAt || 0) - (b.savedAt || 0));
}

export async function setPreference(key, value) {
  return putRecord('preferences', { id: key, value, updatedAt: Date.now() });
}

export async function getPreference(key, fallback = null) {
  const rec = await getRecord('preferences', key);
  return rec ? rec.value : fallback;
}
