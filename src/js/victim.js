// ResQNet — Victim Dashboard Controller
import { escapeHtml, formatCoords, formatDateTime, statusLabel, getUserFriendlyError } from './utils.js';
import { getCurrentLocation } from './location.js';
import { submitSosRequest } from './sos.js';
import { validateCoordinates } from './validation.js';
import { subscribeEmergencies, updateEmergencyStatus } from './firebase-service.js';
import { getOfflineEmergencies } from './offline-storage.js';
import { isOnline } from './network-status.js';
import { showToast, confirmDialog } from './notifications.js';

const SURVIVAL_GUIDES = [
  {
    id: 'flood',
    title: 'Flood Safety',
    summary: 'Move to higher ground, avoid walking or driving through floodwater.',
    steps: [
      'Disconnect main power if water approaches electrical outlets.',
      'Keep emergency water, torch, and phone power bank sealed in a waterproof bag.',
      'Send an SOS with people count and roof/floor elevation details.',
    ],
  },
  {
    id: 'earthquake',
    title: 'Earthquake Safety',
    summary: 'Drop, Cover, and Hold On until shaking stops completely.',
    steps: [
      'Stay away from glass windows, masonry walls, and heavy shelving.',
      'After shaking stops, exit calmly and expect aftershocks.',
      'Use offline emergency messaging if phone networks are overloaded.',
    ],
  },
  {
    id: 'firstaid',
    title: 'First Aid Essentials',
    summary: 'Control bleeding, stabilize fractures, and monitor breathing.',
    steps: [
      'Apply steady direct pressure on heavy bleeding with clean cloth.',
      'Do not move someone with suspected spinal injury unless in immediate danger.',
      'Share blood group and known allergies in the SOS notes.',
    ],
  },
  {
    id: 'fire',
    title: 'Fire Safety',
    summary: 'Stay low under smoke and exit through the nearest clear route.',
    steps: [
      'Check closed doors with the back of your hand before opening.',
      'Use stairs instead of elevators during evacuation.',
      'Move upwind once outside and report exact street landmarks.',
    ],
  },
  {
    id: 'landslide',
    title: 'Landslide & Cyclone Safety',
    summary: 'Evacuate steep slopes during heavy rain or rumbling soil.',
    steps: [
      'Watch for tilting trees, cracked pavement, or sudden muddy streams.',
      'Shelter in an interior windowless room during high cyclone winds.',
      'Broadcast periodic status updates so rescuers know you are reachable.',
    ],
  },
];

const TIMELINE_STEPS = [
  { key: 'sos_sent', label: 'SOS Sent' },
  { key: 'request_received', label: 'Received' },
  { key: 'rescuer_assigned', label: 'Assigned' },
  { key: 'help_on_the_way', label: 'En Route' },
  { key: 'resolved', label: 'Resolved' },
];

