// ResQNet — Rescuer Dashboard Controller
// Full lifecycle management: Overview, Incoming SOS, Active Ops, Emergency Map,
// Volunteer Coordination, Rescue History & real BLE/offline queue integration.
import { escapeHtml, formatCoords, formatDateTime, getHashParams, statusLabel, getUserFriendlyError } from './utils.js';
import {
  subscribeEmergencies,
  acceptEmergencyAsRescuer,
  updateEmergencyStatusWithLog,
  updateRescuerAvailability,
  listAllVolunteers,
  assignVolunteerToEmergency,
} from './firebase-service.js';
import { getOfflineEmergencies } from './offline-storage.js';
import { renderEmergencyMap, getCurrentLocation, calculateDistanceKm, formatDistance } from './location.js';
import { isApprovedRescuer } from './role-management.js';
import { refreshProfile } from './auth.js';
import { isOnline } from './network-status.js';
import { getBleCapabilities, scanWebBluetoothDevice, forwardBlePacket, registerBleAckHandler } from './ble-service.js';
import { getRelayQueue } from './ble-message-queue.js';
import { syncPendingOfflineRecords } from './sos.js';
import { showToast, confirmDialog } from './notifications.js';

const RESCUE_STATUS_FLOW = [
  { value: 'sos_received', label: 'SOS Received' },
  { value: 'acknowledged', label: 'Acknowledged' },
  { value: 'rescuer_assigned', label: 'Rescue Team Assigned' },
  { value: 'help_on_the_way', label: 'Team En Route' },
  { value: 'reached_location', label: 'Reached Location' },
  { value: 'victim_assisted', label: 'Victim Assisted' },
  { value: 'resolved', label: 'Emergency Resolved' },
];

function getNavigationUrl(lat, lng) {
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng) || (nLat === 0 && nLng === 0)) {
    return null;
  }
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${nLat},${nLng}`)}`;
}

function communicationModeLabel(sourceMode) {
  if (sourceMode === 'ble_relay') return 'Relayed';
  if (sourceMode === 'offline_sync') return 'Sent After Reconnect';
  return 'Online';
}

function ackStateLabel(em) {
  if (em.status === 'sos_sent' || em.status === 'request_received') return 'Pending';
  if (em.status === 'sos_received') return 'Received';
  return 'Acknowledged';
}

