// ResQNet — Firebase SDK Initialization, Connection Check & Structured Error Handling
import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  memoryLocalCache,
  doc,
  getDocFromServer,
} from 'firebase/firestore';
import firebaseAppletConfig from '../../firebase-applet-config.json';

function readEnv(key) {
  const value = import.meta?.env?.[key];
  return typeof value === 'string' ? value.trim() : '';
}

const envConfig = {
  apiKey: readEnv('VITE_FIREBASE_API_KEY'),
  authDomain: readEnv('VITE_FIREBASE_AUTH_DOMAIN'),
  projectId: readEnv('VITE_FIREBASE_PROJECT_ID'),
  appId: readEnv('VITE_FIREBASE_APP_ID'),
  storageBucket: readEnv('VITE_FIREBASE_STORAGE_BUCKET'),
  messagingSenderId: readEnv('VITE_FIREBASE_MESSAGING_SENDER_ID'),
  measurementId: readEnv('VITE_FIREBASE_MEASUREMENT_ID'),
  firestoreDatabaseId: readEnv('VITE_FIREBASE_FIRESTORE_DATABASE_ID'),
};

const requiredEnvKeys = ['apiKey', 'authDomain', 'projectId', 'appId'];
const hasAnyEnvOverride = requiredEnvKeys.some((key) => envConfig[key].length > 0);
const hasCompleteEnvOverride = requiredEnvKeys.every((key) => envConfig[key].length > 0);

if (hasAnyEnvOverride && !hasCompleteEnvOverride) {
  console.warn(
    'Partial VITE_FIREBASE_* configuration detected; falling back to firebase-applet-config.json until apiKey, authDomain, projectId, and appId are all set.'
  );
}

const firebaseConfig = hasCompleteEnvOverride
  ? {
      apiKey: envConfig.apiKey,
      authDomain: envConfig.authDomain,
      projectId: envConfig.projectId,
      appId: envConfig.appId,
      ...(envConfig.storageBucket ? { storageBucket: envConfig.storageBucket } : {}),
      ...(envConfig.messagingSenderId ? { messagingSenderId: envConfig.messagingSenderId } : {}),
      ...(envConfig.measurementId ? { measurementId: envConfig.measurementId } : {}),
      firestoreDatabaseId: envConfig.firestoreDatabaseId || '(default)',
    }
  : firebaseAppletConfig;

const requiredConfigKeys = ['apiKey', 'authDomain', 'projectId', 'appId', 'firestoreDatabaseId'];
const hasValidConfig = requiredConfigKeys.every(
  (key) => typeof firebaseConfig?.[key] === 'string' && firebaseConfig[key].trim().length > 0
);

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
const effectiveDatabaseId =
  firebaseConfig.firestoreDatabaseId && firebaseConfig.firestoreDatabaseId !== '(default)'
    ? firebaseConfig.firestoreDatabaseId
    : undefined;

function buildLocalCache() {
  if (typeof window === 'undefined') {
    return memoryLocalCache();
  }
  try {
    return persistentLocalCache({ tabManager: persistentMultipleTabManager() });
  } catch {
    return memoryLocalCache();
  }
}

// Use auto-detected long polling and persistent IndexedDB cache so transient WebChannel stalls
// don't drop signed-in users into "client is offline" errors on reload.
let dbInstance;
try {
  const firestoreSettings = {
    experimentalAutoDetectLongPolling: true,
    ignoreUndefinedProperties: true,
    localCache: buildLocalCache(),
  };
  dbInstance = effectiveDatabaseId
    ? initializeFirestore(app, firestoreSettings, effectiveDatabaseId)
    : initializeFirestore(app, firestoreSettings);
} catch {
  try {
    const fallbackSettings = {
      experimentalAutoDetectLongPolling: true,
      ignoreUndefinedProperties: true,
    };
    dbInstance = effectiveDatabaseId
      ? initializeFirestore(app, fallbackSettings, effectiveDatabaseId)
      : initializeFirestore(app, fallbackSettings);
  } catch {
    dbInstance = effectiveDatabaseId ? getFirestore(app, effectiveDatabaseId) : getFirestore(app);
  }
}

export const db = dbInstance;
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
export const firebaseMeta = {
  projectId: firebaseConfig.projectId,
  databaseId: firebaseConfig.firestoreDatabaseId || '(default)',
  source: hasCompleteEnvOverride ? 'env' : 'applet-config',
};

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