export function renderVictimDashboard(container, { profile, navigate }) {
  let currentLoc = {
    latitude: null,
    longitude: null,
    locationStatus: 'pending',
    address: 'Tap Capture GPS to fetch coordinates',
    accuracy: null,
  };
  let unsubEmergencies = null;
  let activeGuideFilter = '';
  let latestEmergencies = [];

  container.innerHTML = `
    <div class="page-heading">
      <div>
        <h1>Victim Emergency Dashboard</h1>
        <p>Send an emergency SOS right away or save it offline to send automatically when you reconnect.</p>
      </div>
      <div class="action-row">
        <a href="#/messages" class="btn btn-outline btn-sm">Open Messages</a>
        <button type="button" class="btn btn-navy btn-sm" id="btn-capture-gps">Capture GPS</button>
      </div>
    </div>

    <section class="victim-hero">
      <div>
        <h2>Need Urgent Assistance?</h2>
        <p>Press SOS to share your location and alert nearby rescuers. If you're offline, your request is saved and sent automatically when you reconnect.</p>
        <div class="location-box" style="margin-top:18px;background:rgba(255,255,255,0.08);border-color:rgba(255,255,255,0.16);color:#fff;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <span style="font-size:0.78rem;color:rgba(255,255,255,0.72);">Current GPS Coordinates</span>
            <span class="status-label" id="victim-loc-status" style="color:#fff;">Location pending</span>
          </div>
          <div class="location-coords" id="victim-coords-text" style="color:#fff;">Not captured yet</div>
          <div id="victim-address-text" style="font-size:0.82rem;color:rgba(255,255,255,0.78);">Grant location permission, enter valid coordinates, or confirm sending without GPS.</div>
        </div>
      </div>
      <div class="sos-stage">
        <button type="button" class="sos-trigger-btn" id="btn-quick-sos" aria-label="Scroll to SOS form and send alert">
          <strong>SOS</strong>
          <span>Request Help</span>
        </button>
      </div>
    </section>

    <div class="grid-main-aside">
      <section class="card" id="sos-form-card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Send SOS Alert</h3>
            <p class="card-subtitle">Your request is protected and sent automatically as soon as you're connected.</p>
          </div>
          <span class="status-label ${isOnline() ? 'status-online' : 'status-offline'}" id="sos-mode-label">
            ${isOnline() ? 'Connected' : 'Offline Mode'}
          </span>
        </div>

        <form id="sos-form" class="auth-form">
          <div class="auth-row-2">
            <div class="form-field">
              <label class="form-label" for="sos-type">Emergency Type</label>
              <select id="sos-type" class="form-select" required>
                <option value="Medical">Medical Emergency</option>
                <option value="Flood">Flood</option>
                <option value="Earthquake">Earthquake</option>
                <option value="Landslide">Landslide</option>
                <option value="Fire">Fire</option>
                <option value="Trapped">Trapped / Collapsed Structure</option>
                <option value="Other">Other</option>
              </select>
            </div>
            <div class="form-field">
              <label class="form-label" for="sos-severity">Severity Level</label>
              <select id="sos-severity" class="form-select" required>
                <option value="critical">Critical — Life Threatening</option>
                <option value="high">High — Urgent Help Needed</option>
                <option value="medium">Medium — Stable but Stranded</option>
                <option value="low">Low — Supplies / Info Needed</option>
              </select>
            </div>
          </div>

          <div class="auth-row-2">
            <div class="form-field">
              <label class="form-label" for="sos-people">People in Need</label>
              <div class="stepper">
                <button type="button" id="sos-dec" aria-label="Decrease people count">&minus;</button>
                <input id="sos-people" type="number" min="1" max="500" value="1" />
                <button type="button" id="sos-inc" aria-label="Increase people count">+</button>
              </div>
            </div>
            <div class="form-field">
              <label class="form-label" for="sos-landmark">Landmark / Address</label>
              <input id="sos-landmark" class="form-input" type="text" maxlength="240" placeholder="Near old bridge, 2nd floor..." />
            </div>
          </div>

          <div class="form-field">
            <label class="form-label" for="sos-desc">Additional Details (injuries, hazards, water level)</label>
            <textarea id="sos-desc" class="form-textarea" maxlength="1000" placeholder="Describe the situation so rescuers bring the right gear..."></textarea>
          </div>

          <div class="auth-row-2">
            <div class="form-field">
              <label class="form-label" for="sos-lat">Latitude</label>
              <input id="sos-lat" class="form-input mono" type="number" step="0.000001" min="-90" max="90" placeholder="Capture GPS or enter latitude" />
            </div>
            <div class="form-field">
              <label class="form-label" for="sos-lng">Longitude</label>
              <input id="sos-lng" class="form-input mono" type="number" step="0.000001" min="-180" max="180" placeholder="Capture GPS or enter longitude" />
            </div>
          </div>

          <label style="display:flex;align-items:flex-start;gap:8px;font-size:0.86rem;color:#334155;cursor:pointer;margin-top:2px;">
            <input type="checkbox" id="sos-allow-no-gps" style="margin-top:3px;" />
            <span>Send SOS without GPS coordinates (location unavailable). Placeholder 0, 0 values are never sent.</span>
          </label>

          <div class="action-row" style="margin-top:6px;">
            <button type="submit" class="btn btn-primary" id="btn-submit-sos">Send SOS Alert</button>
            <button type="button" class="btn btn-outline" id="btn-sos-gps">Retry GPS Capture</button>
          </div>
        </form>
      </section>

      <aside class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Offline Survival Guides</h3>
            <p class="card-subtitle">Available even without internet access.</p>
          </div>
        </div>
        <div class="form-field" style="margin-bottom:10px;">
          <input type="search" id="guide-search" class="form-input" placeholder="Search guide (flood, first aid...)" />
        </div>
        <div class="guide-list" id="guide-list"></div>
      </aside>
    </div>

    <section class="card">
      <div class="card-header">
        <div>
          <h3 class="card-title">My Emergency Requests</h3>
          <p class="card-subtitle">Track delivery status, rescuer assignment, and response progress.</p>
        </div>
      </div>
      <div id="victim-emergencies-list">
        <div class="loading-state"><span class="spinner"></span><span>Loading your emergency history...</span></div>
      </div>
    </section>
  `;

  function renderGuides() {
    const q = activeGuideFilter.toLowerCase();
    const list = SURVIVAL_GUIDES.filter(
      (g) => !q || g.title.toLowerCase().includes(q) || g.summary.toLowerCase().includes(q)
    );
    const el = container.querySelector('#guide-list');
    el.innerHTML = list.length
      ? list
          .map(
            (g) => `
        <article class="guide-item">
          <div class="guide-icon" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>
            </svg>
          </div>
          <div>
            <h4>${escapeHtml(g.title)}</h4>
            <p>${escapeHtml(g.summary)}</p>
            <ul class="guide-details">
              ${g.steps.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}
            </ul>
          </div>
        </article>`
          )
          .join('')
      : `<p class="card-subtitle">No guides matched your search.</p>`;
  }

  function renderTimeline(status) {
    const idx = TIMELINE_STEPS.findIndex((s) => s.key === status);
    return `<div class="status-timeline">
      ${TIMELINE_STEPS.map((s, i) => {
        const cls =
          status === 'resolved'
            ? 'is-done'
            : i < idx
            ? 'is-done'
            : i === idx
            ? 'is-current'
            : '';
        return `<div class="timeline-step ${cls}">${escapeHtml(s.label)}</div>`;
      }).join('')}
    </div>`;
  }

  function renderEmergencyList(items) {
    const el = container.querySelector('#victim-emergencies-list');
    if (!items.length) {
      el.innerHTML = `
        <div class="empty-state">
          <h4>No active SOS requests</h4>
          <p>Use the form above whenever you need emergency assistance online or offline.</p>
        </div>`;
      return;
    }

    el.innerHTML = items
      .map(
        (em) => `
      <div class="request-card" style="margin-bottom:12px;">
        <div class="request-card-top">
          <div>
            <h3>${escapeHtml(em.emergencyType)} SOS</h3>
            <div class="meta-line" style="margin-top:4px;">
              <span class="mono">${escapeHtml(em.emergencyId)}</span>
              <span class="meta-sep">·</span>
              <span>${escapeHtml(em.severity)}</span>
              <span class="meta-sep">·</span>
              <span class="tabular">${escapeHtml(em.peopleCount)} people</span>
              <span class="meta-sep">·</span>
              <span>${escapeHtml(formatDateTime(em.createdAt || em.clientCreatedAt))}</span>
            </div>
          </div>
          <span class="status-label status-${escapeHtml(em.status)}">${escapeHtml(statusLabel(em.status))}</span>
        </div>
        <p class="request-desc">${escapeHtml(em.description || 'No additional description provided.')}</p>
        <div class="meta-line">
          <span class="mono">${escapeHtml(formatCoords(em.latitude, em.longitude, em.locationStatus))}</span>
          <span class="meta-sep">·</span>
          <span>${escapeHtml(em.address || (em.locationStatus === 'unavailable' ? 'Location unavailable' : 'Landmark pending'))}</span>
          <span class="meta-sep">·</span>
          <span>${escapeHtml(em.syncStatus === 'pending' ? 'Saved offline — waiting to send' : 'Sent')}</span>
        </div>
        ${em.assignedRescuerName ? `<div class="meta-line"><strong>Assigned Rescuer:</strong> ${escapeHtml(em.assignedRescuerName)}</div>` : ''}
        ${renderTimeline(em.status)}
        <div class="action-row" style="margin-top:8px;">
          <button type="button" class="btn btn-outline btn-sm" data-open-details="${escapeHtml(em.emergencyId)}">View Details</button>
          <button type="button" class="btn btn-navy btn-sm" data-open-chat="${escapeHtml(em.emergencyId)}">Open Chat</button>
          ${
            em.status !== 'resolved' && isOnline() && em.syncStatus !== 'pending'
              ? `<button type="button" class="btn btn-success btn-sm" data-mark-safe="${escapeHtml(em.emergencyId)}">Mark Resolved</button>`
              : ''
          }
        </div>
      </div>`
      )
      .join('');

    el.querySelectorAll('[data-open-details]').forEach((btn) =>
      btn.addEventListener('click', () => navigate(`/emergency-details?id=${encodeURIComponent(btn.dataset.openDetails)}`))
    );
    el.querySelectorAll('[data-open-chat]').forEach((btn) =>
      btn.addEventListener('click', () => navigate(`/messages?id=${encodeURIComponent(btn.dataset.openChat)}`))
    );
    el.querySelectorAll('[data-mark-safe]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: 'Mark Emergency Resolved',
          message: 'Confirm that you are safe and this emergency can be closed.',
          confirmText: 'Mark Resolved',
        });
        if (!ok) return;
        try {
          await updateEmergencyStatus(btn.dataset.markSafe, { status: 'resolved' });
          showToast('Emergency marked as resolved.', 'success');
        } catch (err) {
          showToast(getUserFriendlyError(err, "We couldn't update your request status. Please try again."), 'error');
        }
      })
    );
  }

  async function mergeOfflineAndRemote(remoteItems) {
    const offlineItems = await getOfflineEmergencies();
    const map = new Map();
    for (const item of remoteItems) map.set(item.emergencyId, { ...item, syncStatus: 'synced' });
    for (const off of offlineItems) {
      if (off.victimUid === profile.uid && !map.has(off.emergencyId)) {
        map.set(off.emergencyId, off);
      }
    }
    latestEmergencies = Array.from(map.values()).sort(
      (a, b) => (b.clientCreatedAt || b.createdAt?.seconds * 1000 || 0) - (a.clientCreatedAt || a.createdAt?.seconds * 1000 || 0)
    );
    renderEmergencyList(latestEmergencies);
  }

  function updateLocationBadge(status) {
    const badge = container.querySelector('#victim-loc-status');
    if (!badge) return;
    if (status === 'available') {
      badge.textContent = 'Location available';
      badge.className = 'status-label status-online';
      badge.style.color = '#86efac';
    } else if (status === 'unavailable') {
      badge.textContent = 'Location unavailable';
      badge.className = 'status-label status-offline';
      badge.style.color = '#fca5a5';
    } else {
      badge.textContent = 'Location pending';
      badge.className = 'status-label';
      badge.style.color = '#fde68a';
    }
  }

  async function captureGps() {
    const btn = container.querySelector('#btn-capture-gps');
    const retryBtn = container.querySelector('#btn-sos-gps');
    btn.disabled = true;
    retryBtn.disabled = true;
    btn.textContent = 'Locating...';
    retryBtn.textContent = 'Locating...';
    updateLocationBadge('pending');
    const loc = await getCurrentLocation();
    btn.disabled = false;
    retryBtn.disabled = false;
    btn.textContent = 'Capture GPS';
    retryBtn.textContent = 'Retry GPS Capture';
    currentLoc = loc;
    if (loc.ok) {
      updateLocationBadge('available');
      container.querySelector('#victim-coords-text').textContent = `${formatCoords(loc.latitude, loc.longitude, 'available')} (±${loc.accuracy || 0}m)`;
      container.querySelector('#victim-address-text').textContent = loc.address;
      container.querySelector('#sos-lat').value = loc.latitude;
      container.querySelector('#sos-lng').value = loc.longitude;
      container.querySelector('#sos-allow-no-gps').checked = false;
      if (loc.address && !container.querySelector('#sos-landmark').value) {
        container.querySelector('#sos-landmark').value = loc.address.slice(0, 240);
      }
      showToast('GPS coordinates captured.', 'success');
    } else {
      updateLocationBadge('unavailable');
      container.querySelector('#victim-coords-text').textContent = 'Location unavailable';
      container.querySelector('#victim-address-text').textContent = loc.address;
      container.querySelector('#sos-lat').value = '';
      container.querySelector('#sos-lng').value = '';
      showToast(
        loc.error || 'Could not access GPS. Retry GPS, enter valid coordinates, or check "Send SOS without GPS".',
        'warning'
      );
    }
  }

  container.querySelector('#btn-capture-gps').addEventListener('click', captureGps);
  container.querySelector('#btn-sos-gps').addEventListener('click', captureGps);
  container.querySelector('#btn-quick-sos').addEventListener('click', () => {
    container.querySelector('#sos-form-card').scrollIntoView({ behavior: 'smooth', block: 'center' });
    container.querySelector('#sos-type').focus();
  });
  container.querySelector('#sos-dec').addEventListener('click', () => {
    const inp = container.querySelector('#sos-people');
    inp.value = Math.max(1, Number(inp.value || 1) - 1);
  });
  container.querySelector('#sos-inc').addEventListener('click', () => {
    const inp = container.querySelector('#sos-people');
    inp.value = Math.min(500, Number(inp.value || 1) + 1);
  });
  container.querySelector('#guide-search').addEventListener('input', (e) => {
    activeGuideFilter = e.target.value;
    renderGuides();
  });

  container.querySelector('#sos-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const rawLat = container.querySelector('#sos-lat').value.trim();
    const rawLng = container.querySelector('#sos-lng').value.trim();
    const allowNoGps = container.querySelector('#sos-allow-no-gps').checked;
    const coordCheck = validateCoordinates(rawLat, rawLng);

    if (!coordCheck.valid && !allowNoGps) {
      updateLocationBadge('unavailable');
      showToast(coordCheck.error, 'warning', 6000);
      return;
    }

    const ok = await confirmDialog({
      title: 'Broadcast Emergency SOS',
      message: !coordCheck.valid
        ? 'Your GPS location is unavailable. Send this SOS marked as "Location unavailable"?'
        : isOnline()
          ? 'This will alert authorized rescuers with your location and details.'
          : 'You are currently offline. Your SOS will be saved and sent automatically when you reconnect.',
      confirmText: 'Send SOS',
      danger: true,
    });
    if (!ok) return;

    const btn = container.querySelector('#btn-submit-sos');
    btn.disabled = true;
    btn.textContent = 'Sending SOS...';

    try {
      const result = await submitSosRequest(profile, {
        emergencyType: container.querySelector('#sos-type').value,
        severity: container.querySelector('#sos-severity').value,
        peopleCount: Number(container.querySelector('#sos-people').value),
        description: container.querySelector('#sos-desc').value,
        latitude: coordCheck.valid ? coordCheck.latitude : null,
        longitude: coordCheck.valid ? coordCheck.longitude : null,
        locationStatus: coordCheck.valid ? 'available' : 'unavailable',
        allowUnavailableLocation: allowNoGps && !coordCheck.valid,
        address: container.querySelector('#sos-landmark').value || (coordCheck.valid ? currentLoc.address : 'Location unavailable'),
      });

      container.querySelector('#sos-desc').value = '';
      if (result.synced) {
        showToast('Your SOS alert has been sent to rescuers.', 'success');
      } else {
        showToast('Your emergency alert is saved and waiting to be sent when you reconnect.', 'warning', 6000);
      }
      await mergeOfflineAndRemote(latestEmergencies.filter((x) => x.syncStatus === 'synced'));
    } catch (err) {
      showToast(getUserFriendlyError(err, "We couldn't send your SOS alert. Please try again."), 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Send SOS Alert';
    }
  });

  renderGuides();

  if (isOnline()) {
    unsubEmergencies = subscribeEmergencies(
      profile,
      (items) => mergeOfflineAndRemote(items),
      () => mergeOfflineAndRemote([])
    );
  } else {
    mergeOfflineAndRemote([]);
  }

  return () => {
    if (unsubEmergencies) unsubEmergencies();
  };
}
