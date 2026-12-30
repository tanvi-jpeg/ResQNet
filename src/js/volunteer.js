// ResQNet — Volunteer Dashboard Controller (Overview, Emergency Requests, Nearby Map & BLE Relay)
import { escapeHtml, formatCoords, formatDateTime, generateId, getHashParams, statusLabel, getUserFriendlyError } from './utils.js';
import {
  subscribeEmergencies,
  updateVolunteerState,
  createEmergencyMessage,
  createNotificationDoc,
} from './firebase-service.js';
import { getOfflineEmergencies, saveOfflineMessage } from './offline-storage.js';
import { createBlePacket, enqueueRelayPacket, getRelayQueue } from './ble-message-queue.js';
import {
  getBleCapabilities,
  scanWebBluetoothDevice,
  forwardBlePacket,
  registerBleAckHandler,
} from './ble-service.js';
import { calculateDistanceKm, formatDistance, getCurrentLocation, renderEmergencyMap } from './location.js';
import { isOnline } from './network-status.js';
import { showToast, confirmDialog } from './notifications.js';

function assistedStorageKey(uid) {
  return `resqnet_vol_assisted_${uid}`;
}

export function getAssistedEmergencyIds(uid) {
  if (!uid) return new Set();
  try {
    const raw = localStorage.getItem(assistedStorageKey(uid));
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

function saveAssistedEmergencyId(uid, emergencyId) {
  if (!uid || !emergencyId) return;
  const set = getAssistedEmergencyIds(uid);
  set.add(emergencyId);
  try {
    localStorage.setItem(assistedStorageKey(uid), JSON.stringify(Array.from(set)));
  } catch {
    // Ignore storage quota errors
  }
}

export function hasVolunteerAssisted(uid, emergencyId) {
  return getAssistedEmergencyIds(uid).has(emergencyId);
}

// Logs volunteer assistance via a thread status message + optional rescuer notification.
// Never modifies or deletes the victim SOS document in /emergencies.
export async function recordVolunteerAssistance(em, profile) {
  const volunteerName = profile.fullName || 'Volunteer';
  const payloadText = `Assistance provided by volunteer ${volunteerName}.`;
  const recipientRole = em.assignedRescuerUid ? 'rescuer' : 'all';

  const hasValidLoc =
    em.locationStatus !== 'unavailable' &&
    Number.isFinite(Number(em.latitude)) &&
    Number.isFinite(Number(em.longitude)) &&
    !(Number(em.latitude) === 0 && Number(em.longitude) === 0);

  const packet = await createBlePacket({
    messageId: generateId('msg'),
    emergencyId: em.emergencyId,
    senderId: profile.uid,
    senderName: volunteerName,
    senderRole: 'volunteer',
    recipientRole,
    messageType: 'status',
    payload: payloadText,
    latitude: hasValidLoc ? Number(em.latitude) : null,
    longitude: hasValidLoc ? Number(em.longitude) : null,
    locationStatus: hasValidLoc ? 'available' : 'unavailable',
  });

  const localRecord = {
    ...packet,
    messageId: packet.message_id,
    emergencyId: em.emergencyId,
    senderId: profile.uid,
    senderName: volunteerName,
    senderRole: 'volunteer',
    recipientRole,
    messageType: 'status',
    acknowledgementStatus: isOnline() ? 'delivered' : 'queued',
    syncStatus: isOnline() && em.syncStatus !== 'pending' ? 'synced' : 'pending',
  };

  let synced = false;
  if (isOnline() && em.syncStatus !== 'pending') {
    try {
      await createEmergencyMessage({
        messageId: packet.message_id,
        emergencyId: em.emergencyId,
        senderId: profile.uid,
        senderName: volunteerName,
        senderRole: 'volunteer',
        recipientRole,
        messageType: 'status',
        payload: payloadText,
        latitude: hasValidLoc ? Number(em.latitude) : 0,
        longitude: hasValidLoc ? Number(em.longitude) : 0,
        locationStatus: hasValidLoc ? 'available' : 'unavailable',
        hopCount: 0,
        maximumHops: 5,
        acknowledgementStatus: 'delivered',
        integrityHash: packet.integrity_hash,
        expiryTimestamp: packet.expiry_timestamp,
      });

      if (em.assignedRescuerUid) {
        try {
          await createNotificationDoc({
            recipientUid: em.assignedRescuerUid,
            emergencyId: em.emergencyId,
            title: 'Volunteer Assistance Provided',
            body: `${volunteerName} reported providing assistance for ${em.emergencyType} SOS (${em.emergencyId}).`,
            severity: 'success',
          });
        } catch {
          // Non-fatal: status message already logged
        }
      }
      synced = true;
    } catch (err) {
      localRecord.syncStatus = 'pending';
      localRecord.acknowledgementStatus = 'queued';
      await enqueueRelayPacket(packet);
      console.warn('Queued assistance status offline:', err.message);
    }
  } else {
    await enqueueRelayPacket(packet);
  }

  await saveOfflineMessage(localRecord);
  saveAssistedEmergencyId(profile.uid, em.emergencyId);
  return { synced, packet };
}

function getNavigationUrl(lat, lng) {
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng) || (nLat === 0 && nLng === 0)) {
    return null;
  }
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${nLat},${nLng}`)}`;
}

