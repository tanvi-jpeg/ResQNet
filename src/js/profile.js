// ResQNet — Profile & Device Registration Controller
import { escapeHtml, roleLabel, statusLabel, generateId, getUserFriendlyError } from './utils.js';
import { updateOwnUserProfile, registerCompanionDevice } from './firebase-service.js';
import { getPreference, setPreference } from './offline-storage.js';
import { refreshProfile } from './auth.js';
import { getBleCapabilities } from './ble-service.js';
import { showToast } from './notifications.js';

export function renderProfileView(container, { profile }) {
  const initials = (profile.fullName || 'R')
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');
  const bleCaps = getBleCapabilities();

  container.innerHTML = `
    <div class="page-heading">
      <div>
        <h1>My Profile</h1>
        <p>Manage your emergency contact information, blood group, availability, and trusted device settings.</p>
      </div>
    </div>

    <div class="grid-main-aside">
      <section class="card">
        <div class="profile-header">
          <div class="profile-avatar" aria-hidden="true">${escapeHtml(initials)}</div>
          <div>
            <h2>${escapeHtml(profile.fullName)}</h2>
            <div class="meta-line" style="margin-top:4px;">
              <span>${escapeHtml(roleLabel(profile.role))}</span>
              <span class="meta-sep">·</span>
              <span class="status-label status-${escapeHtml(profile.approvalStatus)}">${escapeHtml(statusLabel(profile.approvalStatus))}</span>
              <span class="meta-sep">·</span>
              <span>${escapeHtml(profile.email)}</span>
            </div>
          </div>
        </div>

        <form id="profile-form" class="auth-form">
          <div class="auth-row-2">
            <div class="form-field">
              <label class="form-label" for="prof-name">Full Name</label>
              <input id="prof-name" class="form-input" type="text" maxlength="120" value="${escapeHtml(profile.fullName)}" required />
            </div>
            <div class="form-field">
              <label class="form-label" for="prof-phone">Phone Number</label>
              <input id="prof-phone" class="form-input" type="tel" maxlength="32" value="${escapeHtml(profile.phone || '')}" placeholder="+1 555 0100" />
            </div>
          </div>
          <div class="auth-row-2">
            <div class="form-field">
              <label class="form-label" for="prof-blood">Blood Group</label>
              <select id="prof-blood" class="form-select">
                ${['', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-']
                  .map((bg) => `<option value="${bg}" ${profile.bloodGroup === bg ? 'selected' : ''}>${bg || 'Not specified'}</option>`)
                  .join('')}
              </select>
            </div>
            <div class="form-field">
              <label class="form-label" for="prof-availability">Availability</label>
              <select id="prof-availability" class="form-select">
                <option value="available" ${profile.availability === 'available' ? 'selected' : ''}>Available</option>
                <option value="busy" ${profile.availability === 'busy' ? 'selected' : ''}>Busy</option>
                <option value="offline" ${profile.availability === 'offline' ? 'selected' : ''}>Offline</option>
              </select>
            </div>
          </div>
          <div class="auth-row-2">
            <div class="form-field">
              <label class="form-label" for="prof-emergency-contact">Emergency Contact</label>
              <input id="prof-emergency-contact" class="form-input" type="text" maxlength="64" value="${escapeHtml(profile.emergencyContact || '')}" placeholder="Name or phone number" />
            </div>
            <div class="form-field">
              <label class="form-label" for="prof-location">Primary Sector / Area</label>
              <input id="prof-location" class="form-input" type="text" maxlength="200" value="${escapeHtml(profile.locationText || '')}" placeholder="City or district" />
            </div>
          </div>
          <div class="action-row" style="margin-top:8px;">
            <button type="submit" class="btn btn-primary" id="btn-save-profile">Save Changes</button>
          </div>
        </form>
      </section>

      <aside class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Account &amp; Device</h3>
            <p class="card-subtitle">Your personal details are visible only to you and authorized administrators.</p>
          </div>
        </div>
        <dl class="profile-detail-list">
          <div class="profile-detail-row"><dt>Account Role</dt><dd>${escapeHtml(roleLabel(profile.role))}</dd></div>
          <div class="profile-detail-row"><dt>Requested Role</dt><dd>${escapeHtml(roleLabel(profile.requestedRole))}</dd></div>
          <div class="profile-detail-row"><dt>Approval Status</dt><dd>${escapeHtml(statusLabel(profile.approvalStatus))}</dd></div>
          <div class="profile-detail-row"><dt>Nearby Device Support</dt><dd style="font-size:0.8rem;">${escapeHtml(bleCaps.hasNativeBridge ? 'Available' : bleCaps.hasWebBluetooth ? 'Basic Support' : 'Offline Saving Only')}</dd></div>
        </dl>
        <button type="button" class="btn btn-outline btn-block btn-sm" id="btn-register-device" style="margin-top:16px;">
          Register This Device
        </button>
      </aside>
    </div>
  `;

  container.querySelector('#profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = container.querySelector('#btn-save-profile');
    btn.disabled = true;
    btn.textContent = 'Saving...';
    try {
      await updateOwnUserProfile(profile.uid, {
        fullName: container.querySelector('#prof-name').value.trim(),
        phone: container.querySelector('#prof-phone').value.trim(),
        bloodGroup: container.querySelector('#prof-blood').value,
        availability: container.querySelector('#prof-availability').value,
        emergencyContact: container.querySelector('#prof-emergency-contact').value.trim(),
        locationText: container.querySelector('#prof-location').value.trim(),
      });
      await refreshProfile();
      showToast('Profile saved.', 'success');
    } catch (err) {
      showToast(getUserFriendlyError(err, "We couldn't save your profile. Please try again."), 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save Changes';
    }
  });

  container.querySelector('#btn-register-device').addEventListener('click', async () => {
    try {
      let deviceId = await getPreference('device_id');
      if (!deviceId) {
        deviceId = generateId('dev');
        await setPreference('device_id', deviceId);
      }
      await registerCompanionDevice({
        deviceId,
        ownerUid: profile.uid,
        deviceName: bleCaps.hasNativeBridge ? 'ResQNet Mobile Device' : `ResQNet Device ${deviceId.slice(-4)}`,
        platform: bleCaps.hasNativeBridge ? 'android_ble' : 'web_client',
        role: profile.role,
        bleCapable: bleCaps.hasNativeBridge || bleCaps.hasWebBluetooth,
        relayEligible: profile.role === 'volunteer' || profile.role === 'rescuer',
      });
      showToast('This device has been registered to your account.', 'success');
    } catch (err) {
      showToast(getUserFriendlyError(err, "We couldn't register this device. Please try again."), 'error');
    }
  });

  return () => {};
}
