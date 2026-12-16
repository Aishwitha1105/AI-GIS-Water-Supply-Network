
import AuthLayout from '../layouts/AuthLayout.jsx'

import { useAuth } from '../hooks/useAuth.js'

const ROLE_LABELS = Object.freeze({
  admin: 'Administrator',
  municipality_officer: 'Municipality Officer',
  field_engineer: 'Field Engineer',
  citizen: 'Citizen',
})

function SuccessIcon() {
  return (
    <svg
      width="30"
      height="30"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12 3 3 5-6" />
    </svg>
  )
}

export default function SessionPage() {
  const {
    user,
    logout,
  } = useAuth()

  return (
    <AuthLayout
      title="Signed in successfully"
      description="Your account has been authenticated."
    >
      <div className="auth-session">
        <div className="auth-session-success">
          <SuccessIcon />

          <p>Authentication successful</p>
        </div>

        <div className="auth-session-details">
          <div className="auth-session-item">
            <p className="auth-session-label">
              Email address
            </p>

            <p className="auth-session-value">
              {user.email}
            </p>
          </div>

          <div className="auth-session-item">
            <p className="auth-session-label">
              Account role
            </p>

            <p className="auth-session-value">
              {ROLE_LABELS[user.role_code]}
            </p>
          </div>

          <div className="auth-session-item">
            <p className="auth-session-label">
              Account status
            </p>

            <p className="auth-session-active">
              <span
                className="auth-status-dot"
                aria-hidden="true"
              />
              Active
            </p>
          </div>
        </div>

        <p className="auth-form-status">
          Your role-based workspace is currently
          under development.
        </p>

        <button
          className="auth-submit-button"
          type="button"
          onClick={logout}
        >
          <span>Sign out</span>

          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M10 17l5-5-5-5" />
            <path d="M15 12H3" />
            <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
          </svg>
        </button>
      </div>
    </AuthLayout>
  )
}
