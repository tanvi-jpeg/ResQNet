// ResQNet — Hash-Based SPA Router & Shared Page Views
import { escapeHtml, brandLogoSvg, renderBrandMark, roleLabel, statusLabel, formatCoords, formatDateTime, getHashParams, getUserFriendlyError } from './utils.js';
import { getAuthState, loginWithGoogle, loginWithEmail, registerWithEmail, requestPasswordReset, logoutUser, friendlyAuthError, refreshProfile } from './auth.js';
import { getSelectedRole, saveSelectedRole, getDashboardRouteForRole, ROLES, isApprovedRescuer } from './role-management.js';
import { checkRouteAccess } from './middleware.js';
import { getNetworkState, toggleSimulatedOffline } from './network-status.js';
import { validateLogin, validateRegistration } from './validation.js';
import { getEmergencyById, updateEmergencyStatus, listEmergencyMessagesOnce } from './firebase-service.js';
import { getOfflineEmergencies, getOfflineMessages } from './offline-storage.js';
import { renderEmergencyMap } from './location.js';
import { showToast, confirmDialog } from './notifications.js';
import { syncPendingOfflineRecords } from './sos.js';
import { renderVictimDashboard } from './victim.js';
import { renderRescuerDashboard } from './rescuer.js';
import { renderVolunteerDashboard, recordVolunteerAssistance, hasVolunteerAssisted } from './volunteer.js';
import { renderAdminDashboard } from './admin.js';
import { renderMessagesView } from './messages.js';
import { renderProfileView } from './profile.js';

let activeCleanup = null;

const EYE_ICON_SVG = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`;
const EYE_OFF_ICON_SVG = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`;

function bindPasswordToggle(btn, input) {
  if (!btn || !input) return;
  btn.innerHTML = EYE_ICON_SVG;
  btn.setAttribute('aria-label', 'Show password');
  btn.setAttribute('title', 'Show password');
  btn.setAttribute('aria-pressed', 'false');
  btn.addEventListener('click', () => {
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    btn.innerHTML = showing ? EYE_ICON_SVG : EYE_OFF_ICON_SVG;
    const label = showing ? 'Show password' : 'Hide password';
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label);
    btn.setAttribute('aria-pressed', String(!showing));
  });
}

