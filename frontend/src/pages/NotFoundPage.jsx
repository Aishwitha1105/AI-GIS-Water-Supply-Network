
import {
  Link,
} from 'react-router'

import AuthLayout from '../layouts/AuthLayout.jsx'

import {
  useAuth,
} from '../hooks/useAuth.js'

import {
  ROUTES,
  isKnownRole,
  getDashboardRoute,
} from '../routes/routeConfig.js'

import '../components/auth/AuthForm.css'

export default function NotFoundPage() {
  const {
    isAuthenticated,
    user,
  } = useAuth()

  const currentRole = user?.role_code

  const canReturnToDashboard =
    isAuthenticated &&
    isKnownRole(currentRole)

  let destination = ROUTES.LOGIN
  let actionLabel = 'Return to sign in'

  if (canReturnToDashboard) {
    destination = getDashboardRoute(currentRole)
    actionLabel = 'Return to workspace'
  } else if (isAuthenticated) {
    destination = ROUTES.UNAUTHORIZED
    actionLabel = 'Resolve access issue'
  }

  return (
    <AuthLayout
      title="Page not found"
      description="The requested page could not be found."
    >
      <div className="auth-session">
        <div
          className="route-status-icon route-status-icon-neutral"
          aria-hidden="true"
        >
          <svg
            width="48"
            height="48"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            focusable="false"
          >
            <path d="M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3z" />
            <path d="M9 3v15" />
            <path d="M15 6v15" />
          </svg>
        </div>

        <p className="route-status-code">
          {'404 \u2014 Not found'}
        </p>

        <p className="route-status-description">
          The page may have been moved, removed,
          or the address may be incorrect.
          Use the recovery option below to continue.
        </p>

        <Link
          className="auth-submit-button route-action-link"
          to={destination}
          replace
        >
          {actionLabel}
        </Link>
      </div>
    </AuthLayout>
  )
}
