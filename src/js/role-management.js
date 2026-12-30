// ResQNet — Role Management & Access Matrix
export const ROLES = Object.freeze({
  VICTIM: 'victim',
  VOLUNTEER: 'volunteer',
  RESCUER: 'rescuer',
  ADMIN: 'admin',
});

export const BOOTSTRAPPED_ADMIN_EMAIL = 'tanvimm033@gmail.com';

const SELECTED_ROLE_KEY = 'resqnet_selected_role';

export function saveSelectedRole(role) {
  const valid = Object.values(ROLES).includes(role) ? role : ROLES.VICTIM;
  try {
    sessionStorage.setItem(SELECTED_ROLE_KEY, valid);
  } catch {
    // Ignore storage issues
  }
  return valid;
}

export function getSelectedRole() {
  try {
    const val = sessionStorage.getItem(SELECTED_ROLE_KEY);
    return Object.values(ROLES).includes(val) ? val : ROLES.VICTIM;
  } catch {
    return ROLES.VICTIM;
  }
}

export function getDashboardRouteForRole(role) {
  switch (role) {
    case ROLES.ADMIN:
      return '/admin-dashboard';
    case ROLES.RESCUER:
      return '/rescuer-dashboard';
    case ROLES.VOLUNTEER:
      return '/volunteer-dashboard';
    case ROLES.VICTIM:
    default:
      return '/victim-dashboard';
  }
}

export function canAccessRoute(route, profile) {
  const publicRoutes = ['/splash', '/welcome', '/role-selection', '/login', '/register'];
  if (publicRoutes.includes(route)) return true;
  if (!profile || profile.active === false) return false;

  if (route === '/home' || route === '/messages' || route === '/profile' || route === '/emergency-details') {
    return true;
  }
  if (route === '/victim-dashboard') {
    return profile.role !== ROLES.VOLUNTEER;
  }
  if (route === '/volunteer-dashboard') {
    return (
      profile.role === ROLES.VOLUNTEER ||
      (profile.role === ROLES.RESCUER && profile.approvalStatus === 'approved') ||
      profile.role === ROLES.ADMIN
    );
  }
  if (route === '/rescuer-dashboard') {
    return (
      profile.role === ROLES.ADMIN ||
      (profile.role === ROLES.RESCUER && profile.approvalStatus === 'approved') ||
      profile.requestedRole === ROLES.RESCUER
    );
  }
  if (route === '/admin-dashboard') {
    return profile.role === ROLES.ADMIN;
  }
  return true;
}

export function isApprovedRescuer(profile) {
  return Boolean(
    profile &&
      profile.active !== false &&
      (profile.role === ROLES.ADMIN ||
        (profile.role === ROLES.RESCUER && profile.approvalStatus === 'approved'))
  );
}
