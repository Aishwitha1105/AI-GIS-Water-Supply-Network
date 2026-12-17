
import {
  Navigate,
  Outlet,
} from 'react-router'

import {
  useAuth,
} from '../hooks/useAuth.js'

import {
  ROUTES,
  isKnownRole,
} from './routeConfig.js'

function isValidAllowedRoles(allowedRoles) {
  if (
    !Array.isArray(allowedRoles) ||
    allowedRoles.length === 0
  ) {
    return false
  }

  for (
    let index = 0;
    index < allowedRoles.length;
    index += 1
  ) {
    if (
      !Object.hasOwn(allowedRoles, index) ||
      !isKnownRole(allowedRoles[index])
    ) {
      return false
    }
  }

  return true
}

export default function RoleRoute({
  allowedRoles,
}) {
  const {
    isAuthenticated,
    user,
  } = useAuth()

  if (!isAuthenticated) {
    return (
      <Navigate
        to={ROUTES.LOGIN}
        replace
      />
    )
  }

  const currentRole = user?.role_code

  if (
    !isValidAllowedRoles(allowedRoles) ||
    !isKnownRole(currentRole) ||
    !allowedRoles.includes(currentRole)
  ) {
    return (
      <Navigate
        to={ROUTES.UNAUTHORIZED}
        replace
      />
    )
  }

  return <Outlet />
}
