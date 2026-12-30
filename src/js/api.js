// ResQNet — Flask REST API Client (Optional Cloud Run Backend Bridge)
import { auth } from './firebase-config.js';
import { isOnline } from './network-status.js';

const API_BASE_URL = (import.meta.env && import.meta.env.VITE_API_BASE_URL) || '';

async function request(endpoint, options = {}) {
  if (!API_BASE_URL) {
    return { skipped: true, reason: 'Flask backend URL not configured (using direct Firestore SDK).' };
  }
  if (!isOnline()) {
    throw new Error('Offline mode active — request queued locally.');
  }

  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };

  if (auth.currentUser) {
    const idToken = await auth.currentUser.getIdToken();
    headers.Authorization = `Bearer ${idToken}`;
  }

  const res = await fetch(`${API_BASE_URL.replace(/\/$/, '')}${endpoint}`, {
    ...options,
    headers,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.message || `API request failed (${res.status})`);
  }
  return data;
}

export const ResQNetApi = {
  isConfigured: () => Boolean(API_BASE_URL),
  health: () => request('/api/health', { method: 'GET' }),
  verifyAuth: () => request('/api/auth/verify', { method: 'POST' }),
  createSos: (payload) => request('/api/sos', { method: 'POST', body: JSON.stringify(payload) }),
  listSos: () => request('/api/sos', { method: 'GET' }),
  getSos: (emergencyId) => request(`/api/sos/${encodeURIComponent(emergencyId)}`, { method: 'GET' }),
  updateSosStatus: (emergencyId, payload) =>
    request(`/api/sos/${encodeURIComponent(emergencyId)}/status`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  sendMessage: (payload) => request('/api/messages', { method: 'POST', body: JSON.stringify(payload) }),
  listMessages: (emergencyId) =>
    request(`/api/messages/${encodeURIComponent(emergencyId)}`, { method: 'GET' }),
  ackMessage: (emergencyId, messageId) =>
    request(`/api/messages/${encodeURIComponent(emergencyId)}/${encodeURIComponent(messageId)}/ack`, {
      method: 'PATCH',
    }),
  listRescuers: () => request('/api/rescuers', { method: 'GET' }),
  listVolunteers: () => request('/api/volunteers', { method: 'GET' }),
  approveRescuer: (uid, status) =>
    request(`/api/admin/rescuers/${encodeURIComponent(uid)}`, {
      method: 'PATCH',
      body: JSON.stringify({ approvalStatus: status }),
    }),
  updateUserRole: (uid, role) =>
    request(`/api/admin/users/${encodeURIComponent(uid)}/role`, {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    }),
  updateUserStatus: (uid, active) =>
    request(`/api/admin/users/${encodeURIComponent(uid)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ active }),
    }),
  getAdminReports: () => request('/api/admin/reports', { method: 'GET' }),
};
