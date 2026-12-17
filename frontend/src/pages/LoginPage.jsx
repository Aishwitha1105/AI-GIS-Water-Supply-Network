import { useRef, useState } from 'react'

import AuthLayout from '../layouts/AuthLayout.jsx'

import AuthTextField from
  '../components/auth/AuthTextField.jsx'

import PasswordField from
  '../components/auth/PasswordField.jsx'

import { useAuth } from '../hooks/useAuth.js'

import {
  validateEmail,
  validateLoginPassword,
} from '../features/auth/authFormValidation.js'

import {
  AUTH_ERROR_CONTEXT,
  getAuthErrorMessage,
} from '../features/auth/authErrorMessages.js'

export default function LoginPage({
  onNavigateToRegister,
  registrationEmail = '',
  onClearRegistrationNotice,
}) {
  const {
    login,
    isAuthenticating,
  } = useAuth()
const [email, setEmail] =
  useState(registrationEmail)
  const [password, setPassword] = useState('')

  const [errors, setErrors] = useState({
    email: null,
    password: null,
  })

  const [formError, setFormError] =
    useState(null)

  const [isSubmitting, setIsSubmitting] =
    useState(false)

  const submissionLock = useRef(false)

  const busy =
    isSubmitting || isAuthenticating

  function handleEmailChange(event) {
  setEmail(event.target.value)

  onClearRegistrationNotice?.()

    setErrors(current => ({
      ...current,
      email: null,
    }))

    setFormError(null)
  }

  function handlePasswordChange(event) {
    setPassword(event.target.value)

    setErrors(current => ({
      ...current,
      password: null,
    }))

    setFormError(null)
  }

  async function handleSubmit(event) {
    event.preventDefault()

    if (submissionLock.current || busy) {
      return
    }

    setFormError(null)

    const emailResult = validateEmail(email)

    const passwordResult =
      validateLoginPassword(password)

    setErrors({
      email: emailResult.message,
      password: passwordResult.message,
    })

    if (!emailResult.valid) {
      event.currentTarget.elements
        .namedItem('email')
        ?.focus()

      return
    }

    if (!passwordResult.valid) {
      event.currentTarget.elements
        .namedItem('password')
        ?.focus()

      return
    }

   submissionLock.current = true

onClearRegistrationNotice?.()

setIsSubmitting(true)

    setEmail(emailResult.value)

    try {
      await login(
        emailResult.value,
        password,
      )
    } catch (error) {
      const result = getAuthErrorMessage(
        error,
        AUTH_ERROR_CONTEXT.LOGIN,
      )

      if (!result.cancelled) {
        setFormError(result.message)
      }
    } finally {
      setPassword('')

      submissionLock.current = false

      setIsSubmitting(false)
    }
  }

  return (
    <AuthLayout
  title="Welcome back"
  description="Access your water management workspace."
  footer={
    <p>
      New citizen?{' '}
      <button
        className="auth-form-link"
        type="button"
        onClick={onNavigateToRegister}
        disabled={busy}
      >
        Create an account
      </button>
    </p>
  }
>
      <form
        className="auth-form"
        onSubmit={handleSubmit}
        aria-busy={busy}
        noValidate
      >
        {registrationEmail && (
  <div
    className="auth-form-success"
    role="status"
    aria-live="polite"
  >
    Account created successfully.
    Please sign in to continue.
  </div>
)}
        <AuthTextField
          id="login-email"
          name="email"
          label="Email address"
          value={email}
          onChange={handleEmailChange}
          error={errors.email}
          placeholder="Enter your email address"
          autoComplete="username"
          inputMode="email"
          disabled={busy}
          required
        />

        <PasswordField
          id="login-password"
          name="password"
          label="Password"
          value={password}
          onChange={handlePasswordChange}
          error={errors.password}
          placeholder="Enter your password"
          autoComplete="current-password"
          disabled={busy}
          required
        />

        {formError && (
          <div
            className="auth-form-error"
            role="alert"
          >
            {formError}
          </div>
        )}

        <button
          className="auth-submit-button"
          type="submit"
          disabled={busy}
        >
<span>
  {busy ? 'Signing in...' : 'Sign in'}
</span>

{!busy && (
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
    <path d="M5 12h14" />
    <path d="m13 6 6 6-6 6" />
  </svg>
)}        </button>

        <div
          className="auth-form-status"
          role="status"
          aria-live="polite"
        >
          {busy
            ? 'Verifying your credentials...'
            : null}
        </div>
      </form>
    </AuthLayout>
  )
}