function parseRoute() {
  const hash = window.location.hash.replace(/^#/, '');
  if (hash) {
    const path = hash.split('?')[0] || '/splash';
    return path.startsWith('/') ? path : `/${path}`;
  }
  const pageAttr = document.body.dataset.page;
  if (pageAttr && pageAttr !== 'spa') {
    return `/${pageAttr}`;
  }
  return '/splash';
}

export function navigate(route) {
  const target = route.startsWith('/') ? route : `/${route}`;
  window.location.hash = `#${target}`;
}

function renderPublicHeader(active = '') {
  return `
    <header class="public-header">
      ${renderBrandMark({ href: '#/welcome' })}
      <nav class="public-nav">
        <a href="#/welcome" style="${active === 'welcome' ? 'color:var(--navy-900);font-weight:700;' : ''}">Overview</a>
        <a href="#/role-selection" style="${active === 'role' ? 'color:var(--navy-900);font-weight:700;' : ''}">Roles</a>
        <a href="#/login" style="${active === 'login' ? 'color:var(--navy-900);font-weight:700;' : ''}">Sign In</a>
        <a href="#/register" style="${active === 'register' ? 'color:var(--navy-900);font-weight:700;' : ''}">Register</a>
      </nav>
      <a href="#/role-selection" class="btn btn-primary btn-sm">Get Started</a>
    </header>
  `;
}

function renderSplash(root) {
  root.className = 'splash-screen';
  root.innerHTML = `
    <div class="splash-content">
      <div class="splash-emblem" aria-hidden="true">${brandLogoSvg(54)}</div>
      <h1 class="splash-title">ResQ<span>Net</span></h1>
      <p class="splash-tagline">Stay Connected. Stay Safe.</p>
      <p class="splash-subtitle">Reliable emergency communication connecting victims, volunteers, and rescue teams — online and offline.</p>
      <div class="splash-actions">
        <a href="#/welcome" class="btn btn-primary">Get Started</a>
        <a href="#/login" class="btn btn-outline">Sign In</a>
      </div>
      <div class="splash-progress" aria-hidden="true"><div class="splash-progress-bar"></div></div>
    </div>
    <svg class="splash-mountains" viewBox="0 0 1440 220" preserveAspectRatio="none" aria-hidden="true">
      <path d="M0 160 L220 90 L410 145 L680 65 L920 140 L1180 80 L1440 150 L1440 220 L0 220 Z" fill="rgba(255,255,255,0.06)"/>
      <path d="M0 190 L280 125 L540 185 L860 110 L1160 175 L1440 120 L1440 220 L0 220 Z" fill="#071426"/>
      <path d="M0 212 Q420 168 820 198 T1440 135 L1440 220 L0 220 Z" fill="rgba(200,30,43,0.75)"/>
    </svg>
  `;
}

function renderWelcome(root) {
  const slides = [
    {
      title: 'Emergency Communication Anytime, Anywhere',
      body: 'Send SOS alerts, live GPS coordinates, and status updates during floods, earthquakes, and landslides — even when cellular towers go down.',
    },
    {
      title: 'Nearby Device Relay Support',
      body: 'Nearby ResQNet devices can help pass emergency alerts along safely until they reach an authorized rescue team or an internet connection.',
    },
    {
      title: 'Automatic Delivery When Reconnected',
      body: 'Every emergency alert and message saved offline is delivered automatically the moment your connection returns.',
    },
  ];
  let slideIdx = 0;

  root.className = 'welcome-page';
  root.innerHTML = `
    ${renderPublicHeader('welcome')}
    <main class="welcome-grid">
      <section class="welcome-hero-card">
        <svg class="welcome-hero-art" viewBox="0 0 600 500" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
          <path d="M0 280 L140 165 L260 255 L420 120 L600 265 L600 500 L0 500 Z" fill="rgba(255,255,255,0.05)"/>
          <path d="M0 360 L190 250 L330 330 L480 215 L600 320 L600 500 L0 500 Z" fill="rgba(7,20,38,0.55)"/>
          <path d="M0 440 Q220 390 420 430 T600 370 L600 500 L0 500 Z" fill="rgba(200,30,43,0.35)"/>
        </svg>
        <div class="welcome-hero-overlay">
          <h1 id="welcome-slide-title">${escapeHtml(slides[0].title)}</h1>
          <p id="welcome-slide-body" class="welcome-slide-note">${escapeHtml(slides[0].body)}</p>
          <div class="slide-dots" role="tablist" aria-label="Onboarding slides">
            ${slides.map((_, i) => `<button type="button" class="slide-dot ${i === 0 ? 'is-active' : ''}" data-slide="${i}" aria-label="Slide ${i + 1}"></button>`).join('')}
          </div>
          <div class="action-row">
            <a href="#/role-selection" class="btn btn-primary">Select Role &amp; Continue</a>
            <a href="#/login" class="btn btn-outline">I Have an Account</a>
          </div>
        </div>
      </section>

      <section class="welcome-features">
        <div>
          <h2>Built for Zero-Connectivity Disasters</h2>
          <p style="margin-top:8px;">One coordinated platform linking victims, volunteers, rescue teams, and administrators across web and Android.</p>
        </div>
        <div class="capability-list">
          <div class="capability-item">
            <div class="capability-icon capability-icon--crimson" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>
            </div>
            <div>
              <h3>Works Without Internet</h3>
              <p>Emergency alerts are saved on your device and passed along safely when a connection or nearby ResQNet device is available.</p>
            </div>
          </div>
          <div class="capability-item">
            <div class="capability-icon" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6.5 6.5l11 11L12 23V1l5.5 5.5-11 11"/></svg>
            </div>
            <div>
              <h3>Nearby Relay Network</h3>
              <p>Secure message forwarding helps urgent alerts reach rescue teams even during network outages.</p>
            </div>
          </div>
          <div class="capability-item">
            <div class="capability-icon capability-icon--green" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>
            </div>
            <div>
              <h3>Live Location &amp; Role Dashboards</h3>
              <p>Dedicated dashboards for victims, rescue teams, volunteers, and administrators with strong privacy protection.</p>
            </div>
          </div>
        </div>
      </section>
    </main>
  `;

  root.querySelectorAll('[data-slide]').forEach((btn) =>
    btn.addEventListener('click', () => {
      slideIdx = Number(btn.dataset.slide);
      root.querySelector('#welcome-slide-title').textContent = slides[slideIdx].title;
      root.querySelector('#welcome-slide-body').textContent = slides[slideIdx].body;
      root.querySelectorAll('[data-slide]').forEach((d, i) => d.classList.toggle('is-active', i === slideIdx));
    })
  );
}

function renderRoleSelection(root) {
  let selected = getSelectedRole();
  const cards = [
    { id: ROLES.VICTIM, title: 'Victim', desc: 'Request emergency help, share GPS location, and view safety guides.' },
    { id: ROLES.VOLUNTEER, title: 'Volunteer', desc: 'Coordinate nearby alerts and help relay offline emergency messages safely.' },
    { id: ROLES.RESCUER, title: 'Rescue Team', desc: 'Accept SOS missions, coordinate volunteers, and update live rescue statuses.' },
    { id: ROLES.ADMIN, title: 'Administrator', desc: 'Oversee users, monitor active emergencies, and view reports.' },
  ];

  root.className = 'auth-page';
  root.innerHTML = `
    ${renderPublicHeader('role')}
    <main class="auth-main">
      <section class="auth-card auth-card--solo">
        <div class="auth-header" style="text-align:center;">
          <h1>Select Your Role</h1>
          <p>Choose how you will participate in the ResQNet emergency response network.</p>
        </div>
        <div class="role-grid">
          ${cards
            .map(
              (c) => `
            <button type="button" class="role-card ${selected === c.id ? 'is-selected' : ''}" data-role="${c.id}">
              <div class="role-icon" aria-hidden="true">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <circle cx="12" cy="8" r="4"/><path d="M4 20a8 8 0 0 1 16 0"/>
                </svg>
              </div>
              <h3>${escapeHtml(c.title)}</h3>
              <p>${escapeHtml(c.desc)}</p>
            </button>`
            )
            .join('')}
        </div>
        <div class="action-row" style="justify-content:center;">
          <button type="button" class="btn btn-primary" id="btn-role-continue" style="min-width:220px;">Continue to Sign In</button>
          <a href="#/register" class="btn btn-outline">Create New Account</a>
        </div>
      </section>
    </main>
  `;

  root.querySelectorAll('[data-role]').forEach((btn) =>
    btn.addEventListener('click', () => {
      selected = btn.dataset.role;
      saveSelectedRole(selected);
      root.querySelectorAll('[data-role]').forEach((c) => c.classList.toggle('is-selected', c.dataset.role === selected));
    })
  );

  root.querySelector('#btn-role-continue').addEventListener('click', () => {
    saveSelectedRole(selected);
    navigate('/login');
  });
}

function renderLogin(root) {
  const chosenRole = getSelectedRole();
  root.className = 'auth-page';
  root.innerHTML = `
    ${renderPublicHeader('login')}
    <main class="auth-main">
      <div class="auth-shell">
        <aside class="auth-aside">
          <div>
            ${renderBrandMark({ light: true, href: '#/welcome' })}
            <h2>Connected when it matters most.</h2>
            <p>Access your role-based dashboard to send SOS alerts, coordinate rescues, or help relay offline messages.</p>
          </div>
          <ul class="auth-points">
            <li>Secure sign-in with protected role permissions</li>
            <li>SOS alerts and messages saved when offline</li>
            <li>Private personal details visible only to authorized users</li>
          </ul>
        </aside>
        <section class="auth-card">
          <div class="auth-header">
            <h1>Sign in to ResQNet</h1>
            <p>Selected role preference: <strong>${escapeHtml(roleLabel(chosenRole))}</strong> (<a href="#/role-selection" style="color:var(--crimson-600);">change</a>)</p>
          </div>

          <button type="button" class="btn btn-navy btn-block" id="btn-google-login">
            Continue with Google
          </button>

          <div class="auth-divider">or sign in with email</div>

          <form id="login-form" class="auth-form">
            <div class="form-field">
              <label class="form-label" for="login-email">Email Address</label>
              <input id="login-email" class="form-input" type="email" autocomplete="email" placeholder="you@example.com" required />
            </div>
            <div class="form-field">
              <label class="form-label" for="login-password">Password</label>
              <div class="password-wrap">
                <input id="login-password" class="form-input" type="password" autocomplete="current-password" placeholder="Enter password" required />
                <button type="button" class="password-toggle" id="toggle-login-pw" aria-label="Show password">${EYE_ICON_SVG}</button>
              </div>
            </div>
            <div style="text-align:right;">
              <button type="button" class="btn btn-ghost btn-sm" id="btn-forgot-pw" style="padding:0 6px;min-height:28px;">Forgot password?</button>
            </div>
            <div id="login-error" class="form-error hidden"></div>
            <button type="submit" class="btn btn-primary btn-block" id="btn-email-login">Sign In</button>
          </form>

          <p class="auth-footer-link">New to ResQNet? <a href="#/register">Create an account</a></p>
        </section>
      </div>
    </main>
  `;

  const errEl = root.querySelector('#login-error');
  bindPasswordToggle(root.querySelector('#toggle-login-pw'), root.querySelector('#login-password'));

  root.querySelector('#btn-google-login').addEventListener('click', async () => {
    errEl.classList.add('hidden');
    try {
      const profile = await loginWithGoogle(chosenRole);
      showToast(`Signed in as ${profile.fullName}.`, 'success');
      navigate(getDashboardRouteForRole(isApprovedRescuer(profile) && profile.role !== ROLES.ADMIN ? ROLES.RESCUER : profile.role));
    } catch (err) {
      errEl.textContent = friendlyAuthError(err);
      errEl.classList.remove('hidden');
    }
  });

  root.querySelector('#btn-forgot-pw').addEventListener('click', async () => {
    const email = root.querySelector('#login-email').value.trim();
    if (!email) {
      showToast('Enter your email address first, then click Forgot password.', 'warning');
      return;
    }
    try {
      await requestPasswordReset(email);
      showToast('Password reset link sent to your email.', 'success');
    } catch (err) {
      showToast(friendlyAuthError(err), 'error');
    }
  });

  root.querySelector('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    errEl.classList.add('hidden');
    const email = root.querySelector('#login-email').value;
    const password = root.querySelector('#login-password').value;
    const check = validateLogin({ email, password });
    if (!check.valid) {
      errEl.textContent = check.errors.join(' ');
      errEl.classList.remove('hidden');
      return;
    }
    const btn = root.querySelector('#btn-email-login');
    btn.disabled = true;
    btn.textContent = 'Signing in...';
    try {
      const profile = await loginWithEmail(email, password);
      showToast(`Welcome back, ${profile.fullName}.`, 'success');
      navigate(getDashboardRouteForRole(isApprovedRescuer(profile) && profile.role !== ROLES.ADMIN ? ROLES.RESCUER : profile.role));
    } catch (err) {
      errEl.textContent = friendlyAuthError(err);
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Sign In';
    }
  });
}

