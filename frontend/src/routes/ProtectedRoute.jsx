
import {
  Navigate,
  Outlet,
} from 'react-router'

import {
  useAuth,
} from '../hooks/useAuth.js'

import {
  ROUTES,
} from './routeConfig.js'

export default function ProtectedRoute() {
  const {
    isAuthenticated,
  } = useAuth()

  if (!isAuthenticated) {
    return (
      <Navigate
        to={ROUTES.LOGIN}
        replace
      />
    )
  }

  return <Outlet />
}
