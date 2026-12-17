
import {
  Navigate,
  Outlet,
} from 'react-router'

import {
  useAuth,
} from '../hooks/useAuth.js'

import {
  getDashboardRoute,
} from './routeConfig.js'

export default function PublicRoute() {
  const {
    isAuthenticated,
    user,
  } = useAuth()

  if (isAuthenticated) {
    return (
      <Navigate
        to={getDashboardRoute(user?.role_code)}
        replace
      />
    )
  }

  return <Outlet />
}