export function renderRescuerDashboard(container, { profile, navigate }) {
  const approved = isApprovedRescuer(profile);
  if (!approved) {
    const isRejected = profile.approvalStatus === 'rejected';
    container.innerHTML = `
      <div class="page-heading">
        <div>
          <h1>Rescuer Operations Portal</h1>
          <p>${isRejected ? 'Your rescuer application was rejected by an administrator.' : 'Your rescuer account is awaiting administrator approval.'}</p>
        </div>
      </div>
      <div class="card">
        <div class="notice notice--warning" style="margin-bottom:16px;">
          <span><strong>Account Status: ${escapeHtml(statusLabel(profile.approvalStatus || 'pending'))}</strong> — ${
            isRejected
              ? 'Access to emergency rescue operations has been denied for this account.'
              : 'Your rescuer account is awaiting administrator approval. You cannot view or manage emergency records until approved.'
          }</span>
        </div>
        <p style="color:var(--text-secondary);margin-bottom:16px;">
          ${
            isRejected
              ? 'If you believe this is a mistake, contact a ResQNet administrator. You can still use standard victim safety features meanwhile.'
              : 'An administrator will review your Rescue Team request. You can refresh this page after approval or use standard emergency safety features meanwhile.'
          }
        </p>
        <div class="action-row">
          <button type="button" class="btn btn-primary btn-sm" id="btn-rescuer-recheck">Refresh Status</button>
          <a href="#/victim-dashboard" class="btn btn-navy btn-sm">Open Victim Dashboard</a>
          <a href="#/profile" class="btn btn-outline btn-sm">View Profile</a>
        </div>
      </div>
    `;
    const recheckBtn = container.querySelector('#btn-rescuer-recheck');
    if (recheckBtn) {
      recheckBtn.addEventListener('click', async () => {
        recheckBtn.disabled = true;
        recheckBtn.textContent = 'Checking...';
        const updated = await refreshProfile();
        if (isApprovedRescuer(updated)) {
          showToast('Access restored! Loading Rescuer Operations Dashboard.', 'success');
          navigate('/rescuer-dashboard');
        } else {
          recheckBtn.disabled = false;
          recheckBtn.textContent = 'Refresh Status';
          showToast(`Current status: ${statusLabel(updated?.approvalStatus || profile.approvalStatus)}.`, 'info');
        }
      });
    }
    return () => {};
  }

  const tabParam = getHashParams().get('tab') || 'dashboard';
  const activeTab = ['dashboard', 'incoming', 'active', 'map', 'volunteers', 'history'].includes(tabParam)
    ? tabParam
    : 'dashboard';

  const bleCaps = getBleCapabilities();
  let allEmergencies = [];
  let volunteers = [];
  let unsub = null;
  let unsubAck = null;
  let activeMap = null;
  let rescuerLocation = null;
  let shareLocationEnabled = false;
  let priorityFilter = 'all';
  let searchText = '';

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
    const total = allEmergencies.length;
    const isOpen = (e) => e.status !== 'resolved' && e.status !== 'rejected';
    const incoming = allEmergencies.filter(
      (e) => isOpen(e) && !e.assignedRescuerUid
    );
    const activeOps = allEmergencies.filter(
      (e) =>
        isOpen(e) &&
        (e.assignedRescuerUid === profile.uid ||
          ['rescuer_assigned', 'help_on_the_way', 'reached_location', 'victim_assisted'].includes(e.status))
    );
    const assigned = allEmergencies.filter((e) => isOpen(e) && Boolean(e.assignedRescuerUid));
    const resolved = allEmergencies.filter((e) => e.status === 'resolved');
    const availableVolunteers = volunteers.filter((v) => v.availability === 'available');
    return { total, incoming, activeOps, assigned, resolved, availableVolunteers };
  }

  function renderTopControls() {
    return `
      <div class="action-row">
        <button type="button" class="btn ${shareLocationEnabled ? 'btn-success' : 'btn-outline'} btn-sm" id="btn-share-loc">
          ${shareLocationEnabled ? 'Location Shared' : 'Share My Location'}
        </button>
        <div class="availability-control">
          <select id="rescuer-availability" class="form-select" style="width:auto;min-height:38px;padding:6px 12px;" aria-label="Availability">
            <option value="available" ${profile.availability === 'available' ? 'selected' : ''}>Available</option>
            <option value="busy" ${profile.availability === 'busy' ? 'selected' : ''}>Busy on Mission</option>
            <option value="offline" ${profile.availability === 'offline' ? 'selected' : ''}>Offline</option>
          </select>
        </div>
      </div>
    `;
  }

  function bindTopControls() {
    const availEl = container.querySelector('#rescuer-availability');
    if (availEl) {
      availEl.addEventListener('change', async (e) => {
        try {
          await updateRescuerAvailability(profile.uid, e.target.value);
          showToast(`Availability updated to ${statusLabel(e.target.value)}.`, 'success');
        } catch (err) {
          showToast(getUserFriendlyError(err, "We couldn't update your availability. Please try again."), 'error');
        }
      });
    }

    const shareBtn = container.querySelector('#btn-share-loc');
    if (shareBtn) {
      shareBtn.addEventListener('click', async () => {
        if (shareLocationEnabled) {
          shareLocationEnabled = false;
          rescuerLocation = null;
          shareBtn.className = 'btn btn-outline btn-sm';
          shareBtn.textContent = 'Share My Location';
          showToast('Location sharing paused.', 'info');
          updateView();
          return;
        }
        shareBtn.disabled = true;
        shareBtn.textContent = 'Locating...';
        const loc = await getCurrentLocation();
        shareBtn.disabled = false;
        if (loc.ok) {
          rescuerLocation = loc;
          shareLocationEnabled = true;
          shareBtn.className = 'btn btn-success btn-sm';
          shareBtn.textContent = 'Location Shared';
          showToast(`Location sharing active (${formatCoords(loc.latitude, loc.longitude)}).`, 'success');
          updateView();
        } else {
          shareBtn.className = 'btn btn-outline btn-sm';
          shareBtn.textContent = 'Share My Location';
          showToast(loc.error || 'Could not access GPS location.', 'warning');
        }
      });
    }
  }

  function renderBlePanelHtml() {
    return `
      <section class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Offline Messages &amp; Nearby Relay</h3>
            <p class="card-subtitle">View saved emergency messages waiting to be delivered or passed to nearby devices.</p>
          </div>
          <div class="action-row">
            <button type="button" class="btn btn-navy btn-sm" id="btn-rescuer-ble-scan">Find Nearby Devices</button>
            <button type="button" class="btn btn-outline btn-sm" id="btn-rescuer-sync">Send Saved Updates</button>
          </div>
        </div>
        <div class="notice ${bleCaps.hasNativeBridge ? '' : 'notice--warning'}">
          <span><strong>Connectivity Status:</strong> ${escapeHtml(bleCaps.mode)}.</span>
        </div>
        <div class="ble-caps-grid">
          <div class="ble-cap-row">
            <span>Nearby Device Search</span>
            <span class="status-label ${bleCaps.hasWebBluetooth || bleCaps.hasNativeBridge ? 'status-approved' : 'status-pending'}">${bleCaps.hasWebBluetooth || bleCaps.hasNativeBridge ? 'Available' : 'Unavailable Here'}</span>
          </div>
          <div class="ble-cap-row">
            <span>Direct Device Relay</span>
            <span class="status-label ${bleCaps.hasNativeBridge ? 'status-approved' : 'status-pending'}">${bleCaps.hasNativeBridge ? 'Connected' : 'Mobile App Needed'}</span>
          </div>
          <div class="ble-cap-row">
            <span>Automatic Delivery on Reconnect</span>
            <span class="status-label status-approved">Active</span>
          </div>
          <div class="ble-cap-row">
            <span>Offline Message Saving</span>
            <span class="status-label status-approved">Active</span>
          </div>
        </div>
        <div id="rescuer-ble-scan-result" class="meta-line" style="margin-top:10px;"></div>
        <div id="rescuer-relay-queue" style="margin-top:14px;"></div>
      </section>
    `;
  }

  async function renderRelayQueueTable() {
    const el = container.querySelector('#rescuer-relay-queue');
    if (!el) return;
    const queue = await getRelayQueue();
    if (!queue.length) {
      el.innerHTML = `<div class="empty-state" style="padding:18px;"><h4>All caught up</h4><p>Any offline messages awaiting delivery or relay will appear here.</p></div>`;
      return;
    }
    el.innerHTML = `
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Reference</th>
              <th>From</th>
              <th>Message</th>
              <th>Relays</th>
              <th>Status</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            ${queue
              .map(
                (p) => `
              <tr>
                <td class="mono">${escapeHtml(String(p.message_id || '').slice(0, 14))}</td>
                <td>${escapeHtml(p.sender_name || p.sender_role)}</td>
                <td style="max-width:260px;">${escapeHtml(p.payload)}</td>
                <td class="mono tabular">${escapeHtml(p.hop_count)}/${escapeHtml(p.maximum_hops)}</td>
                <td><span class="status-label status-${escapeHtml(p.acknowledgement_status)}">${escapeHtml(statusLabel(p.acknowledgement_status))}</span></td>
                <td>
                  <button type="button" class="btn btn-outline btn-sm" data-step-hop="${escapeHtml(p.message_id)}">Relay Now</button>
                </td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;

    el.querySelectorAll('[data-step-hop]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const pkt = queue.find((x) => x.message_id === btn.dataset.stepHop);
        if (!pkt) return;
        btn.disabled = true;
        btn.textContent = 'Sending...';
        try {
          const res = await forwardBlePacket(pkt, {
            relayNodeName: profile.fullName || 'Rescue Team',
            nodeId: profile.uid || '',
          });
          if (res.forwarded) {
            showToast(res.message || 'Packet handed off to nearby BLE device — awaiting acknowledgement.', 'success', 5000);
          } else if (res.queued) {
            showToast(res.message || 'Forwarding queued — waiting for a nearby device', 'info', 6000);
          } else {
            showToast(res.message || 'Forwarding failed. The packet remains in your queue.', 'warning', 6000);
          }
        } catch {
          showToast('Forwarding queued — waiting for a nearby device', 'warning', 5500);
        } finally {
          renderRelayQueueTable();
        }
      })
    );
  }

  function bindBlePanelListeners() {
    const scanBtn = container.querySelector('#btn-rescuer-ble-scan');
    if (scanBtn) {
      scanBtn.addEventListener('click', async () => {
        const out = container.querySelector('#rescuer-ble-scan-result');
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
    }

    const syncBtn = container.querySelector('#btn-rescuer-sync');
    if (syncBtn) {
      syncBtn.addEventListener('click', async () => {
        syncBtn.disabled = true;
        const res = await syncPendingOfflineRecords(profile);
        syncBtn.disabled = false;
        showToast(
          res.syncedMessages > 0 || res.syncedEmergencies > 0
            ? `Sent ${res.syncedEmergencies} alert(s) and ${res.syncedMessages} saved message(s).`
            : 'All updates are already sent.',
          res.syncedMessages > 0 || res.syncedEmergencies > 0 ? 'success' : 'info'
        );
        renderRelayQueueTable();
      });
    }
    renderRelayQueueTable();
  }

  function openAssignVolunteerModal(em) {
    const modalRoot = document.getElementById('modal-root');
    if (!modalRoot) return;
    if (!volunteers.length) {
      showToast('No registered volunteers available right now.', 'info');
      return;
    }

    const optionsHtml = volunteers
      .map(
        (v) =>
          `<option value="${escapeHtml(v.uid || v.id)}">${escapeHtml(v.displayName || 'Volunteer')} — ${escapeHtml(statusLabel(v.availability))} (${escapeHtml(v.region || 'Local Sector')})</option>`
      )
      .join('');

    modalRoot.innerHTML = `
      <div class="modal-backdrop" id="vol-assign-backdrop">
        <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="vol-assign-title">
          <h3 id="vol-assign-title">Assign Volunteer</h3>
          <p style="font-size:0.86rem;color:var(--text-secondary);margin-top:4px;">
            Assign a volunteer to assist <strong>${escapeHtml(em.emergencyType)} SOS</strong> (<span class="mono">${escapeHtml(em.emergencyId)}</span>).
          </p>
          <div class="form-group" style="margin-top:14px;">
            <label class="form-label" for="assign-vol-select">Volunteer</label>
            <select id="assign-vol-select" class="form-select">${optionsHtml}</select>
          </div>
          <div class="form-group">
            <label class="form-label" for="assign-vol-note">Instructions</label>
            <textarea id="assign-vol-note" class="form-textarea" rows="3" placeholder="e.g., Coordinate relay coverage and check access road near the landmark."></textarea>
          </div>
          <div class="action-row" style="justify-content:flex-end;margin-top:14px;">
            <button type="button" class="btn btn-outline btn-sm" id="btn-assign-cancel">Cancel</button>
            <button type="button" class="btn btn-primary btn-sm" id="btn-assign-confirm">Assign &amp; Notify</button>
          </div>
        </div>
      </div>
    `;

    const close = () => {
      modalRoot.innerHTML = '';
    };
    modalRoot.querySelector('#btn-assign-cancel').addEventListener('click', close);
    modalRoot.querySelector('#vol-assign-backdrop').addEventListener('click', (e) => {
      if (e.target.id === 'vol-assign-backdrop') close();
    });
    modalRoot.querySelector('#btn-assign-confirm').addEventListener('click', async () => {
      const volId = modalRoot.querySelector('#assign-vol-select').value;
      const note = modalRoot.querySelector('#assign-vol-note').value.trim();
      const vol = volunteers.find((v) => (v.uid || v.id) === volId);
      if (!vol) return;
      try {
        await assignVolunteerToEmergency(em, vol, profile, note);
        showToast(`Assigned ${vol.displayName || 'Volunteer'} and sent instructions.`, 'success');
        close();
      } catch (err) {
        showToast(getUserFriendlyError(err, "We couldn't assign this volunteer. Please try again."), 'error');
      }
    });
  }

  function renderAlertCardHtml(em, { showStatusControl = false } = {}) {
    const isResolved = em.status === 'resolved' || em.status === 'rejected';
    const navUrl = getNavigationUrl(em.latitude, em.longitude);
    const contactText = em.victimPhone || em.victimContact || 'Protected (use Victim Messages)';
    const dist = rescuerLocation
      ? formatDistance(calculateDistanceKm(rescuerLocation.latitude, rescuerLocation.longitude, em.latitude, em.longitude))
      : null;

    return `
      <article class="request-card ${em.severity === 'critical' && !isResolved ? 'request-card--critical' : ''}">
        <div class="request-card-top">
          <div>
            <h3>${escapeHtml(em.emergencyType)} SOS — ${escapeHtml(em.victimName || 'Victim')}</h3>
            <div class="meta-line" style="margin-top:4px;">
              <span class="mono">${escapeHtml(em.emergencyId)}</span>
              <span class="meta-sep">·</span>
              <span class="status-label status-${escapeHtml(em.severity)}">Priority: ${escapeHtml(em.severity)}</span>
              <span class="meta-sep">·</span>
              <span class="tabular">${escapeHtml(em.peopleCount || 1)} people</span>
              ${dist ? `<span class="meta-sep">·</span><span>${escapeHtml(dist)}</span>` : ''}
            </div>
          </div>
          <span class="status-label status-${escapeHtml(em.status)}">${escapeHtml(statusLabel(em.status))}</span>
        </div>

        <p class="request-desc">${escapeHtml(em.description || 'Immediate assistance requested.')}</p>

        <div class="rescuer-meta-grid">
          <div class="rescuer-meta-item">
            <span class="rescuer-meta-label">Victim Name</span>
            <span class="rescuer-meta-val">${escapeHtml(em.victimName || 'Unknown')}</span>
          </div>
          <div class="rescuer-meta-item">
            <span class="rescuer-meta-label">Contact Info</span>
            <span class="rescuer-meta-val">${escapeHtml(contactText)}</span>
          </div>
          <div class="rescuer-meta-item">
            <span class="rescuer-meta-label">Request Timestamp</span>
            <span class="rescuer-meta-val">${escapeHtml(formatDateTime(em.createdAt || em.clientCreatedAt))}</span>
          </div>
          <div class="rescuer-meta-item">
            <span class="rescuer-meta-label">Current Address</span>
            <span class="rescuer-meta-val">${escapeHtml(em.address || 'Landmark pending')}</span>
          </div>
          <div class="rescuer-meta-item">
            <span class="rescuer-meta-label">GPS Coordinates</span>
            <span class="rescuer-meta-val mono">${
              em.locationStatus === 'unavailable' || !navUrl
                ? `<span class="status-label status-pending">Location unavailable</span>`
                : escapeHtml(formatCoords(em.latitude, em.longitude, em.locationStatus))
            }</span>
          </div>
          <div class="rescuer-meta-item">
            <span class="rescuer-meta-label">Comms / Ack</span>
            <span class="rescuer-meta-val">${escapeHtml(communicationModeLabel(em.sourceMode))} (${escapeHtml(em.hopCount || 0)} hops) · ${escapeHtml(ackStateLabel(em))}</span>
          </div>
        </div>

        <div class="action-row">
          ${
            !em.assignedRescuerUid && !isResolved
              ? `<button type="button" class="btn btn-primary btn-sm" data-accept="${escapeHtml(em.emergencyId)}">Accept SOS</button>
                 <button type="button" class="btn btn-navy btn-sm" data-ack-sos="${escapeHtml(em.emergencyId)}">Acknowledge Request</button>
                 <button type="button" class="btn btn-danger-outline btn-sm" data-reject="${escapeHtml(em.emergencyId)}">Reject</button>`
              : ''
          }
          ${
            showStatusControl && !isResolved
              ? `<select class="form-select status-select-inline" data-status-select="${escapeHtml(em.emergencyId)}" aria-label="Update rescue status">
                  ${RESCUE_STATUS_FLOW.map(
                    (s) =>
                      `<option value="${escapeHtml(s.value)}" ${em.status === s.value ? 'selected' : ''}>${escapeHtml(s.label)}</option>`
                  ).join('')}
                </select>`
              : ''
          }
          ${
            navUrl && em.locationStatus !== 'unavailable'
              ? `<a href="${escapeHtml(navUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-outline btn-sm">View Location</a>`
              : `<button type="button" class="btn btn-outline btn-sm" disabled title="Victim GPS coordinates unavailable">No GPS</button>`
          }
          <button type="button" class="btn btn-outline btn-sm" data-details="${escapeHtml(em.emergencyId)}">View Victim Details</button>
          <button type="button" class="btn btn-outline btn-sm" data-assign-vol="${escapeHtml(em.emergencyId)}" ${isResolved ? 'disabled' : ''}>Assign Volunteer</button>
          <button type="button" class="btn btn-outline btn-sm" data-chat="${escapeHtml(em.emergencyId)}">Victim Messages</button>
        </div>
      </article>
    `;
  }

  function bindAlertCardActions(rootEl) {
    rootEl.querySelectorAll('[data-accept]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const em = allEmergencies.find((x) => x.emergencyId === btn.dataset.accept);
        if (!em) return;
        try {
          await acceptEmergencyAsRescuer(em, profile);
          await updateEmergencyStatusWithLog(
            { ...em, assignedRescuerUid: profile.uid, assignedRescuerName: profile.fullName },
            'rescuer_assigned',
            profile,
            'SOS accepted and moved to Active Rescue Operations.'
          );
          showToast(`Accepted ${em.emergencyType} SOS from ${em.victimName}.`, 'success');
        } catch (err) {
          showToast(getUserFriendlyError(err, "We couldn't accept this SOS request. Please try again."), 'error');
        }
      })
    );

    rootEl.querySelectorAll('[data-ack-sos]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const em = allEmergencies.find((x) => x.emergencyId === btn.dataset.ackSos);
        if (!em) return;
        try {
          await updateEmergencyStatusWithLog(em, 'acknowledged', profile, 'Request acknowledged by rescue team.');
          showToast('SOS request acknowledged.', 'success');
        } catch (err) {
          showToast(getUserFriendlyError(err, "We couldn't acknowledge this request. Please try again."), 'error');
        }
      })
    );

    rootEl.querySelectorAll('[data-reject]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const em = allEmergencies.find((x) => x.emergencyId === btn.dataset.reject);
        if (!em) return;
        const ok = await confirmDialog({
          title: 'Reject Emergency Request',
          message: 'Confirm marking this request as rejected?',
          confirmText: 'Reject Request',
          danger: true,
        });
        if (!ok) return;
        try {
          await updateEmergencyStatusWithLog(em, 'rejected', profile, 'Marked rejected by rescuer.');
          showToast('Emergency request marked rejected.', 'info');
        } catch (err) {
          showToast(getUserFriendlyError(err, "We couldn't reject this request. Please try again."), 'error');
        }
      })
    );

    rootEl.querySelectorAll('[data-status-select]').forEach((sel) =>
      sel.addEventListener('change', async () => {
        const em = allEmergencies.find((x) => x.emergencyId === sel.dataset.statusSelect);
        if (!em) return;
        const nextStatus = sel.value;
        try {
          await updateEmergencyStatusWithLog(em, nextStatus, profile);
          showToast(`Status updated to ${statusLabel(nextStatus)} and logged.`, 'success');
        } catch (err) {
          showToast(getUserFriendlyError(err, "We couldn't update the rescue status. Please try again."), 'error');
        }
      })
    );

    rootEl.querySelectorAll('[data-details]').forEach((btn) =>
      btn.addEventListener('click', () =>
        navigate(`/emergency-details?id=${encodeURIComponent(btn.dataset.details)}`)
      )
    );

    rootEl.querySelectorAll('[data-assign-vol]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const em = allEmergencies.find((x) => x.emergencyId === btn.dataset.assignVol);
        if (em) openAssignVolunteerModal(em);
      })
    );

    rootEl.querySelectorAll('[data-chat]').forEach((btn) =>
      btn.addEventListener('click', () =>
        navigate(`/messages?id=${encodeURIComponent(btn.dataset.chat)}&target=victim`)
      )
    );
  }

  function renderDashboardTab() {
    container.innerHTML = `
      <div class="page-heading">
        <div>
          <h1>Rescuer Dashboard</h1>
          <p>Receive, acknowledge, coordinate, and resolve emergency SOS requests in real time.</p>
        </div>
        ${renderTopControls()}
      </div>

      <div class="stats-grid stats-grid--6">
        <div class="stat-card">
          <div class="stat-label">Total SOS Alerts</div>
          <div class="stat-value" id="r-stat-total">0</div>
          <div class="stat-note">All recorded alerts</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">New Emergency Alerts</div>
          <div class="stat-value stat-value--crimson" id="r-stat-new">0</div>
          <div class="stat-note">Awaiting pickup</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Active Rescue Operations</div>
          <div class="stat-value stat-value--amber" id="r-stat-active">0</div>
          <div class="stat-note">In progress</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Assigned Emergencies</div>
          <div class="stat-value" id="r-stat-assigned">0</div>
          <div class="stat-note">Rescuer assigned</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Resolved Emergencies</div>
          <div class="stat-value stat-value--green" id="r-stat-resolved">0</div>
          <div class="stat-note">Completed rescues</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Available Volunteers</div>
          <div class="stat-value" id="r-stat-vols">0</div>
          <div class="stat-note">Ready to assist</div>
        </div>
      </div>

      <section class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Live Incident Overview Map</h3>
            <p class="card-subtitle">Click a marker to inspect victim details and open navigation.</p>
          </div>
          <a href="#/rescuer-dashboard?tab=map" class="btn btn-outline btn-sm">Expand Map</a>
        </div>
        <div id="rescuer-overview-map" class="map-container"></div>
      </section>

      ${renderBlePanelHtml()}

      <section class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Priority Incoming Alerts</h3>
            <p class="card-subtitle">Newest unassigned SOS alerts requiring immediate acknowledgement.</p>
          </div>
          <a href="#/rescuer-dashboard?tab=incoming" class="btn btn-outline btn-sm">All Incoming Alerts</a>
        </div>
        <div id="rescuer-overview-incoming" class="rescuer-request-list"></div>
      </section>
    `;
    bindTopControls();
    bindBlePanelListeners();
  }

  function renderIncomingTab() {
    container.innerHTML = `
      <div class="page-heading">
        <div>
          <h1>Incoming SOS Alerts</h1>
          <p>Review real-time emergency requests, accept SOS alerts, assign volunteers, or update status.</p>
        </div>
        ${renderTopControls()}
      </div>

      <section class="card">
        <div class="vol-filter-bar">
          <input type="search" id="r-search" class="form-input" placeholder="Search by ID, victim name, type, or address..." value="${escapeHtml(searchText)}" />
          <select id="r-priority-filter" class="form-select" aria-label="Filter by priority">
            <option value="all" ${priorityFilter === 'all' ? 'selected' : ''}>All Priorities</option>
            <option value="critical" ${priorityFilter === 'critical' ? 'selected' : ''}>Critical</option>
            <option value="high" ${priorityFilter === 'high' ? 'selected' : ''}>High</option>
            <option value="medium" ${priorityFilter === 'medium' ? 'selected' : ''}>Medium</option>
            <option value="low" ${priorityFilter === 'low' ? 'selected' : ''}>Low</option>
          </select>
        </div>
        <div id="rescuer-incoming-list" class="rescuer-request-list"></div>
      </section>
    `;
    bindTopControls();
    container.querySelector('#r-search').addEventListener('input', (e) => {
      searchText = e.target.value.trim().toLowerCase();
      updateView();
    });
    container.querySelector('#r-priority-filter').addEventListener('change', (e) => {
      priorityFilter = e.target.value;
      updateView();
    });
  }

  function renderActiveTab() {
    container.innerHTML = `
      <div class="page-heading">
        <div>
          <h1>Active Rescue Operations</h1>
          <p>Progress accepted emergencies through the 7-stage rescue lifecycle. Every change is logged with timestamp and responsible user.</p>
        </div>
        ${renderTopControls()}
      </div>
      <section class="card">
        <div id="rescuer-active-list" class="rescuer-request-list"></div>
      </section>
    `;
    bindTopControls();
  }

  function renderMapTab() {
    container.innerHTML = `
      <div class="page-heading">
        <div>
          <h1>Emergency Map</h1>
          <p>Active victim locations, priority markers, and shared responder positions.</p>
        </div>
        ${renderTopControls()}
      </div>
      <section class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Interactive Operations Map</h3>
            <p class="card-subtitle">${shareLocationEnabled ? 'Sharing your live GPS location on the map.' : 'Enable Share My Location to display your rescuer marker.'}</p>
          </div>
          <span id="r-map-count" class="meta-line tabular"></span>
        </div>
        <div id="rescuer-full-map" class="map-container" style="min-height:460px;"></div>
        <div class="map-legend">
          <span class="map-legend-item"><span class="map-legend-dot" style="background:#c81e2b;"></span>Critical SOS</span>
          <span class="map-legend-item"><span class="map-legend-dot" style="background:#c97a06;"></span>High SOS</span>
          <span class="map-legend-item"><span class="map-legend-dot" style="background:#1d5fb8;"></span>Medium SOS</span>
          <span class="map-legend-item"><span class="map-legend-dot" style="background:#1f8a4c;"></span>Low SOS / Volunteer</span>
          <span class="map-legend-item"><span class="map-legend-dot" style="background:#0b1f3a;"></span>Your Rescuer Location</span>
        </div>
      </section>
      <section class="card">
        <h3 class="card-title" style="margin-bottom:12px;">Active Locations &amp; Navigation</h3>
        <div id="rescuer-map-links" class="rescuer-request-list"></div>
      </section>
    `;
    bindTopControls();
  }

  function renderVolunteersTab() {
    container.innerHTML = `
      <div class="page-heading">
        <div>
          <h1>Volunteer Coordination</h1>
          <p>View available volunteers, assign them to active emergencies, and send field instructions.</p>
        </div>
        ${renderTopControls()}
      </div>
      <section class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Registered Volunteers</h3>
            <p class="card-subtitle">Monitor availability, relay readiness, and assignment status.</p>
          </div>
          <button type="button" class="btn btn-outline btn-sm" id="btn-refresh-vols">Refresh Volunteers</button>
        </div>
        <div id="rescuer-vol-list"></div>
      </section>
    `;
    bindTopControls();
    container.querySelector('#btn-refresh-vols').addEventListener('click', loadVolunteers);
  }

  function renderHistoryTab() {
    container.innerHTML = `
      <div class="page-heading">
        <div>
          <h1>Rescue History</h1>
          <p>Resolved and rejected emergency requests with full coordination audit logs.</p>
        </div>
        ${renderTopControls()}
      </div>
      <section class="card">
        <div id="rescuer-history-list" class="rescuer-request-list"></div>
      </section>
    `;
    bindTopControls();
  }

  function getExtraMapMarkers() {
    const markers = [];
    for (const v of volunteers) {
      if (v.latitude && v.longitude) {
        markers.push({
          latitude: v.latitude,
          longitude: v.longitude,
          label: `Volunteer: ${v.displayName || 'Volunteer'}`,
          subtitle: `${statusLabel(v.availability)} · ${v.region || 'Local Sector'}`,
          color: '#1f8a4c',
          radius: 7,
        });
      }
    }
    return markers;
  }

  function updateView() {
    const { total, incoming, activeOps, assigned, resolved, availableVolunteers } = computeMetrics();

    if (activeTab === 'dashboard') {
      const set = (id, val) => {
        const el = container.querySelector(id);
        if (el) el.textContent = String(val);
      };
      set('#r-stat-total', total);
      set('#r-stat-new', incoming.length);
      set('#r-stat-active', activeOps.length);
      set('#r-stat-assigned', assigned.length);
      set('#r-stat-resolved', resolved.length);
      set('#r-stat-vols', availableVolunteers.length);

      const mapEl = container.querySelector('#rescuer-overview-map');
      if (mapEl) {
        destroyMap();
        activeMap = renderEmergencyMap(
          mapEl,
          allEmergencies.filter((e) => e.status !== 'resolved' && e.status !== 'rejected'),
          {
            userLocation: rescuerLocation,
            colorBy: 'priority',
            extraMarkers: getExtraMapMarkers(),
            onSelect: (id) => navigate(`/emergency-details?id=${encodeURIComponent(id)}`),
          }
        );
      }

      const incEl = container.querySelector('#rescuer-overview-incoming');
      if (incEl) {
        const subset = incoming.slice(0, 3);
        incEl.innerHTML = subset.length
          ? subset.map((em) => renderAlertCardHtml(em, { showStatusControl: true })).join('')
          : `<div class="empty-state"><h4>No unassigned SOS alerts</h4><p>All active alerts are currently assigned or resolved.</p></div>`;
        bindAlertCardActions(incEl);
      }
    } else if (activeTab === 'incoming') {
      const listEl = container.querySelector('#rescuer-incoming-list');
      if (!listEl) return;
      const items = allEmergencies.filter((em) => {
        if (em.status === 'resolved' || em.status === 'rejected') return false;
        if (priorityFilter !== 'all' && em.severity !== priorityFilter) return false;
        if (searchText) {
          const hay = `${em.emergencyId} ${em.victimName} ${em.emergencyType} ${em.address}`.toLowerCase();
          if (!hay.includes(searchText)) return false;
        }
        return true;
      });
      listEl.innerHTML = items.length
        ? items.map((em) => renderAlertCardHtml(em, { showStatusControl: true })).join('')
        : `<div class="empty-state"><h4>No incoming SOS alerts match</h4><p>Clear your filters or wait for new emergency alerts.</p></div>`;
      bindAlertCardActions(listEl);
    } else if (activeTab === 'active') {
      const listEl = container.querySelector('#rescuer-active-list');
      if (!listEl) return;
      listEl.innerHTML = activeOps.length
        ? activeOps.map((em) => renderAlertCardHtml(em, { showStatusControl: true })).join('')
        : `<div class="empty-state"><h4>No active rescue operations</h4><p>Accept an SOS alert from Incoming SOS Alerts to manage it here.</p></div>`;
      bindAlertCardActions(listEl);
    } else if (activeTab === 'map') {
      const activeList = allEmergencies.filter((e) => e.status !== 'resolved' && e.status !== 'rejected');
      const countEl = container.querySelector('#r-map-count');
      if (countEl) countEl.textContent = `${activeList.length} active markers`;

      const mapEl = container.querySelector('#rescuer-full-map');
      if (mapEl) {
        destroyMap();
        activeMap = renderEmergencyMap(mapEl, activeList, {
          userLocation: rescuerLocation,
          colorBy: 'priority',
          extraMarkers: getExtraMapMarkers(),
          onSelect: (id) => navigate(`/emergency-details?id=${encodeURIComponent(id)}`),
        });
      }

      const linksEl = container.querySelector('#rescuer-map-links');
      if (linksEl) {
        linksEl.innerHTML = activeList.length
          ? activeList
              .map((em) => {
                const nav = getNavigationUrl(em.latitude, em.longitude);
                return `
                  <div class="request-card" style="padding:12px 14px;">
                    <div class="request-card-top">
                      <div>
                        <strong>${escapeHtml(em.emergencyType)} SOS — ${escapeHtml(em.victimName || 'Victim')}</strong>
                        <div class="meta-line" style="margin-top:2px;">
                          <span class="status-label status-${escapeHtml(em.severity)}">${escapeHtml(em.severity)}</span>
                          <span class="meta-sep">·</span>
                          <span class="status-label status-${escapeHtml(em.status)}">${escapeHtml(statusLabel(em.status))}</span>
                          <span class="meta-sep">·</span>
                          <span class="mono">${escapeHtml(formatCoords(em.latitude, em.longitude, em.locationStatus))}</span>
                        </div>
                      </div>
                      <div class="action-row">
                        <button type="button" class="btn btn-outline btn-sm" data-details="${escapeHtml(em.emergencyId)}">Details</button>
                        ${
                          nav
                            ? `<a href="${escapeHtml(nav)}" target="_blank" rel="noopener noreferrer" class="btn btn-navy btn-sm">Navigate</a>`
                            : ''
                        }
                      </div>
                    </div>
                  </div>
                `;
              })
              .join('')
          : `<div class="empty-state"><h4>No active locations</h4></div>`;
        linksEl.querySelectorAll('[data-details]').forEach((btn) =>
          btn.addEventListener('click', () =>
            navigate(`/emergency-details?id=${encodeURIComponent(btn.dataset.details)}`)
          )
        );
      }
    } else if (activeTab === 'volunteers') {
      const volEl = container.querySelector('#rescuer-vol-list');
      if (!volEl) return;
      if (!volunteers.length) {
        volEl.innerHTML = `<div class="empty-state"><h4>No volunteers found</h4><p>Registered volunteer accounts will appear here automatically.</p></div>`;
        return;
      }
      volEl.innerHTML = `
        <div class="volunteer-coord-grid">
          ${volunteers
            .map(
              (v) => `
            <article class="request-card">
              <div class="request-card-top">
                <div>
                  <h3>${escapeHtml(v.displayName || 'Volunteer')}</h3>
                  <div class="meta-line" style="margin-top:4px;">
                    <span>${escapeHtml(v.region || 'Local Sector')}</span>
                    <span class="meta-sep">·</span>
                    <span>Relay: ${v.relayEnabled ? 'Enabled' : 'Paused'}</span>
                    <span class="meta-sep">·</span>
                    <span class="tabular">${escapeHtml(v.relayedCount || 0)} relayed</span>
                  </div>
                </div>
                <span class="status-label status-${escapeHtml(v.availability || 'offline')}">${escapeHtml(statusLabel(v.availability || 'offline'))}</span>
              </div>
              <div class="action-row">
                <button type="button" class="btn btn-navy btn-sm" data-send-vol="${escapeHtml(v.uid || v.id)}" ${activeOps.length || incoming.length ? '' : 'disabled'}>Assign to Emergency</button>
              </div>
            </article>
          `
            )
            .join('')}
        </div>
      `;
      volEl.querySelectorAll('[data-send-vol]').forEach((btn) =>
        btn.addEventListener('click', () => {
          const targetEm = activeOps[0] || incoming[0];
          if (targetEm) openAssignVolunteerModal(targetEm);
        })
      );
    } else if (activeTab === 'history') {
      const histEl = container.querySelector('#rescuer-history-list');
      if (!histEl) return;
      const done = allEmergencies.filter((e) => e.status === 'resolved' || e.status === 'rejected');
      histEl.innerHTML = done.length
        ? done.map((em) => renderAlertCardHtml(em, { showStatusControl: false })).join('')
        : `<div class="empty-state"><h4>No resolved emergencies yet</h4><p>Completed and rejected missions appear here with their full logs.</p></div>`;
      bindAlertCardActions(histEl);
    }
  }

  async function loadVolunteers() {
    if (!isOnline()) return;
    try {
      volunteers = await listAllVolunteers();
      updateView();
    } catch {
      // Non-fatal if offline or permission-restricted
    }
  }

  async function mergeOffline(remoteItems) {
    const map = new Map();
    for (const item of remoteItems) {
      map.set(item.emergencyId, { ...item, syncStatus: 'synced' });
    }
    const cached = await getOfflineEmergencies();
    for (const off of cached) {
      if (!map.has(off.emergencyId)) map.set(off.emergencyId, off);
    }
    allEmergencies = Array.from(map.values());
    updateView();
  }

  // Render active view skeleton
  if (activeTab === 'dashboard') renderDashboardTab();
  else if (activeTab === 'incoming') renderIncomingTab();
  else if (activeTab === 'active') renderActiveTab();
  else if (activeTab === 'map') renderMapTab();
  else if (activeTab === 'volunteers') renderVolunteersTab();
  else renderHistoryTab();

  unsubAck = registerBleAckHandler(() => {
    renderRelayQueueTable();
    showToast('A nearby device acknowledged the forwarded emergency packet.', 'success');
  });

  loadVolunteers();
  if (isOnline()) {
    unsub = subscribeEmergencies(
      profile,
      (items) => mergeOffline(items),
      (err) => {
        showToast(getUserFriendlyError(err, 'Unable to load emergency requests right now.'), 'error');
        mergeOffline([]);
      }
    );
  } else {
    mergeOffline([]);
  }

  return () => {
    destroyMap();
    if (unsub) unsub();
    if (unsubAck) unsubAck();
  };
}
