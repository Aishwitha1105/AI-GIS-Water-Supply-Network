
import {
  Navigate,
} from 'react-router'

import {
  useAuth,
} from '../hooks/useAuth.js'

import {
  ROUTES,
  getDashboardRoute,
} from './routeConfig.js'

export default function RootRedirect() {
  const {
    isAuthenticated,
    user,
  } = useAuth()

  const destination = isAuthenticated
    ? getDashboardRoute(user?.role_code)
    : ROUTES.LOGIN

  return (
    <Navigate
      to={destination}
      replace
    />
  )
}
