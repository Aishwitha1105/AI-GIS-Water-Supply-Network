
import {
  USER_ROLES,
} from '../features/auth/sessionValidation.js'

export const ROUTES = Object.freeze({
  ROOT: '/',
  LOGIN: '/login',
  REGISTER: '/register',

  ADMIN_DASHBOARD: '/admin/dashboard',
  OFFICER_DASHBOARD: '/officer/dashboard',
  ENGINEER_DASHBOARD: '/engineer/dashboard',
  CITIZEN_DASHBOARD: '/citizen/dashboard',

  PROFILE: '/profile',
  UNAUTHORIZED: '/unauthorized',

  NOT_FOUND: '*',
})

export const ROLE_DASHBOARD_ROUTES = Object.freeze({
  [USER_ROLES.ADMIN]:
    ROUTES.ADMIN_DASHBOARD,

  [USER_ROLES.MUNICIPALITY_OFFICER]:
    ROUTES.OFFICER_DASHBOARD,

  [USER_ROLES.FIELD_ENGINEER]:
    ROUTES.ENGINEER_DASHBOARD,

  [USER_ROLES.CITIZEN]:
    ROUTES.CITIZEN_DASHBOARD,
})

export function isKnownRole(role) {
  return (
    typeof role === 'string' &&
    Object.hasOwn(
      ROLE_DASHBOARD_ROUTES,
      role,
    )
  )
}

export function getDashboardRoute(role) {
  if (!isKnownRole(role)) {
    return ROUTES.UNAUTHORIZED
  }

  return ROLE_DASHBOARD_ROUTES[role]
}
