// ResQNet — Online/Offline Connectivity Detection & Simulated Offline Mode
const listeners = new Set();
const SIM_KEY = 'resqnet_simulated_offline';

let simulatedOffline = false;
try {
  simulatedOffline = localStorage.getItem(SIM_KEY) === 'true';
} catch {
  simulatedOffline = false;
}

export function isBrowserOnline() {
  return typeof navigator !== 'undefined' ? navigator.onLine : true;
}

export function isSimulatedOffline() {
  return simulatedOffline;
}

export function isOnline() {
  return isBrowserOnline() && !simulatedOffline;
}

export function getNetworkState() {
  return {
    online: isOnline(),
    browserOnline: isBrowserOnline(),
    simulatedOffline,
    modeLabel: isOnline() ? "You're connected" : 'Offline — messages saved for later',
  };
}

export function setSimulatedOffline(enabled) {
  simulatedOffline = Boolean(enabled);
  try {
    localStorage.setItem(SIM_KEY, String(simulatedOffline));
  } catch {
    // Ignore storage issues
  }
  emit();
}

export function toggleSimulatedOffline() {
  setSimulatedOffline(!simulatedOffline);
  return getNetworkState();
}

export function subscribeNetworkStatus(cb) {
  listeners.add(cb);
  cb(getNetworkState());
  return () => listeners.delete(cb);
}

function emit() {
  const state = getNetworkState();
  for (const cb of listeners) {
    try {
      cb(state);
    } catch (err) {
      console.error('Network listener error:', err);
    }
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', emit);
  window.addEventListener('offline', emit);
}