function renderRegister(root) {
  const chosenRole = getSelectedRole();
  const defaultRole = ['victim', 'volunteer', 'rescuer'].includes(chosenRole) ? chosenRole : 'victim';

  root.className = 'auth-page';
  root.innerHTML = `
    ${renderPublicHeader('register')}
    <main class="auth-main">
      <div class="auth-shell">
        <aside class="auth-aside">
          <div>
            ${renderBrandMark({ light: true, href: '#/welcome' })}
            <h2>Join the ResQNet network.</h2>
            <p>Choose your role to start sending SOS alerts, coordinating rescues, or supporting nearby communities immediately.</p>
          </div>
          <ul class="auth-points">
            <li>Victim accounts gain instant SOS &amp; survival guide access</li>
            <li>Volunteer accounts unlock nearby coordination &amp; message relay</li>
            <li>Rescue team accounts require administrator approval before accessing emergency records</li>
          </ul>
        </aside>
        <section class="auth-card">
          <div class="auth-header">
            <h1>Create Account</h1>
            <p>Register with Google or email/password.</p>
          </div>

          <button type="button" class="btn btn-navy btn-block" id="btn-google-reg">
            Sign up with Google
          </button>

          <div class="auth-divider">or register with email</div>

          <form id="register-form" class="auth-form">
            <div class="form-field">
              <label class="form-label" for="reg-name">Full Name</label>
              <input id="reg-name" class="form-input" type="text" maxlength="120" required placeholder="Full name" />
            </div>
            <div class="auth-row-2">
              <div class="form-field">
                <label class="form-label" for="reg-email">Email Address</label>
                <input id="reg-email" class="form-input" type="email" maxlength="180" required placeholder="you@example.com" />
              </div>
              <div class="form-field">
                <label class="form-label" for="reg-phone">Phone Number</label>
                <input id="reg-phone" class="form-input" type="tel" maxlength="32" placeholder="+1 555 0100" />
              </div>
            </div>
            <div class="auth-row-2">
              <div class="form-field">
                <label class="form-label" for="reg-blood">Blood Group (optional)</label>
                <select id="reg-blood" class="form-select">
                  <option value="">Select</option>
                  <option>A+</option><option>A-</option>
                  <option>B+</option><option>B-</option>
                  <option>AB+</option><option>AB-</option>
                  <option>O+</option><option>O-</option>
                </select>
              </div>
              <div class="form-field">
                <label class="form-label" for="reg-role">Account Role</label>
                <select id="reg-role" class="form-select">
                  <option value="victim" ${defaultRole === 'victim' ? 'selected' : ''}>Victim</option>
                  <option value="volunteer" ${defaultRole === 'volunteer' ? 'selected' : ''}>Volunteer</option>
                  <option value="rescuer" ${defaultRole === 'rescuer' ? 'selected' : ''}>Rescue Team</option>
                </select>
              </div>
            </div>
            <div class="form-field">
              <label class="form-label" for="reg-contact">Emergency Contact (optional)</label>
              <input id="reg-contact" class="form-input" type="text" maxlength="64" placeholder="Relative name or phone" />
            </div>
            <div class="auth-row-2">
              <div class="form-field">
                <label class="form-label" for="reg-password">Password</label>
                <div class="password-wrap">
                  <input id="reg-password" class="form-input" type="password" required placeholder="8+ chars, A-Z, 0-9" />
                  <button type="button" class="password-toggle" id="toggle-reg-pw" aria-label="Show password">${EYE_ICON_SVG}</button>
                </div>
              </div>
              <div class="form-field">
                <label class="form-label" for="reg-confirm">Confirm Password</label>
                <div class="password-wrap">
                  <input id="reg-confirm" class="form-input" type="password" required placeholder="Repeat password" />
                  <button type="button" class="password-toggle" id="toggle-reg-confirm-pw" aria-label="Show password">${EYE_ICON_SVG}</button>
                </div>
              </div>
            </div>
            <div id="reg-error" class="form-error hidden"></div>
            <button type="submit" class="btn btn-primary btn-block" id="btn-submit-reg">Create Account</button>
          </form>

          <p class="auth-footer-link">Already registered? <a href="#/login">Sign in</a></p>
        </section>
      </div>
    </main>
  `;

  const errEl = root.querySelector('#reg-error');
  bindPasswordToggle(root.querySelector('#toggle-reg-pw'), root.querySelector('#reg-password'));
  bindPasswordToggle(root.querySelector('#toggle-reg-confirm-pw'), root.querySelector('#reg-confirm'));
  root.querySelector('#btn-google-reg').addEventListener('click', async () => {
    errEl.classList.add('hidden');
    const selected = root.querySelector('#reg-role').value;
    saveSelectedRole(selected);
    try {
      const profile = await loginWithGoogle(selected);
      if (profile.requestedRole === ROLES.RESCUER && profile.approvalStatus === 'pending' && profile.role !== ROLES.ADMIN) {
        showToast('Your rescuer account is awaiting administrator approval.', 'info', 6000);
        navigate('/rescuer-dashboard');
      } else {
        showToast(`Account ready for ${profile.fullName}.`, 'success');
        navigate(getDashboardRouteForRole(isApprovedRescuer(profile) && profile.role !== ROLES.ADMIN ? ROLES.RESCUER : profile.role));
      }
    } catch (err) {
      errEl.textContent = friendlyAuthError(err);
      errEl.classList.remove('hidden');
    }
  });

  root.querySelector('#register-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    errEl.classList.add('hidden');
    const payload = {
      fullName: root.querySelector('#reg-name').value,
      email: root.querySelector('#reg-email').value,
      phone: root.querySelector('#reg-phone').value,
      bloodGroup: root.querySelector('#reg-blood').value,
      emergencyContact: root.querySelector('#reg-contact').value,
      requestedRole: root.querySelector('#reg-role').value,
      role: root.querySelector('#reg-role').value,
      password: root.querySelector('#reg-password').value,
      confirmPassword: root.querySelector('#reg-confirm').value,
    };

    const check = validateRegistration(payload);
    if (!check.valid) {
      errEl.textContent = check.errors.join(' ');
      errEl.classList.remove('hidden');
      return;
    }

    const btn = root.querySelector('#btn-submit-reg');
    btn.disabled = true;
    btn.textContent = 'Creating account...';
    try {
      const profile = await registerWithEmail(payload);
      if (profile.requestedRole === ROLES.RESCUER && profile.approvalStatus === 'pending' && profile.role !== ROLES.ADMIN) {
        showToast('Your rescuer account is awaiting administrator approval.', 'info', 6000);
        navigate('/rescuer-dashboard');
      } else {
        showToast('Account created successfully.', 'success');
        navigate(getDashboardRouteForRole(isApprovedRescuer(profile) && profile.role !== ROLES.ADMIN ? ROLES.RESCUER : profile.role));
      }
    } catch (err) {
      errEl.textContent = friendlyAuthError(err);
      errEl.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Create Account';
    }
  });
}

