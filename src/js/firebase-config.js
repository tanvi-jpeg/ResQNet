// ResQNet — Firebase SDK Initialization, Connection Check & Structured Error Handling
import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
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

// Use explicit named databaseId when configured; omit for '(default)' to match standard Firebase Web SDK behavior.
// Force long-polling to avoid 10-second WebChannel hangs behind buffering proxies/iframes/firewalls.
let dbInstance;
try {
  const firestoreSettings = {
    experimentalForceLongPolling: true,
    ignoreUndefinedProperties: true,
  };
  dbInstance = effectiveDatabaseId
    ? initializeFirestore(app, firestoreSettings, effectiveDatabaseId)
    : initializeFirestore(app, firestoreSettings);
} catch {
  dbInstance = effectiveDatabaseId ? getFirestore(app, effectiveDatabaseId) : getFirestore(app);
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
