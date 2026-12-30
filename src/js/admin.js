// ResQNet — Admin Dashboard Controller
import { escapeHtml, formatCoords, formatDateTime, roleLabel, statusLabel, getUserFriendlyError } from './utils.js';
import {
  listAllUsersAdmin,
  listEmergenciesForUser,
  adminUpdateUserRoleAndApproval,
  updateEmergencyStatus,
} from './firebase-service.js';
import { showToast, confirmDialog } from './notifications.js';

export function renderAdminDashboard(container, { profile, navigate }) {
  let activeTab = 'users';
  let approvalFilter = 'pending';
  let users = [];
  let emergencies = [];
  let search = '';

  container.innerHTML = `
    <div class="page-heading">
      <div>
        <h1>Administration Command Console</h1>
        <p>Oversee user accounts, review and approve Rescue Team applications, manage roles, and monitor all active emergency records.</p>
      </div>
      <button type="button" class="btn btn-navy btn-sm" id="btn-admin-refresh">Refresh Data</button>
    </div>

    <div class="stats-grid">
      <div class="stat-card">
        <div class="stat-label">Registered Users</div>
        <div class="stat-value" id="adm-users">0</div>
        <div class="stat-note">Total accounts</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Pending Rescuer Approvals</div>
        <div class="stat-value stat-value--amber" id="adm-pending">0</div>
        <div class="stat-note">Awaiting review</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Active SOS Alerts</div>
        <div class="stat-value stat-value--crimson" id="adm-active">0</div>
        <div class="stat-note">Unresolved emergencies</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Resolved Emergencies</div>
        <div class="stat-value stat-value--green" id="adm-resolved">0</div>
        <div class="stat-note">Closed incidents</div>
      </div>
    </div>

    <section class="card">
      <div class="admin-tabs" role="tablist">
        <button type="button" class="admin-tab is-active" data-tab="users">All Users &amp; Roles</button>
        <button type="button" class="admin-tab" data-tab="approvals">Rescuer Approvals</button>
        <button type="button" class="admin-tab" data-tab="emergencies">Emergency Monitoring</button>
      </div>
      <div class="admin-toolbar" style="margin-top:14px;">
        <input type="search" id="admin-search" class="form-input admin-search" placeholder="Search name, email, or emergency ID..." />
      </div>
      <div id="admin-tab-body">
        <div class="loading-state"><span class="spinner"></span><span>Loading administrative data...</span></div>
      </div>
    </section>
  `;

  function updateStats() {
    const pending = users.filter((u) => u.requestedRole === 'rescuer' && u.approvalStatus === 'pending');
    const active = emergencies.filter((e) => e.status !== 'resolved' && e.status !== 'rejected');
    const resolved = emergencies.filter((e) => e.status === 'resolved');

    container.querySelector('#adm-users').textContent = users.length;
    container.querySelector('#adm-pending').textContent = pending.length;
    container.querySelector('#adm-active').textContent = active.length;
    container.querySelector('#adm-resolved').textContent = resolved.length;
  }

  function renderBody() {
    const body = container.querySelector('#admin-tab-body');
    const q = search.toLowerCase();

    if (activeTab === 'approvals') {
      const applicants = users.filter((u) => {
        const isRescuerRelated = u.requestedRole === 'rescuer' || u.role === 'rescuer';
        if (!isRescuerRelated) return false;
        const status = u.approvalStatus || 'pending';
        if (approvalFilter !== 'all' && status !== approvalFilter) return false;
        return !q || `${u.fullName} ${u.email}`.toLowerCase().includes(q);
      });
      const filterBar = `
        <div class="action-row" style="margin-bottom:12px;">
          <button type="button" class="btn btn-sm ${approvalFilter === 'pending' ? 'btn-navy' : 'btn-outline'}" data-approval-filter="pending">Pending</button>
          <button type="button" class="btn btn-sm ${approvalFilter === 'approved' ? 'btn-navy' : 'btn-outline'}" data-approval-filter="approved">Approved</button>
          <button type="button" class="btn btn-sm ${approvalFilter === 'rejected' ? 'btn-navy' : 'btn-outline'}" data-approval-filter="rejected">Rejected</button>
          <button type="button" class="btn btn-sm ${approvalFilter === 'all' ? 'btn-navy' : 'btn-outline'}" data-approval-filter="all">All</button>
        </div>
      `;
      if (!applicants.length) {
        body.innerHTML = `${filterBar}<div class="empty-state"><h4>No ${escapeHtml(approvalFilter === 'all' ? '' : approvalFilter + ' ')}rescuer applications</h4><p>Rescue Team accounts require administrator approval before accessing emergency records.</p></div>`;
      } else {
        body.innerHTML = `
          ${filterBar}
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Applicant</th>
                  <th>Email</th>
                  <th>Phone</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                ${applicants
                  .map(
                    (u) => `
                  <tr>
                    <td><strong>${escapeHtml(u.fullName)}</strong></td>
                    <td>${escapeHtml(u.email)}</td>
                    <td class="mono">${escapeHtml(u.phone || '—')}</td>
                    <td><span class="status-label status-${escapeHtml(u.approvalStatus || 'pending')}">${escapeHtml(statusLabel(u.approvalStatus || 'pending'))}</span></td>
                    <td class="action-row">
                      ${
                        u.approvalStatus !== 'approved'
                          ? `<button type="button" class="btn btn-success btn-sm" data-approve="${escapeHtml(u.uid)}">Approve</button>`
                          : ''
                      }
                      ${
                        u.approvalStatus !== 'rejected' && u.uid !== profile.uid
                          ? `<button type="button" class="btn btn-danger-outline btn-sm" data-deny="${escapeHtml(u.uid)}">Reject</button>`
                          : ''
                      }
                    </td>
                  </tr>`
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        `;
      }
      body.querySelectorAll('[data-approval-filter]').forEach((btn) =>
        btn.addEventListener('click', () => {
          approvalFilter = btn.dataset.approvalFilter;
          renderBody();
        })
      );
    } else if (activeTab === 'users') {
      const filtered = users.filter(
        (u) => !q || `${u.fullName} ${u.email} ${u.role}`.toLowerCase().includes(q)
      );
      body.innerHTML = `
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Email</th>
                <th>Role</th>
                <th>Approval</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${filtered
                .map(
                  (u) => `
                <tr>
                  <td><strong>${escapeHtml(u.fullName)}</strong></td>
                  <td>${escapeHtml(u.email)}</td>
                  <td>
                    <select class="form-select" style="min-height:34px;padding:4px 8px;width:auto;" data-role-select="${escapeHtml(u.uid)}" ${u.uid === profile.uid ? 'disabled' : ''}>
                      <option value="victim" ${u.role === 'victim' ? 'selected' : ''}>Victim</option>
                      <option value="volunteer" ${u.role === 'volunteer' ? 'selected' : ''}>Volunteer</option>
                      <option value="rescuer" ${u.role === 'rescuer' ? 'selected' : ''}>Rescue Team</option>
                      <option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Administrator</option>
                    </select>
                  </td>
                  <td><span class="status-label status-${escapeHtml(u.approvalStatus)}">${escapeHtml(statusLabel(u.approvalStatus))}</span></td>
                  <td>${u.active === false ? '<span class="status-label status-rejected">Inactive</span>' : '<span class="status-label status-approved">Active</span>'}</td>
                  <td>
                    ${
                      u.uid === profile.uid
                        ? `<span class="meta-line">Current Admin</span>`
                        : `<button type="button" class="btn btn-outline btn-sm" data-toggle-active="${escapeHtml(u.uid)}" data-next-active="${u.active === false ? 'true' : 'false'}">
                            ${u.active === false ? 'Activate' : 'Deactivate'}
                          </button>`
                    }
                  </td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      `;
    } else {
      const filtered = emergencies.filter(
        (e) => !q || `${e.emergencyId} ${e.emergencyType} ${e.victimName} ${e.status}`.toLowerCase().includes(q)
      );
      if (!filtered.length) {
        body.innerHTML = `<div class="empty-state"><h4>No emergency records found</h4><p>Incoming SOS requests will appear here automatically.</p></div>`;
        return;
      }
      body.innerHTML = `
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>ID</th>
                <th>Type / Victim</th>
                <th>Coordinates</th>
                <th>Status</th>
                <th>Updated</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${filtered
                .map(
                  (e) => `
                <tr>
                  <td class="mono">${escapeHtml(e.emergencyId)}</td>
                  <td><strong>${escapeHtml(e.emergencyType)}</strong><br/><span style="font-size:0.8rem;color:var(--text-secondary);">${escapeHtml(e.victimName)} · ${escapeHtml(e.severity)}</span></td>
                  <td class="mono">${escapeHtml(formatCoords(e.latitude, e.longitude, e.locationStatus))}</td>
                  <td><span class="status-label status-${escapeHtml(e.status)}">${escapeHtml(statusLabel(e.status))}</span></td>
                  <td>${escapeHtml(formatDateTime(e.updatedAt || e.createdAt))}</td>
                  <td class="action-row">
                    <button type="button" class="btn btn-outline btn-sm" data-view-em="${escapeHtml(e.emergencyId)}">Inspect</button>
                    ${
                      e.status !== 'resolved'
                        ? `<button type="button" class="btn btn-success btn-sm" data-resolve-em="${escapeHtml(e.emergencyId)}">Resolve</button>`
                        : ''
                    }
                  </td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      `;
    }

    body.querySelectorAll('[data-approve]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const u = users.find((x) => x.uid === btn.dataset.approve);
        try {
          await adminUpdateUserRoleAndApproval(btn.dataset.approve, {
            role: 'rescuer',
            approvalStatus: 'approved',
            displayName: u?.fullName,
            syncRescuerDoc: true,
          });
          showToast(`${u?.fullName || 'Applicant'} approved as Rescue Team.`, 'success');
          await loadData();
        } catch (err) {
          showToast(getUserFriendlyError(err, "We couldn't approve this request. Please try again."), 'error');
        }
      })
    );

    body.querySelectorAll('[data-deny]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const u = users.find((x) => x.uid === btn.dataset.deny);
        const ok = await confirmDialog({
          title: 'Reject Rescuer Application',
          message: 'The user will remain a standard Victim account and cannot access Rescue Team records.',
          confirmText: 'Reject',
          danger: true,
        });
        if (!ok) return;
        try {
          await adminUpdateUserRoleAndApproval(btn.dataset.deny, {
            role: 'victim',
            approvalStatus: 'rejected',
            displayName: u?.fullName,
            syncRescuerDoc: true,
          });
          showToast('Application rejected.', 'info');
          await loadData();
        } catch (err) {
          showToast(getUserFriendlyError(err, "We couldn't complete this action. Please try again."), 'error');
        }
      })
    );

    body.querySelectorAll('[data-role-select]').forEach((sel) =>
      sel.addEventListener('change', async () => {
        const uid = sel.dataset.roleSelect;
        const u = users.find((x) => x.uid === uid);
        const newRole = sel.value;
        try {
          await adminUpdateUserRoleAndApproval(uid, {
            role: newRole,
            approvalStatus: 'approved',
            displayName: u?.fullName,
          });
          showToast(`Role updated to ${roleLabel(newRole)}.`, 'success');
          await loadData();
        } catch (err) {
          showToast(getUserFriendlyError(err, "We couldn't update the user role. Please try again."), 'error');
          await loadData();
        }
      })
    );

    body.querySelectorAll('[data-toggle-active]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const nextActive = btn.dataset.nextActive === 'true';
        try {
          await adminUpdateUserRoleAndApproval(btn.dataset.toggleActive, { active: nextActive });
          showToast(`User ${nextActive ? 'activated' : 'deactivated'}.`, 'success');
          await loadData();
        } catch (err) {
          showToast(getUserFriendlyError(err, "We couldn't update account status. Please try again."), 'error');
        }
      })
    );

    body.querySelectorAll('[data-view-em]').forEach((btn) =>
      btn.addEventListener('click', () => navigate(`/emergency-details?id=${encodeURIComponent(btn.dataset.viewEm)}`))
    );

    body.querySelectorAll('[data-resolve-em]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        try {
          await updateEmergencyStatus(btn.dataset.resolveEm, { status: 'resolved' });
          showToast('Emergency marked resolved.', 'success');
          await loadData();
        } catch (err) {
          showToast(getUserFriendlyError(err, "We couldn't resolve this emergency. Please try again."), 'error');
        }
      })
    );
  }

  async function loadData() {
    try {
      const [uList, eList] = await Promise.all([
        listAllUsersAdmin(),
        listEmergenciesForUser(profile, 100),
      ]);
      users = uList;
      emergencies = eList;
      updateStats();
      renderBody();
    } catch (err) {
      showToast(getUserFriendlyError(err, 'Unable to load administrative records. Please try again.'), 'error');
      container.querySelector('#admin-tab-body').innerHTML = `<div class="notice notice--error"><span>Unable to load administrative records. Verify your administrator permissions.</span></div>`;
    }
  }

  container.querySelectorAll('[data-tab]').forEach((btn) =>
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.tab;
      container.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('is-active', b === btn));
      renderBody();
    })
  );

  container.querySelector('#admin-search').addEventListener('input', (e) => {
    search = e.target.value;
    renderBody();
  });

  container.querySelector('#btn-admin-refresh').addEventListener('click', loadData);

  loadData();
  return () => {};
}
