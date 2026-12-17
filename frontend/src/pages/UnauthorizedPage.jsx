
import {
  Link,
  useNavigate,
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

export default function UnauthorizedPage() {
  const navigate = useNavigate()

  const {
    isAuthenticated,
    user,
    logout,
  } = useAuth()

  const currentRole = user?.role_code

  const canReturnToDashboard =
    isAuthenticated &&
    isKnownRole(currentRole)

  function handleSignOut() {
    logout()

    navigate(ROUTES.LOGIN, {
      replace: true,
    })
  }

  return (
    <AuthLayout
      title="Access denied"
      description="You do not have permission to access this page."
    >
      <div className="auth-session">
        <div
          className="route-status-icon"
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
            <path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11z" />
            <path d="M12 8v5" />
            <path d="M12 16h.01" />
          </svg>
        </div>

        <p className="route-status-code">
          {'403 \u2014 Forbidden'}
        </p>

        <p className="route-status-description">
          Your account does not have the required
          permissions for this workspace.
          Please return to your authorized dashboard
          or contact the system administrator.
        </p>

        {canReturnToDashboard ? (
          <Link
            className="auth-submit-button route-action-link"
            to={getDashboardRoute(currentRole)}
            replace
          >
            Return to dashboard
          </Link>
        ) : !isAuthenticated ? (
          <Link
            className="auth-submit-button route-action-link"
            to={ROUTES.LOGIN}
            replace
          >
            Return to sign in
          </Link>
        ) : null}

        {isAuthenticated && (
          <button
            className="route-secondary-button"
            type="button"
            onClick={handleSignOut}
          >
            Sign out
          </button>
        )}
      </div>
    </AuthLayout>
  )
}