function computeDistanceLabel(em, userLocation) {
  if (!userLocation) return { km: null, label: 'Enable GPS to measure' };
  const km = calculateDistanceKm(
    userLocation.latitude,
    userLocation.longitude,
    em.latitude,
    em.longitude
  );
  return { km, label: formatDistance(km) };
}

export function renderVolunteerDashboard(container, { profile, navigate }) {
  const tabParam = getHashParams().get('tab') || 'dashboard';
  const activeTab = ['dashboard', 'requests', 'nearby'].includes(tabParam) ? tabParam : 'dashboard';
  const bleCaps = getBleCapabilities();

  let unsub = null;
  let unsubAck = null;
  let activeMap = null;
  let relayEnabled = true;
  let allEmergencies = [];
  let userLocation = null;
  let searchText = '';
  let priorityFilter = 'all';
  let statusFilter = 'all';
  let radiusFilter = 'all';

  function destroyMap() {
    if (activeMap) {
      try {
        activeMap.remove();
      } catch {
        // Ignore teardown errors
      }
      activeMap = null;
    }
  }

  function computeMetrics() {
    const assistedSet = getAssistedEmergencyIds(profile.uid);
    const total = allEmergencies.length;
    const active = allEmergencies.filter((e) => e.status !== 'resolved' && e.status !== 'rejected');
    const assigned = active.filter((e) => Boolean(e.assignedRescuerUid));
    const resolved = allEmergencies.filter((e) => e.status === 'resolved');
    const pendingAssistance = active.filter((e) => !assistedSet.has(e.emergencyId));
    return {
      total,
      activeCount: active.length,
      assignedCount: assigned.length,
      resolvedCount: resolved.length,
      pendingAssistanceCount: pendingAssistance.length,
      active,
      assistedSet,
    };
  }

  function renderHeaderControls() {
    return `
      <div class="action-row">
        <button type="button" class="btn btn-outline btn-sm" id="btn-detect-loc">
          ${userLocation ? 'Update GPS' : 'Detect My Location'}
        </button>
        <select id="vol-availability" class="form-select" style="width:auto;min-height:38px;padding:6px 12px;" aria-label="Volunteer availability">
          <option value="available" ${profile.availability === 'available' ? 'selected' : ''}>Available</option>
          <option value="busy" ${profile.availability === 'busy' ? 'selected' : ''}>Busy</option>
          <option value="offline" ${profile.availability === 'offline' ? 'selected' : ''}>Offline</option>
        </select>
        ${
          activeTab === 'dashboard'
            ? `<button type="button" class="btn btn-navy btn-sm" id="btn-ble-scan">Find Nearby Devices</button>`
            : ''
        }
      </div>
    `;
  }

  function renderRequestCardHtml(em, assistedSet) {
    const assisted = assistedSet.has(em.emergencyId);
    const dist = computeDistanceLabel(em, userLocation);
    const hasRescuer = Boolean(em.assignedRescuerUid);
    const isResolved = em.status === 'resolved' || em.status === 'rejected';
    return `
      <article class="request-card ${em.severity === 'critical' && !isResolved ? 'request-card--critical' : ''}" style="margin-bottom:12px;">
        <div class="request-card-top">
          <div>
            <h3>${escapeHtml(em.emergencyType)} Emergency — ${escapeHtml(em.victimName || 'Victim')}</h3>
            <div class="meta-line" style="margin-top:4px;">
              <span class="mono">${escapeHtml(em.emergencyId)}</span>
              <span class="meta-sep">·</span>
              <span class="status-label status-${escapeHtml(em.severity)}">Priority: ${escapeHtml(em.severity)}</span>
              <span class="meta-sep">·</span>
              <span class="tabular">${escapeHtml(em.peopleCount || 1)} people</span>
            </div>
          </div>
          <span class="status-label status-${escapeHtml(em.status)}">${escapeHtml(statusLabel(em.status))}</span>
        </div>

        <div class="vol-request-meta">
          <div class="vol-meta-item">
            <span class="vol-meta-label">Victim Name</span>
            <span class="vol-meta-val">${escapeHtml(em.victimName || 'Unknown')}</span>
          </div>
          <div class="vol-meta-item">
            <span class="vol-meta-label">Location</span>
            <span class="vol-meta-val">${escapeHtml(em.address || 'Approximate sector')}</span>
          </div>
          <div class="vol-meta-item">
            <span class="vol-meta-label">GPS Coordinates</span>
            <span class="vol-meta-val mono">${escapeHtml(formatCoords(em.latitude, em.longitude, em.locationStatus))}</span>
          </div>
          <div class="vol-meta-item">
            <span class="vol-meta-label">Distance</span>
            <span class="vol-meta-val">${escapeHtml(dist.label)}</span>
          </div>
          <div class="vol-meta-item">
            <span class="vol-meta-label">Request Time</span>
            <span class="vol-meta-val">${escapeHtml(formatDateTime(em.createdAt || em.clientCreatedAt))}</span>
          </div>
          <div class="vol-meta-item">
            <span class="vol-meta-label">Assigned Rescuer</span>
            <span class="vol-meta-val">${escapeHtml(em.assignedRescuerName || 'Unassigned')}</span>
          </div>
        </div>

        <div class="action-row">
          <button type="button" class="btn btn-navy btn-sm" data-details="${escapeHtml(em.emergencyId)}">View Details</button>
          <button type="button" class="btn btn-outline btn-sm" data-relay="${escapeHtml(em.emergencyId)}">Relay Message</button>
          <button
            type="button"
            class="btn btn-outline btn-sm"
            data-contact-rescuer="${escapeHtml(em.emergencyId)}"
            ${hasRescuer ? '' : 'disabled title="No rescuer assigned to this request yet"'}
          >
            Contact Rescuer
          </button>
          ${
            assisted
              ? `<span class="assistance-done">Assistance Provided</span>`
              : `<button type="button" class="btn btn-success btn-sm" data-assist="${escapeHtml(em.emergencyId)}" ${isResolved ? 'disabled' : ''}>Mark Assistance Provided</button>`
          }
        </div>
      </article>
    `;
  }

  function bindRequestCardActions(rootEl) {
    rootEl.querySelectorAll('[data-details]').forEach((btn) =>
      btn.addEventListener('click', () =>
        navigate(`/emergency-details?id=${encodeURIComponent(btn.dataset.details)}`)
      )
    );
    rootEl.querySelectorAll('[data-relay]').forEach((btn) =>
      btn.addEventListener('click', () =>
        navigate(`/messages?id=${encodeURIComponent(btn.dataset.relay)}&target=all`)
      )
    );
    rootEl.querySelectorAll('[data-contact-rescuer]').forEach((btn) =>
      btn.addEventListener('click', () =>
        navigate(`/messages?id=${encodeURIComponent(btn.dataset.contactRescuer)}&target=rescuer`)
      )
    );
    rootEl.querySelectorAll('[data-assist]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const em = allEmergencies.find((x) => x.emergencyId === btn.dataset.assist);
        if (!em) return;
        const ok = await confirmDialog({
          title: 'Mark Assistance Provided',
          message: `Record that you provided volunteer support for ${em.emergencyType} SOS (${em.emergencyId})? This logs a status update without modifying the victim's SOS record.`,
          confirmText: 'Confirm Assistance',
        });
        if (!ok) return;
        btn.disabled = true;
        try {
          const res = await recordVolunteerAssistance(em, profile);
          showToast(
            res.synced
              ? 'Assistance logged and shared with the rescue team.'
              : 'Your update is saved and waiting to be sent when you reconnect.',
            res.synced ? 'success' : 'info'
          );
          updateActiveView();
        } catch (err) {
          btn.disabled = false;
          showToast(getUserFriendlyError(err, "We couldn't record your assistance update. Please try again."), 'error');
        }
      })
    );
  }

  async function renderQueue() {
    const el = container.querySelector('#relay-queue-list');
    if (!el) return;
    const items = await getRelayQueue();
    if (!items.length) {
      el.innerHTML = `<div class="empty-state"><h4>All caught up</h4><p>Saved offline messages waiting to be delivered or relayed will appear here.</p></div>`;
      return;
    }

    el.innerHTML = `
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Reference</th>
              <th>Type</th>
              <th>Message</th>
              <th>Relays</th>
              <th>Status</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            ${items
              .map(
                (p) => `
              <tr>
                <td class="mono">${escapeHtml(String(p.message_id || '').slice(0, 14))}</td>
                <td>${escapeHtml(p.message_type)}</td>
                <td style="max-width:260px;">${escapeHtml(p.payload)}</td>
                <td class="mono tabular">${escapeHtml(p.hop_count)} / ${escapeHtml(p.maximum_hops)}</td>
                <td><span class="status-label status-${escapeHtml(p.acknowledgement_status)}">${escapeHtml(statusLabel(p.acknowledgement_status))}</span></td>
                <td>
                  <button type="button" class="btn btn-outline btn-sm" data-forward="${escapeHtml(p.message_id)}" ${!relayEnabled ? 'disabled' : ''}>
                    Relay Now
                  </button>
                </td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;

    el.querySelectorAll('[data-forward]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const pkt = items.find((i) => i.message_id === btn.dataset.forward);
        if (!pkt) return;
        btn.disabled = true;
        btn.textContent = 'Sending...';
        try {
          const res = await forwardBlePacket(pkt, {
            relayNodeName: profile.fullName || 'Volunteer',
            nodeId: profile.uid || '',
          });
          if (res.forwarded) {
            showToast(res.message || 'Packet handed off to nearby BLE device — awaiting acknowledgement.', 'success', 5000);
          } else if (res.queued) {
            showToast(res.message || 'Forwarding queued — waiting for a nearby device', 'info', 6000);
          } else {
            showToast(res.message || 'Forwarding failed. The packet remains in your queue.', 'warning', 6000);
          }
        } catch (err) {
          showToast('Forwarding queued — waiting for a nearby device', 'warning', 5500);
        } finally {
          renderQueue();
        }
      })
    );
  }

  function renderDashboardTab() {
    container.innerHTML = `
      <div class="page-heading">
        <div>
          <h1>Volunteer Dashboard</h1>
          <p>View incoming emergency requests, coordinate with rescue teams, and help pass along offline messages.</p>
        </div>
        ${renderHeaderControls()}
      </div>

      <div class="stats-grid stats-grid--5">
        <div class="stat-card">
          <div class="stat-label">Total Emergency Requests</div>
          <div class="stat-value" id="vol-stat-total">0</div>
          <div class="stat-note">All submitted requests</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Active Emergencies</div>
          <div class="stat-value stat-value--crimson" id="vol-stat-active">0</div>
          <div class="stat-note">Open right now</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Assigned Requests</div>
          <div class="stat-value" id="vol-stat-assigned">0</div>
          <div class="stat-note">Rescuer assigned</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Resolved Emergencies</div>
          <div class="stat-value stat-value--green" id="vol-stat-resolved">0</div>
          <div class="stat-note">Completed rescues</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Pending Assistance</div>
          <div class="stat-value stat-value--amber" id="vol-stat-pending">0</div>
          <div class="stat-note">Awaiting volunteer support</div>
        </div>
      </div>

      <div class="notice">
        <span><strong>Message Relay Status:</strong> ${escapeHtml(bleCaps.mode)}.</span>
      </div>

      <div class="grid-main-aside">
        <section class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Recent Emergency Requests</h3>
              <p class="card-subtitle">Read-only view of incoming victim SOS requests needing support.</p>
            </div>
            <a href="#/volunteer-dashboard?tab=requests" class="btn btn-outline btn-sm">View All Requests</a>
          </div>
          <div id="volunteer-recent-requests">
            <div class="loading-state"><span class="spinner"></span><span>Loading active emergency requests...</span></div>
          </div>
        </section>

        <aside class="card relay-radar-card">
          <div class="card-header" style="width:100%;">
            <div style="text-align:left;">
              <h3 class="card-title">Nearby Message Relay</h3>
              <p class="card-subtitle">Help deliver offline alerts</p>
            </div>
            <button type="button" class="btn btn-sm ${relayEnabled ? 'btn-success' : 'btn-outline'}" id="btn-toggle-relay">
              ${relayEnabled ? 'Relay On' : 'Relay Off'}
            </button>
          </div>

          <div class="ble-radar" aria-hidden="true">
            <div class="radar-ring radar-ring--3"></div>
            <div class="radar-ring radar-ring--2"></div>
            <div class="radar-ring radar-ring--1"></div>
            <div class="radar-center">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                <path d="M6.5 6.5l11 11L12 23V1l5.5 5.5-11 11"/>
              </svg>
            </div>
            <span class="radar-node radar-node--a"></span>
            <span class="radar-node radar-node--b"></span>
            <span class="radar-node radar-node--c"></span>
          </div>

          <p style="font-size:0.84rem;color:var(--text-secondary);">
            Saved offline messages are checked for duplicates and passed onward securely when nearby devices or internet access are available.
          </p>
          <div id="ble-scan-result" class="meta-line" style="justify-content:center;"></div>
        </aside>
      </div>

      <section class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Saved Offline Messages</h3>
            <p class="card-subtitle">Messages waiting to be passed to nearby devices or sent when reconnected.</p>
          </div>
          <button type="button" class="btn btn-outline btn-sm" id="btn-refresh-queue">Refresh Queue</button>
        </div>
        <div id="relay-queue-list"></div>
      </section>
    `;

    bindCommonHeaderListeners();

    container.querySelector('#btn-toggle-relay').addEventListener('click', async (e) => {
      relayEnabled = !relayEnabled;
      e.target.textContent = relayEnabled ? 'Relay On' : 'Relay Off';
      e.target.className = `btn btn-sm ${relayEnabled ? 'btn-success' : 'btn-outline'}`;
      try {
        await updateVolunteerState(profile.uid, {
          displayName: profile.fullName,
          region: profile.locationText || 'Local Sector',
          availability: container.querySelector('#vol-availability').value,
          relayEnabled,
          relayedCount: 0,
        });
        showToast(`Message relay ${relayEnabled ? 'turned on' : 'paused'}.`, 'info');
      } catch (err) {
        showToast(getUserFriendlyError(err, "We couldn't update your relay setting. Please try again."), 'error');
      }
      renderQueue();
    });

    container.querySelector('#btn-ble-scan').addEventListener('click', async () => {
      const out = container.querySelector('#ble-scan-result');
      out.textContent = 'Connecting to nearby ResQNet devices...';
      const res = await scanWebBluetoothDevice();
      if (res.ok) {
        out.textContent = `Connected to: ${res.device?.name || 'Nearby ResQNet Device'}`;
        showToast('Connected to a nearby device.', 'success');
      } else {
        out.textContent = res.reason;
        showToast(res.reason, 'warning', 5500);
      }
    });

    container.querySelector('#btn-refresh-queue').addEventListener('click', renderQueue);
    renderQueue();
  }

  function renderRequestsTab() {
    container.innerHTML = `
      <div class="page-heading">
        <div>
          <h1>Emergency Requests</h1>
          <p>Victim-submitted SOS requests available for read-only review, rescuer coordination, and assistance logging.</p>
        </div>
        ${renderHeaderControls()}
      </div>

      <section class="card">
        <div class="vol-filter-bar">
          <input type="search" id="vol-search" class="form-input" placeholder="Search by ID, victim name, type, or location..." value="${escapeHtml(searchText)}" />
          <select id="vol-priority-filter" class="form-select" aria-label="Filter by priority">
            <option value="all" ${priorityFilter === 'all' ? 'selected' : ''}>All Priorities</option>
            <option value="critical" ${priorityFilter === 'critical' ? 'selected' : ''}>Critical</option>
            <option value="high" ${priorityFilter === 'high' ? 'selected' : ''}>High</option>
            <option value="medium" ${priorityFilter === 'medium' ? 'selected' : ''}>Medium</option>
            <option value="low" ${priorityFilter === 'low' ? 'selected' : ''}>Low</option>
          </select>
          <select id="vol-status-filter" class="form-select" aria-label="Filter by status">
            <option value="all" ${statusFilter === 'all' ? 'selected' : ''}>All Statuses</option>
            <option value="active" ${statusFilter === 'active' ? 'selected' : ''}>Active Only</option>
            <option value="assigned" ${statusFilter === 'assigned' ? 'selected' : ''}>Assigned</option>
            <option value="unassigned" ${statusFilter === 'unassigned' ? 'selected' : ''}>Unassigned</option>
            <option value="pending_assistance" ${statusFilter === 'pending_assistance' ? 'selected' : ''}>Pending Assistance</option>
            <option value="resolved" ${statusFilter === 'resolved' ? 'selected' : ''}>Resolved</option>
          </select>
        </div>
        <div id="volunteer-requests-list">
          <div class="loading-state"><span class="spinner"></span><span>Loading emergency requests...</span></div>
        </div>
      </section>
    `;

    bindCommonHeaderListeners();

    container.querySelector('#vol-search').addEventListener('input', (e) => {
      searchText = e.target.value.trim().toLowerCase();
      updateRequestsList();
    });
    container.querySelector('#vol-priority-filter').addEventListener('change', (e) => {
      priorityFilter = e.target.value;
      updateRequestsList();
    });
    container.querySelector('#vol-status-filter').addEventListener('change', (e) => {
      statusFilter = e.target.value;
      updateRequestsList();
    });
  }

  function renderNearbyTab() {
    container.innerHTML = `
      <div class="page-heading">
        <div>
          <h1>Nearby Emergencies</h1>
          <p>Locate active emergency requests around your GPS position with priority indicators and directions.</p>
        </div>
        ${renderHeaderControls()}
      </div>

      <section class="card">
        <div class="vol-filter-bar">
          <select id="vol-radius-filter" class="form-select" aria-label="Filter by distance radius">
            <option value="all" ${radiusFilter === 'all' ? 'selected' : ''}>All Distances</option>
            <option value="5" ${radiusFilter === '5' ? 'selected' : ''}>Within 5 km</option>
            <option value="10" ${radiusFilter === '10' ? 'selected' : ''}>Within 10 km</option>
            <option value="25" ${radiusFilter === '25' ? 'selected' : ''}>Within 25 km</option>
            <option value="50" ${radiusFilter === '50' ? 'selected' : ''}>Within 50 km</option>
            <option value="100" ${radiusFilter === '100' ? 'selected' : ''}>Within 100 km</option>
          </select>
          <select id="vol-nearby-priority" class="form-select" aria-label="Filter by priority">
            <option value="all" ${priorityFilter === 'all' ? 'selected' : ''}>All Priorities</option>
            <option value="critical" ${priorityFilter === 'critical' ? 'selected' : ''}>Critical</option>
            <option value="high" ${priorityFilter === 'high' ? 'selected' : ''}>High</option>
            <option value="medium" ${priorityFilter === 'medium' ? 'selected' : ''}>Medium</option>
            <option value="low" ${priorityFilter === 'low' ? 'selected' : ''}>Low</option>
          </select>
          <span id="vol-location-status" class="meta-line"></span>
        </div>

        <div id="volunteer-map" class="map-container"></div>

        <div class="map-legend" aria-label="Marker priority legend">
          <span class="map-legend-item"><span class="map-legend-dot" style="background:#c81e2b;"></span>Critical</span>
          <span class="map-legend-item"><span class="map-legend-dot" style="background:#c97a06;"></span>High</span>
          <span class="map-legend-item"><span class="map-legend-dot" style="background:#1d5fb8;"></span>Medium</span>
          <span class="map-legend-item"><span class="map-legend-dot" style="background:#1f8a4c;"></span>Low</span>
          <span class="map-legend-item"><span class="map-legend-dot" style="background:#0b1f3a;"></span>Your Location</span>
        </div>
      </section>

      <section class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Nearby Request List</h3>
            <p class="card-subtitle">Sorted nearest-first when GPS is enabled.</p>
          </div>
          <span id="vol-nearby-count" class="meta-line tabular"></span>
        </div>
        <div id="volunteer-nearby-list">
          <div class="loading-state"><span class="spinner"></span><span>Loading nearby emergencies...</span></div>
        </div>
      </section>
    `;

    bindCommonHeaderListeners();

    container.querySelector('#vol-radius-filter').addEventListener('change', (e) => {
      radiusFilter = e.target.value;
      updateNearbyView();
    });
    container.querySelector('#vol-nearby-priority').addEventListener('change', (e) => {
      priorityFilter = e.target.value;
      updateNearbyView();
    });
  }

  function bindCommonHeaderListeners() {
    const availEl = container.querySelector('#vol-availability');
    if (availEl) {
      availEl.addEventListener('change', async (e) => {
        try {
          await updateVolunteerState(profile.uid, {
            displayName: profile.fullName,
            region: profile.locationText || 'Local Sector',
            availability: e.target.value,
            relayEnabled,
            relayedCount: 0,
          });
          showToast(`Availability set to ${statusLabel(e.target.value)}.`, 'success');
        } catch (err) {
          showToast(getUserFriendlyError(err, "We couldn't update your availability. Please try again."), 'error');
        }
      });
    }

    const locBtn = container.querySelector('#btn-detect-loc');
    if (locBtn) {
      locBtn.addEventListener('click', async () => {
        locBtn.disabled = true;
        locBtn.textContent = 'Locating...';
        const loc = await getCurrentLocation();
        locBtn.disabled = false;
        if (loc.ok) {
          userLocation = loc;
          locBtn.textContent = 'Update GPS';
          showToast(`Location updated (${formatCoords(loc.latitude, loc.longitude)}).`, 'success');
          updateActiveView();
        } else {
          locBtn.textContent = 'Detect My Location';
          showToast(loc.error || 'Could not detect GPS location.', 'warning');
        }
      });
    }
  }

  function updateDashboardMetricsAndRecent() {
    const {
      total,
      activeCount,
      assignedCount,
      resolvedCount,
      pendingAssistanceCount,
      active,
      assistedSet,
    } = computeMetrics();

    const setVal = (id, val) => {
      const node = container.querySelector(id);
      if (node) node.textContent = String(val);
    };
    setVal('#vol-stat-total', total);
    setVal('#vol-stat-active', activeCount);
    setVal('#vol-stat-assigned', assignedCount);
    setVal('#vol-stat-resolved', resolvedCount);
    setVal('#vol-stat-pending', pendingAssistanceCount);

    const recentEl = container.querySelector('#volunteer-recent-requests');
    if (!recentEl) return;
    const recent = active.slice(0, 4);
    if (!recent.length) {
      recentEl.innerHTML = `<div class="empty-state"><h4>No active emergency requests</h4><p>Incoming victim SOS requests will appear here automatically for coordination and relay.</p></div>`;
      return;
    }
    recentEl.innerHTML = recent.map((em) => renderRequestCardHtml(em, assistedSet)).join('');
    bindRequestCardActions(recentEl);
  }

  function updateRequestsList() {
    const listEl = container.querySelector('#volunteer-requests-list');
    if (!listEl) return;
    const { assistedSet } = computeMetrics();

    const filtered = allEmergencies.filter((em) => {
      if (priorityFilter !== 'all' && em.severity !== priorityFilter) return false;
      if (statusFilter === 'active' && (em.status === 'resolved' || em.status === 'rejected')) return false;
      if (statusFilter === 'assigned' && !em.assignedRescuerUid) return false;
      if (statusFilter === 'unassigned' && (em.assignedRescuerUid || em.status === 'resolved' || em.status === 'rejected')) return false;
      if (statusFilter === 'pending_assistance' && (em.status === 'resolved' || em.status === 'rejected' || assistedSet.has(em.emergencyId))) return false;
      if (statusFilter === 'resolved' && em.status !== 'resolved') return false;

      if (searchText) {
        const hay = `${em.emergencyId} ${em.victimName} ${em.emergencyType} ${em.address} ${em.assignedRescuerName}`.toLowerCase();
        if (!hay.includes(searchText)) return false;
      }
      return true;
    });

    if (!filtered.length) {
      listEl.innerHTML = `<div class="empty-state"><h4>No matching emergency requests</h4><p>Adjust your search or filter criteria, or wait for incoming SOS alerts.</p></div>`;
      return;
    }

    listEl.innerHTML = filtered.map((em) => renderRequestCardHtml(em, assistedSet)).join('');
    bindRequestCardActions(listEl);
  }

  function updateNearbyView() {
    const mapEl = container.querySelector('#volunteer-map');
    const listEl = container.querySelector('#volunteer-nearby-list');
    const statusEl = container.querySelector('#vol-location-status');
    const countEl = container.querySelector('#vol-nearby-count');
    if (!mapEl || !listEl) return;

    if (statusEl) {
      statusEl.textContent = userLocation
        ? `Your GPS: ${formatCoords(userLocation.latitude, userLocation.longitude)}`
        : 'GPS not set — click Detect My Location to filter by radius.';
    }

    const active = allEmergencies.filter((e) => e.status !== 'resolved' && e.status !== 'rejected');
    const maxKm = radiusFilter === 'all' ? null : Number(radiusFilter);

    const enriched = active
      .map((em) => {
        const dist = computeDistanceLabel(em, userLocation);
        return { em, km: dist.km, distLabel: dist.label };
      })
      .filter(({ em, km }) => {
        if (priorityFilter !== 'all' && em.severity !== priorityFilter) return false;
        if (maxKm != null && userLocation) {
          if (km == null || km > maxKm) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (a.km != null && b.km != null) return a.km - b.km;
        if (a.km != null) return -1;
        if (b.km != null) return 1;
        return 0;
      });

    if (countEl) {
      countEl.textContent = `${enriched.length} shown`;
    }

    destroyMap();
    activeMap = renderEmergencyMap(
      mapEl,
      enriched.map((x) => x.em),
      {
        userLocation,
        colorBy: 'priority',
        onSelect: (id) => navigate(`/emergency-details?id=${encodeURIComponent(id)}`),
      }
    );

    if (!enriched.length) {
      listEl.innerHTML = `<div class="empty-state"><h4>No nearby emergencies found</h4><p>Try expanding the distance radius or clearing the priority filter.</p></div>`;
      return;
    }

    listEl.innerHTML = enriched
      .map(({ em, distLabel }) => {
        const navUrl = getNavigationUrl(em.latitude, em.longitude);
        return `
          <article class="request-card ${em.severity === 'critical' ? 'request-card--critical' : ''}" style="margin-bottom:10px;">
            <div class="request-card-top">
              <div>
                <h3>${escapeHtml(em.emergencyType)} Emergency — ${escapeHtml(em.victimName || 'Victim')}</h3>
                <div class="meta-line" style="margin-top:4px;">
                  <span class="mono">${escapeHtml(em.emergencyId)}</span>
                  <span class="meta-sep">·</span>
                  <span class="status-label status-${escapeHtml(em.severity)}">${escapeHtml(em.severity)}</span>
                  <span class="meta-sep">·</span>
                  <span>${escapeHtml(distLabel)}</span>
                </div>
              </div>
              <span class="status-label status-${escapeHtml(em.status)}">${escapeHtml(statusLabel(em.status))}</span>
            </div>
            <div class="meta-line">
              <span class="mono">${escapeHtml(formatCoords(em.latitude, em.longitude, em.locationStatus))}</span>
              <span class="meta-sep">·</span>
              <span>${escapeHtml(em.address || 'Approximate sector')}</span>
            </div>
            <div class="action-row">
              <button type="button" class="btn btn-navy btn-sm" data-details="${escapeHtml(em.emergencyId)}">View Details</button>
              <button type="button" class="btn btn-outline btn-sm" data-relay="${escapeHtml(em.emergencyId)}">Relay Message</button>
              ${
                navUrl
                  ? `<a href="${escapeHtml(navUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-outline btn-sm">Navigate</a>`
                  : `<button type="button" class="btn btn-outline btn-sm" disabled>No GPS</button>`
              }
            </div>
          </article>
        `;
      })
      .join('');

    listEl.querySelectorAll('[data-details]').forEach((btn) =>
      btn.addEventListener('click', () =>
        navigate(`/emergency-details?id=${encodeURIComponent(btn.dataset.details)}`)
      )
    );
    listEl.querySelectorAll('[data-relay]').forEach((btn) =>
      btn.addEventListener('click', () =>
        navigate(`/messages?id=${encodeURIComponent(btn.dataset.relay)}&target=all`)
      )
    );
  }

  function updateActiveView() {
    if (activeTab === 'dashboard') updateDashboardMetricsAndRecent();
    else if (activeTab === 'requests') updateRequestsList();
    else if (activeTab === 'nearby') updateNearbyView();
  }

  async function mergeOfflineFallback(remoteItems) {
    const map = new Map();
    for (const item of remoteItems) {
      map.set(item.emergencyId, { ...item, syncStatus: 'synced' });
    }
    const cached = await getOfflineEmergencies();
    for (const off of cached) {
      if (!map.has(off.emergencyId)) {
        map.set(off.emergencyId, off);
      }
    }
    allEmergencies = Array.from(map.values());
    updateActiveView();
  }

  // Render selected tab skeleton immediately
  if (activeTab === 'dashboard') renderDashboardTab();
  else if (activeTab === 'requests') renderRequestsTab();
  else renderNearbyTab();

  unsubAck = registerBleAckHandler(() => {
    renderQueue();
    showToast('A nearby device acknowledged the forwarded emergency packet.', 'success');
  });

  if (isOnline()) {
    unsub = subscribeEmergencies(
      profile,
      (items) => mergeOfflineFallback(items),
      (err) => {
        showToast(getUserFriendlyError(err, 'Unable to load emergency requests right now.'), 'error');
        mergeOfflineFallback([]);
      }
    );
  } else {
    mergeOfflineFallback([]);
  }

  return () => {
    destroyMap();
    if (unsub) unsub();
    if (unsubAck) unsubAck();
  };
}