function renderHomeView(container, { profile, navigate }) {
  const net = getNetworkState();
  const isVolunteer = profile.role === ROLES.VOLUNTEER;
  const isRescuer = isApprovedRescuer(profile) && profile.role !== ROLES.ADMIN;
  container.innerHTML = `
    <div class="page-heading">
      <div>
        <h1>Welcome, ${escapeHtml(profile.fullName)}</h1>
        <p>${escapeHtml(isRescuer ? 'Rescue Team Workspace' : `${roleLabel(profile.role)} Workspace`)} · ${escapeHtml(net.modeLabel)}</p>
      </div>
    </div>

    <section class="victim-hero">
      <div>
        <h2>${isVolunteer ? 'Emergency Requests & Relay' : 'Rapid Emergency Access'}</h2>
        <p>${
          isVolunteer
            ? 'Review incoming emergency requests, relay offline messages, and coordinate support.'
            : 'Jump straight to SOS help, emergency chat, nearby assistance tools, or your dashboard.'
        }</p>
      </div>
      <div class="sos-stage">
        ${
          isVolunteer
            ? `<a href="#/volunteer-dashboard" class="btn btn-crimson">View Requests</a>`
            : `<a href="#/victim-dashboard" class="sos-trigger-btn">
                <strong>SOS</strong>
                <span>Request Help</span>
              </a>`
        }
      </div>
    </section>

    <section class="quick-grid">
      ${
        isVolunteer
          ? `<a href="#/volunteer-dashboard" class="quick-tile">
              <div class="quick-tile-icon quick-tile-icon--crimson" aria-hidden="true">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
              </div>
              <h3>Emergency Requests</h3>
              <p>Active SOS alerts &amp; relay</p>
            </a>`
          : `<a href="#/victim-dashboard" class="quick-tile">
              <div class="quick-tile-icon quick-tile-icon--crimson" aria-hidden="true">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
              </div>
              <h3>Victim Dashboard</h3>
              <p>SOS alert, GPS, survival guides</p>
            </a>`
      }
      <a href="#/messages" class="quick-tile">
        <div class="quick-tile-icon" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
        </div>
        <h3>Emergency Chat</h3>
        <p>Instant &amp; offline messaging</p>
      </a>
      <a href="#/volunteer-dashboard" class="quick-tile">
        <div class="quick-tile-icon" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6.5 6.5l11 11L12 23V1l5.5 5.5-11 11"/></svg>
        </div>
        <h3>Message Relay</h3>
        <p>Help forward offline alerts</p>
      </a>
      ${
        isVolunteer
          ? ''
          : `<a href="#/rescuer-dashboard" class="quick-tile">
              <div class="quick-tile-icon" aria-hidden="true">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>
              </div>
              <h3>Rescuer Map</h3>
              <p>Live incidents &amp; dispatch</p>
            </a>`
      }
      <a href="#/profile" class="quick-tile">
        <div class="quick-tile-icon" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="4"/><path d="M4 20a8 8 0 0 1 16 0"/></svg>
        </div>
        <h3>Profile &amp; Device</h3>
        <p>Medical info &amp; contacts</p>
      </a>
      ${
        profile.role === ROLES.ADMIN
          ? `<a href="#/admin-dashboard" class="quick-tile">
              <div class="quick-tile-icon" aria-hidden="true">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
              </div>
              <h3>Admin Console</h3>
              <p>Approvals &amp; monitoring</p>
            </a>`
          : isVolunteer
            ? ''
            : `<a href="#/victim-dashboard" class="quick-tile">
                <div class="quick-tile-icon" aria-hidden="true">
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>
                </div>
                <h3>Survival Guides</h3>
                <p>Offline flood &amp; first-aid tips</p>
              </a>`
      }
    </section>
  `;
}

