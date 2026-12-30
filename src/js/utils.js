// ResQNet — Shared Utilities & Safe Rendering Helpers

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function generateId(prefix = 'rq') {
  const cleanPrefix = String(prefix).replace(/[^a-zA-Z0-9_-]/g, '');
  const rand =
    typeof crypto !== 'undefined' && crypto.getRandomValues
      ? Array.from(crypto.getRandomValues(new Uint8Array(6)))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('')
      : Math.random().toString(36).slice(2, 10);
  return `${cleanPrefix}_${Date.now()}_${rand}`;
}

export async function sha256Hex(input) {
  const text = String(input ?? '');
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const data = new TextEncoder().encode(text);
    const hash = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hash))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Deterministic non-crypto fallback only for constrained webviews without SubtleCrypto
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `fnv_${(h >>> 0).toString(16).padStart(8, '0')}`;
}

export function toDate(value) {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (typeof value.toDate === 'function') return value.toDate();
  if (typeof value.seconds === 'number') return new Date(value.seconds * 1000);
  if (typeof value === 'number' || typeof value === 'string') {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

export function formatTime(value) {
  const d = toDate(value);
  if (!d) return 'Just now';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function formatDateTime(value) {
  const d = toDate(value);
  if (!d) return 'Waiting to send';
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function hasValidCoordinates(lat, lng, locationStatus = null) {
  if (locationStatus === 'unavailable') return false;
  if (lat === null || lat === undefined || lng === null || lng === undefined || lat === '' || lng === '') {
    return false;
  }
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng)) return false;
  if (nLat < -90 || nLat > 90 || nLng < -180 || nLng > 180) return false;
  if (nLat === 0 && nLng === 0) return false;
  return true;
}

export function formatCoords(lat, lng, locationStatus = null) {
  if (locationStatus === 'pending') return 'Location pending';
  if (!hasValidCoordinates(lat, lng, locationStatus)) return 'Location unavailable';
  return `${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}`;
}

export function statusLabel(status) {
  const labels = {
    sos_sent: 'SOS Sent',
    sos_received: 'SOS Received',
    request_received: 'Request Received',
    rescuer_assigned: 'Rescue Team Assigned',
    help_on_the_way: 'Team En Route',
    reached_location: 'Reached Location',
    victim_assisted: 'Victim Assisted',
    resolved: 'Emergency Resolved',
    rejected: 'Rejected',
    pending: 'Pending',
    queued: 'Queued',
    sending: 'Sending',
    sent: 'Sent',
    failed: 'Failed',
    relayed: 'Relayed',
    delivered: 'Delivered',
    acknowledged: 'Acknowledged',
    approved: 'Approved',
    available: 'Available',
    busy: 'Busy',
    offline: 'Offline',
    unavailable: 'Location unavailable',
  };
  return labels[status] || String(status || 'Unknown');
}

export function roleLabel(role) {
  const labels = {
    victim: 'Victim',
    volunteer: 'Volunteer',
    rescuer: 'Rescue Team',
    admin: 'Administrator',
  };
  return labels[role] || 'Victim';
}

export function brandLogoSvg(size = 20) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 64 64" fill="none" aria-hidden="true">
    <path d="M22 25a14 14 0 0 1 20 0M16 19a22 22 0 0 1 32 0M27 30a7 7 0 0 1 10 0" stroke="#fff" stroke-width="3.6" stroke-linecap="round"/>
    <circle cx="32" cy="31" r="3.4" fill="#fff"/>
    <path d="M8 52L24 34L33 45L42 36L56 52H8Z" fill="#fff"/>
  </svg>`;
}

export function renderBrandMark({ light = false, href = '#/home' } = {}) {
  return `<a href="${escapeHtml(href)}" class="brand-mark ${light ? 'brand-mark--light' : ''}">
    <span class="brand-icon">${brandLogoSvg(20)}</span>
    <span><span class="brand-resq">ResQ</span><span class="brand-net">Net</span></span>
  </a>`;
}

export function getHashParams() {
  const raw = window.location.hash.replace(/^#/, '');
  const qIndex = raw.indexOf('?');
  const search = qIndex >= 0 ? raw.slice(qIndex + 1) : window.location.search.slice(1);
  return new URLSearchParams(search);
}

export function safeText(val, maxLen = 1000) {
  return String(val ?? '').trim().slice(0, maxLen);
}

export function getUserFriendlyError(err, fallback = 'Something went wrong. Please try again.') {
  const raw = typeof err === 'string' ? err : err?.message || '';
  const code = String(err?.code || '').toLowerCase();
  const lower = String(raw).toLowerCase();

  if (code.includes('permission-denied') || lower.includes('missing or insufficient permissions')) {
    return "You don't have permission to perform this action.";
  }
  if (
    code.includes('unauthenticated') ||
    code.includes('requires-recent-login') ||
    lower.includes('token') ||
    lower.includes('session')
  ) {
    return 'Your session has expired. Please sign in again.';
  }
  if (
    code.includes('unavailable') ||
    lower.includes('client is offline') ||
    lower.includes('network-request-failed') ||
    lower.includes('failed to fetch')
  ) {
    return "You're currently offline. Please check your connection and try again.";
  }
  if (code.includes('resource-exhausted') || lower.includes('quota')) {
    return 'The service is temporarily busy. Please try again in a few moments.';
  }
  if (
    !raw ||
    raw.trim().startsWith('{') ||
    lower.includes('firebase') ||
    lower.includes('firestore') ||
    lower.includes('http ') ||
    lower.includes('internal server') ||
    lower.includes('operationtype') ||
    lower.includes('authinfo') ||
    lower.includes('exception') ||
    lower.includes('stack') ||
    lower.includes('uuid') ||
    lower.includes('gatt')
  ) {
    return fallback;
  }
  return fallback;
}