export function isTransientOfflineError(error) {
  const code = String(error?.code || '').toLowerCase();
  const msg = String(error instanceof Error ? error.message : error || '').toLowerCase();
  return (
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    code === 'cancelled' ||
    msg.includes('client is offline') ||
    msg.includes('could not reach cloud firestore') ||
    msg.includes("backend didn't respond") ||
    msg.includes('failed to fetch') ||
    msg.includes('network error') ||
    msg.includes('firestore read timed out')
  );
}

function decodeFirestoreValue(value) {
  if (!value || typeof value !== 'object') return null;
  if ('stringValue' in value) return value.stringValue;
  if ('booleanValue' in value) return Boolean(value.booleanValue);
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('nullValue' in value) return null;
  if ('timestampValue' in value) {
    const ms = Date.parse(value.timestampValue);
    return Number.isNaN(ms) ? null : { seconds: Math.floor(ms / 1000), nanoseconds: 0 };
  }
  if ('arrayValue' in value) {
    return Array.isArray(value.arrayValue?.values)
      ? value.arrayValue.values.map(decodeFirestoreValue)
      : [];
  }
  if ('mapValue' in value) {
    return decodeFirestoreFields(value.mapValue?.fields || {});
  }
  return null;
}

function decodeFirestoreFields(fields) {
  const out = {};
  if (!fields || typeof fields !== 'object') return out;
  for (const [k, v] of Object.entries(fields)) {
    out[k] = decodeFirestoreValue(v);
  }
  return out;
}

// Authenticated HTTPS REST fallback used only when Firestore's WebChannel stream stalls or reports offline.
// Sends the user's real Firebase Auth ID token so firestore.rules are enforced identically.
export async function fetchDocumentViaRest(docPath, timeoutMs = 8000) {
  if (!hasValidConfig || typeof fetch !== 'function') {
    const err = new Error('Firestore REST fallback unavailable.');
    err.code = 'unavailable';
    throw err;
  }
  const user = auth.currentUser;
  if (!user) {
    const err = new Error('No authenticated user for Firestore read.');
    err.code = 'unauthenticated';
    throw err;
  }
  const token = await user.getIdToken();
  const encodedPath = String(docPath || '')
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    firebaseMeta.projectId
  )}/databases/${encodeURIComponent(firebaseMeta.databaseId)}/documents/${encodedPath}`;

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      signal: controller?.signal,
    });
    if (res.status === 404) {
      return { exists: false, id: encodedPath.split('/').pop() || '', data: null };
    }
    if (res.status === 403) {
      const err = new Error('Missing or insufficient permissions.');
      err.code = 'permission-denied';
      throw err;
    }
    if (!res.ok) {
      const err = new Error(`Cloud Firestore request failed (${res.status}).`);
      err.code = 'unavailable';
      throw err;
    }
    const json = await res.json();
    const docId = String(json.name || '').split('/').pop() || '';
    return { exists: true, id: docId, data: decodeFirestoreFields(json.fields) };
  } catch (err) {
    if (err?.name === 'AbortError') {
      const timeoutErr = new Error('Firestore read timed out.');
      timeoutErr.code = 'unavailable';
      throw timeoutErr;
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function handleFirestoreError(error, operationType, path) {
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid ?? null,
      email: auth.currentUser?.email ?? null,
      emailVerified: auth.currentUser?.emailVerified ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
      tenantId: auth.currentUser?.tenantId ?? null,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path: path ?? null,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

let connectionTested = false;
let onlineListenerBound = false;

export async function testConnection() {
  if (connectionTested || typeof window === 'undefined') return;
  if (!hasValidConfig) {
    console.error('Please check your Firebase configuration: missing required keys.');
    connectionTested = true;
    return;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    if (!onlineListenerBound) {
      onlineListenerBound = true;
      window.addEventListener(
        'online',
        () => {
          onlineListenerBound = false;
          testConnection();
        },
        { once: true }
      );
    }
    return;
  }

  connectionTested = true;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const code = error?.code || '';
    // Default-deny rules intentionally return permission-denied for test/connection — this confirms connectivity.
    if (code === 'permission-denied' || msg.includes('Missing or insufficient permissions')) {
      return;
    }
    if (msg.includes('the client is offline') || code === 'unavailable') {
      console.warn(
        'Cloud Firestore is temporarily unreachable from this browser; ResQNet will operate in offline mode until connectivity returns.'
      );
      return;
    }
    console.warn('Firestore startup connectivity check failed:', msg);
  }
}

if (typeof window !== 'undefined') {
  testConnection();
}