function renderEmergencyDetailsView(container, { profile }) {
  const emergencyId = getHashParams().get('id');
  if (!emergencyId) {
    container.innerHTML = `<div class="card"><div class="empty-state"><h4>No emergency selected</h4><a href="#/home" class="btn btn-navy btn-sm">Back Home</a></div></div>`;
    return () => {};
  }

  container.innerHTML = `<div class="loading-state"><span class="spinner"></span><span>Loading emergency record...</span></div>`;

  (async () => {
    let em = null;
    try {
      em = await getEmergencyById(emergencyId);
    } catch {
      em = null;
    }
    if (!em) {
      const off = await getOfflineEmergencies();
      em = off.find((x) => x.emergencyId === emergencyId) || null;
    }
    if (!em) {
      container.innerHTML = `<div class="card"><div class="empty-state"><h4>Emergency not found</h4><p>You may not have access to this record.</p><a href="#/home" class="btn btn-navy btn-sm">Return Home</a></div></div>`;
      return;
    }

    const canManage = isApprovedRescuer(profile) || profile.role === ROLES.ADMIN;
    const isVolunteer = profile.role === ROLES.VOLUNTEER;
    const hasRescuer = Boolean(em.assignedRescuerUid);
    const hasCoords =
      em.locationStatus !== 'unavailable' &&
      Number.isFinite(Number(em.latitude)) &&
      Number.isFinite(Number(em.longitude)) &&
      (Number(em.latitude) !== 0 || Number(em.longitude) !== 0);
    const navUrl = hasCoords
      ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${Number(em.latitude)},${Number(em.longitude)}`)}`
      : null;

    let remoteMsgs = [];
    try {
      remoteMsgs = await listEmergencyMessagesOnce(em.emergencyId, 50);
    } catch {
      remoteMsgs = [];
    }
    const localMsgs = await getOfflineMessages(em.emergencyId);
    const historyMap = new Map();
    for (const m of remoteMsgs) historyMap.set(m.messageId || m.id, m);
    for (const m of localMsgs) {
      const id = m.messageId || m.message_id || m.id;
      if (!historyMap.has(id)) historyMap.set(id, m);
    }
    const historyEntries = Array.from(historyMap.values()).sort(
      (a, b) =>
        (a.createdAt?.seconds * 1000 || a.timestamp || a.savedAt || 0) -
        (b.createdAt?.seconds * 1000 || b.timestamp || b.savedAt || 0)
    );
    const assisted =
      isVolunteer &&
      (hasVolunteerAssisted(profile.uid, em.emergencyId) ||
        historyEntries.some(
          (h) => (h.senderId || h.sender_id) === profile.uid && (h.messageType || h.message_type) === 'status'
        ));

    container.innerHTML = `
      <div class="page-heading">
        <div>
          <h1>${escapeHtml(em.emergencyType)} SOS Details</h1>
          <p class="mono">${escapeHtml(em.emergencyId)}</p>
        </div>
        <div class="action-row">
          ${
            isVolunteer
              ? `<a href="#/messages?id=${encodeURIComponent(em.emergencyId)}&target=all" class="btn btn-outline btn-sm">Relay Message</a>
                 ${
                   hasRescuer
                     ? `<a href="#/messages?id=${encodeURIComponent(em.emergencyId)}&target=rescuer" class="btn btn-navy btn-sm">Contact Rescuer</a>`
                     : ''
                 }
                 ${
                   assisted
                     ? `<span class="assistance-done">Assistance Provided</span>`
                     : em.status !== 'resolved' && em.status !== 'rejected'
                       ? `<button type="button" class="btn btn-success btn-sm" id="btn-det-assist">Mark Assistance Provided</button>`
                       : ''
                 }`
              : `<a href="#/messages?id=${encodeURIComponent(em.emergencyId)}" class="btn btn-navy btn-sm">Open Messages</a>`
          }
          ${
            navUrl
              ? `<a href="${escapeHtml(navUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-outline btn-sm">Navigate</a>`
              : ''
          }
          ${
            canManage && em.status !== 'resolved'
              ? `<button type="button" class="btn btn-success btn-sm" id="btn-det-resolve">Mark Resolved</button>`
              : ''
          }
        </div>
      </div>

      <div class="grid-main-aside">
        <section class="card">
          <div class="card-header">
            <h3 class="card-title">Location Map</h3>
            <span class="status-label status-${escapeHtml(em.status)}">${escapeHtml(statusLabel(em.status))}</span>
          </div>
          <div id="details-map" class="map-container"></div>
        </section>

        <aside class="card">
          <h3 class="card-title" style="margin-bottom:12px;">Emergency Information</h3>
          <dl class="profile-detail-list">
            <div class="profile-detail-row"><dt>Victim Name</dt><dd>${escapeHtml(em.victimName || 'Unknown')}</dd></div>
            <div class="profile-detail-row"><dt>Emergency Type</dt><dd>${escapeHtml(em.emergencyType)}</dd></div>
            <div class="profile-detail-row"><dt>Priority</dt><dd><span class="status-label status-${escapeHtml(em.severity)}">${escapeHtml(em.severity)}</span></dd></div>
            <div class="profile-detail-row"><dt>Rescue Status</dt><dd>${escapeHtml(statusLabel(em.status))}</dd></div>
            <div class="profile-detail-row"><dt>People in Need</dt><dd class="tabular">${escapeHtml(em.peopleCount)}</dd></div>
            <div class="profile-detail-row"><dt>Location</dt><dd>${escapeHtml(em.address || 'Approximate sector')}</dd></div>
            <div class="profile-detail-row"><dt>GPS Coordinates</dt><dd class="mono" style="font-size:0.78rem;">${escapeHtml(formatCoords(em.latitude, em.longitude, em.locationStatus))}</dd></div>
            <div class="profile-detail-row"><dt>Connection</dt><dd>${escapeHtml(em.sourceMode === 'ble_relay' ? 'Relayed' : em.sourceMode === 'offline_sync' ? 'Sent After Reconnect' : 'Online')}</dd></div>
            <div class="profile-detail-row"><dt>Relays</dt><dd class="mono">${escapeHtml(em.hopCount || 0)} / ${escapeHtml(em.maximumHops || 5)}</dd></div>
            <div class="profile-detail-row"><dt>Assigned Rescuer</dt><dd>${escapeHtml(em.assignedRescuerName || 'Unassigned')}</dd></div>
            <div class="profile-detail-row"><dt>Request Time</dt><dd>${escapeHtml(formatDateTime(em.createdAt || em.clientCreatedAt))}</dd></div>
          </dl>
          <p style="margin-top:14px;font-size:0.88rem;color:var(--text-secondary);"><strong>Description:</strong> ${escapeHtml(em.description || 'None provided.')}</p>
        </aside>
      </div>

      <section class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Request History &amp; Coordination Log</h3>
            <p class="card-subtitle">SOS creation, rescuer updates, relayed messages, and volunteer assistance notes.</p>
          </div>
        </div>
        <div class="history-timeline">
          <div class="history-entry history-entry--sos">
            <div class="history-entry-head">
              <strong>SOS Submitted</strong>
              <span>·</span>
              <span>${escapeHtml(em.victimName || 'Victim')}</span>
              <span>·</span>
              <span>${escapeHtml(formatDateTime(em.createdAt || em.clientCreatedAt))}</span>
            </div>
            <div class="history-entry-body">${escapeHtml(em.description || `${em.emergencyType} emergency requested.`)}</div>
          </div>
          ${historyEntries
            .map((h) => {
              const type = h.messageType || h.message_type || 'text';
              const entryClass =
                type === 'status' ? 'history-entry--status' : type === 'sos' ? 'history-entry--sos' : '';
              return `
                <div class="history-entry ${entryClass}">
                  <div class="history-entry-head">
                    <strong>${escapeHtml(h.senderName || h.sender_name || 'User')}</strong>
                    <span>(${escapeHtml(h.senderRole || h.sender_role || 'user')} · ${escapeHtml(type)})</span>
                    <span>·</span>
                    <span>${escapeHtml(formatDateTime(h.createdAt || h.timestamp || h.savedAt))}</span>
                  </div>
                  <div class="history-entry-body">${escapeHtml(h.payload)}</div>
                </div>
              `;
            })
            .join('')}
        </div>
      </section>
    `;

    renderEmergencyMap(container.querySelector('#details-map'), [em], { colorBy: 'priority' });

    const assistBtn = container.querySelector('#btn-det-assist');
    if (assistBtn) {
      assistBtn.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: 'Mark Assistance Provided',
          message: `Record volunteer assistance for ${em.emergencyType} SOS (${em.emergencyId})? This adds a status log without modifying the victim's SOS request.`,
          confirmText: 'Confirm Assistance',
        });
        if (!ok) return;
        assistBtn.disabled = true;
        try {
          const res = await recordVolunteerAssistance(em, profile);
          showToast(
            res.synced
              ? 'Assistance logged and shared with the rescue team.'
              : 'Your update is saved and waiting to be sent when you reconnect.',
            res.synced ? 'success' : 'info'
          );
          handleRoute();
        } catch (err) {
          assistBtn.disabled = false;
          showToast(getUserFriendlyError(err, "We couldn't record your assistance update. Please try again."), 'error');
        }
      });
    }

    const resBtn = container.querySelector('#btn-det-resolve');
    if (resBtn) {
      resBtn.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: 'Resolve Emergency',
          message: 'Mark this emergency as resolved?',
          confirmText: 'Mark Resolved',
        });
        if (!ok) return;
        try {
          await updateEmergencyStatus(em.emergencyId, { status: 'resolved' });
          showToast('Emergency resolved.', 'success');
          handleRoute();
        } catch (err) {
          showToast(getUserFriendlyError(err, "We couldn't update this emergency. Please try again."), 'error');
        }
      });
    }
  })();

  return () => {};
}

