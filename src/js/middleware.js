// ResQNet — Route Protection Middleware
import { canAccessRoute, getDashboardRouteForRole, isApprovedRescuer, ROLES } from './role-management.js';
import { showToast } from './notifications.js';

const PUBLIC_ROUTES = new Set([
  '/splash',
  '/welcome',
  '/role-selection',
  '/login',
  '/register',
]);

export function checkRouteAccess(route, authState) {
  if (PUBLIC_ROUTES.has(route)) {
    return { allowed: true };
  }

  if (!authState.user || !authState.profile) {
    return {
      allowed: false,
      redirect: '/login',
      message: 'Please sign in to access your ResQNet dashboard.',
    };
  }

  if (authState.profile.active === false) {
    return {
      allowed: false,
      redirect: '/login',
      message: 'Your account has been deactivated by an administrator.',
    };
  }

  if (!canAccessRoute(route, authState.profile)) {
    const effectiveRole =
      isApprovedRescuer(authState.profile) && authState.profile.role !== ROLES.ADMIN
        ? ROLES.RESCUER
        : authState.profile.role;
    const fallback = getDashboardRouteForRole(effectiveRole);
    showToast('You do not have permission to access that page.', 'warning');
    return {
      allowed: false,
      redirect: fallback,
    };
  }

  return { allowed: true };
}
