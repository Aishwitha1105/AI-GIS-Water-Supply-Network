
import { useState } from 'react'

import './AuthForm.css'

function LockIcon() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <rect
        x="5"
        y="10"
        width="14"
        height="11"
        rx="2"
      />

      <path d="M8 10V7a4 4 0 0 1 8 0v3" />

      <path d="M12 14v3" />
    </svg>
  )
}

function VisibilityIcon({ visible }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"
      />

      <circle
        cx="12"
        cy="12"
        r="3"
      />

      {visible && (
        <path d="M3 3l18 18" />
      )}
    </svg>
  )
}

export default function PasswordField({
  id,
  name,
  label = 'Password',
  value,
  onChange,
  error,
  hint,
  placeholder,
  autoComplete = 'current-password',
  disabled = false,
  required = false,
}) {
  const [visible, setVisible] = useState(false)

  const errorId = `${id}-error`
  const hintId = `${id}-hint`

  const describedBy = [
    hint ? hintId : null,
    error ? errorId : null,
  ].filter(Boolean).join(' ') || undefined

  return (
    <div className="auth-field">
      <label
        className="auth-field-label"
        htmlFor={id}
      >
        {label}
      </label>

      <div className="auth-input-wrapper auth-password-wrapper">
        <span className="auth-field-icon">
          <LockIcon />
        </span>

        <input
          className="auth-input auth-input-with-icon auth-password-input"
          id={id}
          name={name}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={onChange}
          placeholder={placeholder}
          autoComplete={autoComplete}
          autoCapitalize="none"
          spellCheck={false}
          disabled={disabled}
          required={required}
          aria-invalid={Boolean(error)}
          aria-describedby={describedBy}
        />

        <button
          className="auth-password-toggle"
          type="button"
          disabled={disabled}
          aria-label={
            visible
              ? `Hide ${label.toLowerCase()}`
              : `Show ${label.toLowerCase()}`
          }
          aria-controls={id}
          onClick={() => {
            setVisible(current => !current)
          }}
        >
          <VisibilityIcon visible={visible} />
        </button>
      </div>

      {hint && (
        <p
          className="auth-field-hint"
          id={hintId}
        >
          {hint}
        </p>
      )}

      {error && (
        <p
          className="auth-field-error"
          id={errorId}
        >
          {error}
        </p>
      )}
    </div>
  )
}