function renderAuthenticatedShell(root, route, profile) {
  const net = getNetworkState();
  const isVolunteer = profile.role === ROLES.VOLUNTEER;
  const isRescuer = isApprovedRescuer(profile) && profile.role !== ROLES.ADMIN;
  const currentTab = getHashParams().get('tab') || 'dashboard';
  const navItems = isVolunteer
    ? [
        { href: '/volunteer-dashboard', label: 'Dashboard', active: route === '/volunteer-dashboard' && currentTab === 'dashboard' },
        { href: '/volunteer-dashboard?tab=requests', label: 'Emergency Requests', active: route === '/volunteer-dashboard' && currentTab === 'requests' },
        { href: '/volunteer-dashboard?tab=nearby', label: 'Nearby Emergencies', active: route === '/volunteer-dashboard' && currentTab === 'nearby' },
        { href: '/messages', label: 'Messages', active: route === '/messages' },
        { href: '/profile', label: 'Profile', active: route === '/profile' },
      ]
    : isRescuer
      ? [
          { href: '/rescuer-dashboard', label: 'Dashboard', active: route === '/rescuer-dashboard' && currentTab === 'dashboard' },
          { href: '/rescuer-dashboard?tab=incoming', label: 'Incoming SOS Alerts', active: route === '/rescuer-dashboard' && currentTab === 'incoming' },
          { href: '/rescuer-dashboard?tab=active', label: 'Active Rescue Operations', active: route === '/rescuer-dashboard' && currentTab === 'active' },
          { href: '/rescuer-dashboard?tab=map', label: 'Emergency Map', active: route === '/rescuer-dashboard' && currentTab === 'map' },
          { href: '/messages', label: 'Victim Messages', active: route === '/messages' },
          { href: '/rescuer-dashboard?tab=volunteers', label: 'Volunteer Coordination', active: route === '/rescuer-dashboard' && currentTab === 'volunteers' },
          { href: '/rescuer-dashboard?tab=history', label: 'Rescue History', active: route === '/rescuer-dashboard' && currentTab === 'history' },
          { href: '/profile', label: 'Profile', active: route === '/profile' },
        ]
      : [
          { href: '/home', label: 'Home', active: route === '/home' },
          { href: '/victim-dashboard', label: 'Victim SOS', active: route === '/victim-dashboard' },
          ...(profile.requestedRole === ROLES.RESCUER || profile.role === ROLES.ADMIN
            ? [{ href: '/rescuer-dashboard', label: 'Rescuer Ops', active: route === '/rescuer-dashboard' }]
            : []),
          ...(profile.role === ROLES.ADMIN
            ? [{ href: '/volunteer-dashboard', label: 'Volunteer Relay', active: route === '/volunteer-dashboard' }]
            : []),
          ...(profile.role === ROLES.ADMIN
            ? [{ href: '/admin-dashboard', label: 'Admin Console', active: route === '/admin-dashboard' }]
            : []),
          { href: '/messages', label: 'Messages', active: route === '/messages' },
          { href: '/profile', label: 'Profile', active: route === '/profile' },
        ];

  root.className = 'app-layout';
  root.innerHTML = `
    <div class="sidebar-backdrop" id="sidebar-backdrop"></div>
    <aside class="app-sidebar" id="app-sidebar" aria-label="Primary navigation">
      <div class="sidebar-brand">${renderBrandMark({ light: true, href: isVolunteer ? '#/volunteer-dashboard' : isRescuer ? '#/rescuer-dashboard' : '#/home' })}</div>
      <nav class="sidebar-nav">
        ${navItems
          .map(
            (n) =>
              `<a href="#${n.href}" class="sidebar-link ${n.active ? 'is-active' : ''}">${escapeHtml(n.label)}</a>`
          )
          .join('')}
      </nav>
      <div class="sidebar-footer">
        <div class="sidebar-user">
          <div class="sidebar-user-name">${escapeHtml(profile.fullName)}</div>
          <div class="sidebar-user-role">${escapeHtml(
            isRescuer ? roleLabel(ROLES.RESCUER) : roleLabel(profile.role)
          )}</div>
        </div>
        <button type="button" class="btn btn-outline btn-sm btn-block" id="btn-logout">Sign Out</button>
      </div>
    </aside>

    <div class="app-main">
      <header class="app-topbar">
        <div class="topbar-left">
          <button type="button" class="mobile-menu-btn" id="btn-mobile-menu" aria-label="Open menu">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
          </button>
          <span class="topbar-title">ResQNet Emergency Portal</span>
        </div>
        <div class="topbar-right">
          <button type="button" class="network-toggle-btn ${net.online ? 'is-online' : 'is-offline'}" id="btn-toggle-offline" title="Switch between online and offline mode">
            <span class="network-dot" aria-hidden="true"></span>
            <span>${net.online ? 'Online' : 'Offline'}</span>
            <span class="network-toggle-label-extra">${net.online ? '· Connected' : '· Saving locally'}</span>
          </button>
        </div>
      </header>

      <main class="app-content" id="page-content"></main>
    </div>

    <nav class="mobile-bottom-nav" aria-label="Quick navigation">
      ${
        isVolunteer
          ? `<a href="#/volunteer-dashboard" class="${route === '/volunteer-dashboard' && currentTab === 'dashboard' ? 'is-active' : ''}">Dashboard</a>
             <a href="#/volunteer-dashboard?tab=requests" class="${route === '/volunteer-dashboard' && currentTab === 'requests' ? 'is-active' : ''}">Requests</a>
             <a href="#/volunteer-dashboard?tab=nearby" class="${route === '/volunteer-dashboard' && currentTab === 'nearby' ? 'is-active' : ''}">Nearby</a>
             <a href="#/messages" class="${route === '/messages' ? 'is-active' : ''}">Messages</a>`
          : isRescuer
            ? `<a href="#/rescuer-dashboard" class="${route === '/rescuer-dashboard' && currentTab === 'dashboard' ? 'is-active' : ''}">Dashboard</a>
               <a href="#/rescuer-dashboard?tab=incoming" class="${route === '/rescuer-dashboard' && currentTab === 'incoming' ? 'is-active' : ''}">Incoming</a>
               <a href="#/rescuer-dashboard?tab=active" class="${route === '/rescuer-dashboard' && currentTab === 'active' ? 'is-active' : ''}">Active</a>
               <a href="#/messages" class="${route === '/messages' ? 'is-active' : ''}">Messages</a>`
            : `<a href="#/home" class="${route === '/home' ? 'is-active' : ''}">Home</a>
               <a href="#/victim-dashboard" class="${route === '/victim-dashboard' ? 'is-active' : ''}">SOS</a>
               <a href="#/messages" class="${route === '/messages' ? 'is-active' : ''}">Messages</a>
               <a href="#/profile" class="${route === '/profile' ? 'is-active' : ''}">Profile</a>`
      }
    </nav>
  `;

  const sidebar = root.querySelector('#app-sidebar');
  const backdrop = root.querySelector('#sidebar-backdrop');
  const closeMenu = () => {
    sidebar.classList.remove('is-open');
    backdrop.classList.remove('is-open');
  };

  root.querySelector('#btn-mobile-menu').addEventListener('click', () => {
    sidebar.classList.add('is-open');
    backdrop.classList.add('is-open');
  });
  backdrop.addEventListener('click', closeMenu);
  root.querySelectorAll('.sidebar-link').forEach((a) => a.addEventListener('click', closeMenu));

  root.querySelector('#btn-logout').addEventListener('click', async () => {
    await logoutUser();
    showToast('Signed out.', 'info');
    navigate('/login');
  });

  root.querySelector('#btn-toggle-offline').addEventListener('click', async () => {
    const next = toggleSimulatedOffline();
    if (next.online) {
      showToast("You're back online — checking for saved messages...", 'success');
      const res = await syncPendingOfflineRecords(profile);
      if (res.syncedEmergencies > 0 || res.syncedMessages > 0) {
        showToast(`Sent ${res.syncedEmergencies} alert(s) and ${res.syncedMessages} saved message(s).`, 'success');
      }
    } else {
      showToast('Offline mode enabled. New alerts and messages will be saved and sent when you reconnect.', 'warning', 5000);
    }
    handleRoute();
  });

  return root.querySelector('#page-content');
}

