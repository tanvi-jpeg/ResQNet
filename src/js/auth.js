// ResQNet — Firebase Authentication & Profile Session Management
import {
  onAuthStateChanged,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  signOut,
  updateProfile,
} from 'firebase/auth';
import { auth, googleProvider, isTransientOfflineError } from './firebase-config.js';
import { getUserProfile, createUserProfileRecords } from './firebase-service.js';
import { BOOTSTRAPPED_ADMIN_EMAIL, ROLES, getSelectedRole } from './role-management.js';

const PROFILE_CACHE_PREFIX = 'resqnet_profile_cache_';

function readCachedProfile(uid) {
  if (!uid) return null;
  try {
    const raw = localStorage.getItem(`${PROFILE_CACHE_PREFIX}${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && parsed.uid === uid ? parsed : null;
  } catch {
    return null;
  }
}

function writeCachedProfile(profile) {
  if (!profile?.uid) return;
  try {
    localStorage.setItem(`${PROFILE_CACHE_PREFIX}${profile.uid}`, JSON.stringify(profile));
  } catch {
    // Ignore storage quota issues
  }
}

function clearCachedProfile(uid) {
  if (!uid) return;
  try {
    localStorage.removeItem(`${PROFILE_CACHE_PREFIX}${uid}`);
  } catch {
    // Ignore storage errors
  }
}

let currentUser = null;
let currentProfile = null;
let authReady = false;
const listeners = new Set();
const inFlightProfiles = new Map();
let explicitAuthFlowCount = 0;
let activeManualFlowPromise = null;
let resolveManualFlow = null;

function beginManualAuthFlow() {
  explicitAuthFlowCount += 1;
  if (!activeManualFlowPromise) {
    activeManualFlowPromise = new Promise((resolve) => {
      resolveManualFlow = resolve;
    });
  }
}

function endManualAuthFlow() {
  explicitAuthFlowCount = Math.max(0, explicitAuthFlowCount - 1);
  if (explicitAuthFlowCount === 0 && resolveManualFlow) {
    const done = resolveManualFlow;
    activeManualFlowPromise = null;
    resolveManualFlow = null;
    done();
  }
}

function buildDefaultProfilePayload(user, overrides = {}) {
  const isBootAdmin =
    Boolean(user.emailVerified) &&
    user.email?.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();
  const chosen = isBootAdmin
    ? ROLES.ADMIN
    : overrides.requestedRole || overrides.preferredRole || getSelectedRole();
  const requestedRole = chosen === ROLES.ADMIN && !isBootAdmin ? ROLES.VICTIM : chosen;
  const safeRequested = [ROLES.VICTIM, ROLES.VOLUNTEER, ROLES.RESCUER, ROLES.ADMIN].includes(requestedRole)
    ? requestedRole
    : ROLES.VICTIM;
  const isRescuerApplication = !isBootAdmin && safeRequested === ROLES.RESCUER;
  const role = isRescuerApplication ? ROLES.VICTIM : safeRequested;
  const approvalStatus = isRescuerApplication ? 'pending' : 'approved';

  const fallbackName = user.displayName || user.email?.split('@')[0] || 'ResQNet User';
  return {
    uid: user.uid,
    fullName: (overrides.fullName || fallbackName).trim() || 'ResQNet User',
    email: (overrides.email || user.email || '').trim(),
    phone: (overrides.phone ?? user.phoneNumber ?? '').trim(),
    bloodGroup: overrides.bloodGroup || '',
    emergencyContact: (overrides.emergencyContact || '').trim(),
    role,
    requestedRole: safeRequested,
    approvalStatus,
    availability: overrides.availability || 'available',
    locationText: overrides.locationText || '',
  };
}

function ensureUserProfile(user, overrides = {}) {
  if (!user?.uid) return Promise.resolve(null);
  const existingPromise = inFlightProfiles.get(user.uid);
  if (existingPromise) return existingPromise;

  const task = (async () => {
    let profile;
    try {
      profile = await getUserProfile(user.uid);
    } catch (err) {
      if (isTransientOfflineError(err)) {
        const cached = readCachedProfile(user.uid);
        if (cached) {
          console.warn('Using saved profile while reconnecting to Cloud Firestore.');
          return cached;
        }
      }
      throw err;
    }
    if (!profile) {
      await createUserProfileRecords(buildDefaultProfilePayload(user, overrides));
      profile = await getUserProfile(user.uid);
    }
    if (profile) {
      writeCachedProfile(profile);
    }
    return profile;
  })().finally(() => {
    inFlightProfiles.delete(user.uid);
  });

  inFlightProfiles.set(user.uid, task);
  return task;
}

function notify() {
  const snapshot = { authReady, user: currentUser, profile: currentProfile };
  for (const cb of listeners) {
    try {
      cb(snapshot);
    } catch (err) {
      console.error('Auth listener error:', err);
    }
  }
}

export function initAuth() {
  return new Promise((resolve) => {
    let resolved = false;
    onAuthStateChanged(auth, async (user) => {
      currentUser = user;
      if (user && explicitAuthFlowCount > 0 && activeManualFlowPromise) {
        await activeManualFlowPromise;
        authReady = true;
        if (!resolved) {
          resolved = true;
          resolve({ authReady, user: currentUser, profile: currentProfile });
        }
        return;
      }

      if (user) {
        try {
          currentProfile = await ensureUserProfile(user);
        } catch (err) {
          if (isTransientOfflineError(err)) {
            console.warn('Profile unavailable while reconnecting to Cloud Firestore.');
          } else {
            console.error('Failed loading user profile:', err);
          }
          currentProfile = readCachedProfile(user.uid);
        }
      } else {
        currentProfile = null;
      }
      authReady = true;
      notify();
      if (!resolved) {
        resolved = true;
        resolve({ authReady, user: currentUser, profile: currentProfile });
      }
    });
  });
}

export function getAuthState() {
  return { authReady, user: currentUser, profile: currentProfile };
}

export function subscribeAuth(cb) {
  listeners.add(cb);
  cb(getAuthState());
  return () => listeners.delete(cb);
}

export async function refreshProfile() {
  if (!currentUser) return null;
  currentProfile = await getUserProfile(currentUser.uid);
  if (currentProfile) {
    writeCachedProfile(currentProfile);
  }
  notify();
  return currentProfile;
}

export async function loginWithGoogle(preferredRole = null) {
  beginManualAuthFlow();
  try {
    const result = await signInWithPopup(auth, googleProvider);
    currentUser = result.user;
    const profile = await ensureUserProfile(result.user, { preferredRole });
    currentProfile = profile;
    authReady = true;
    notify();
    return profile;
  } finally {
    endManualAuthFlow();
  }
}

export async function loginWithEmail(email, password) {
  beginManualAuthFlow();
  try {
    const result = await signInWithEmailAndPassword(auth, email.trim(), password);
    currentUser = result.user;
    const profile = await ensureUserProfile(result.user);
    currentProfile = profile;
    authReady = true;
    notify();
    return profile;
  } finally {
    endManualAuthFlow();
  }
}

export async function registerWithEmail({
  fullName,
  email,
  phone,
  bloodGroup,
  emergencyContact,
  password,
  requestedRole,
}) {
  beginManualAuthFlow();
  try {
    const cleanName = String(fullName || '').trim() || email.trim().split('@')[0] || 'ResQNet User';
    const cleanEmail = email.trim();
    const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
    currentUser = cred.user;

    try {
      await updateProfile(cred.user, { displayName: cleanName });
    } catch (err) {
      console.warn('Could not update Auth displayName:', err);
    }

    // Security rules strictly prevent self-assigned admin; rescuers register independently
    const safeRequested = ['victim', 'volunteer', 'rescuer'].includes(requestedRole)
      ? requestedRole
      : 'victim';

    const profile = await ensureUserProfile(cred.user, {
      fullName: cleanName,
      email: cleanEmail,
      phone: phone || '',
      bloodGroup: bloodGroup || '',
      emergencyContact: emergencyContact || '',
      requestedRole: safeRequested,
      availability: 'available',
      locationText: '',
    });

    currentProfile = profile;
    authReady = true;
    notify();
    return profile;
  } finally {
    endManualAuthFlow();
  }
}

export async function requestPasswordReset(email) {
  return sendPasswordResetEmail(auth, email.trim());
}

export async function logoutUser() {
  const prevUid = currentUser?.uid;
  await signOut(auth);
  clearCachedProfile(prevUid);
  currentUser = null;
  currentProfile = null;
  notify();
}

export function friendlyAuthError(err) {
  const code = err?.code || '';
  switch (code) {
    case 'auth/operation-not-allowed':
      return 'Email and password sign-in is currently unavailable. Please continue with Google Sign-In.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Try signing in instead.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Incorrect email or password. Please try again.';
    case 'auth/weak-password':
      return 'Password is too weak. Use at least 8 characters with uppercase and numbers.';
    case 'auth/popup-closed-by-user':
      return 'Sign-in window was closed before finishing.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a moment and try again.';
    case 'auth/network-request-failed':
    case 'unavailable':
      return 'Unable to connect right now. Please check your internet connection and try again.';
    case 'auth/requires-recent-login':
    case 'auth/user-token-expired':
    case 'auth/id-token-expired':
      return 'Your session has expired. Please sign in again.';
    default:
      return 'Unable to sign in right now. Please try again.';
  }
}