export function handleRoute() {
  if (typeof activeCleanup === 'function') {
    activeCleanup();
    activeCleanup = null;
  }

  const root = document.getElementById('app-root');
  if (!root) return;

  const route = parseRoute();
  const authState = getAuthState();

  const access = checkRouteAccess(route, authState);
  if (!access.allowed) {
    if (access.message) showToast(access.message, 'warning');
    navigate(access.redirect);
    return;
  }

  switch (route) {
    case '/splash':
      renderSplash(root);
      return;
    case '/welcome':
      renderWelcome(root);
      return;
    case '/role-selection':
      renderRoleSelection(root);
      return;
    case '/login':
      renderLogin(root);
      return;
    case '/register':
      renderRegister(root);
      return;
    default: {
      const content = renderAuthenticatedShell(root, route, authState.profile);
      if (route === '/home') {
        activeCleanup = renderHomeView(content, { profile: authState.profile, navigate });
      } else if (route === '/victim-dashboard') {
        activeCleanup = renderVictimDashboard(content, { profile: authState.profile, navigate });
      } else if (route === '/rescuer-dashboard') {
        activeCleanup = renderRescuerDashboard(content, { profile: authState.profile, navigate });
      } else if (route === '/volunteer-dashboard') {
        activeCleanup = renderVolunteerDashboard(content, { profile: authState.profile, navigate });
      } else if (route === '/admin-dashboard') {
        activeCleanup = renderAdminDashboard(content, { profile: authState.profile, navigate });
      } else if (route === '/messages') {
        activeCleanup = renderMessagesView(content, { profile: authState.profile, navigate });
      } else if (route === '/profile') {
        activeCleanup = renderProfileView(content, { profile: authState.profile, navigate });
      } else if (route === '/emergency-details') {
        activeCleanup = renderEmergencyDetailsView(content, { profile: authState.profile, navigate });
      } else {
        activeCleanup = renderHomeView(content, { profile: authState.profile, navigate });
      }
    }
  }
}

export function startRouter() {
  window.addEventListener('hashchange', handleRoute);
  handleRoute();
}
