import { useState } from 'react'

import AuthLayout from '../layouts/AuthLayout.jsx'

import AuthTextField from
  '../components/auth/AuthTextField.jsx'

import PasswordField from
  '../components/auth/PasswordField.jsx'

import {
  validateEmail,
  validateRegistrationPassword,
  validatePasswordConfirmation,
} from '../features/auth/authFormValidation.js'

export default function RegisterPage({
  onNavigateToLogin,
}) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] =
    useState('')

  const [errors, setErrors] = useState({
    email: null,
    password: null,
    confirmation: null,
  })

  const [formStatus, setFormStatus] =
    useState(null)

  function handleEmailChange(event) {
    setEmail(event.target.value)

    setErrors(current => ({
      ...current,
      email: null,
    }))

    setFormStatus(null)
  }

  function handlePasswordChange(event) {
    setPassword(event.target.value)

    setErrors(current => ({
      ...current,
      password: null,
      confirmation: null,
    }))

    setFormStatus(null)
  }

  function handleConfirmationChange(event) {
    setConfirmation(event.target.value)

    setErrors(current => ({
      ...current,
      confirmation: null,
    }))

    setFormStatus(null)
  }

  function handleSubmit(event) {
    event.preventDefault()

    setFormStatus(null)

    const emailResult = validateEmail(email)

    const passwordResult =
      validateRegistrationPassword(password)

    const confirmationResult =
      validatePasswordConfirmation(
        password,
        confirmation,
      )

    setErrors({
      email: emailResult.message,
      password: passwordResult.message,
      confirmation: confirmationResult.message,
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

    if (!confirmationResult.valid) {
      event.currentTarget.elements
        .namedItem('confirmation')
        ?.focus()

      return
    }

    setEmail(emailResult.value)

    setPassword('')
    setConfirmation('')

    setFormStatus(
      'Validation successful. Account creation is not enabled yet.',
    )
  }

  return (
    <AuthLayout
      title="Create an account"
      description="Register as a citizen to get started."
      footer={
        <p>
          Already have an account?{' '}
          <button
            className="auth-form-link"
            type="button"
            onClick={onNavigateToLogin}
          >
            Sign in
          </button>
        </p>
      }
    >
      <form
        className="auth-form"
        onSubmit={handleSubmit}
        noValidate
      >
        <AuthTextField
          id="register-email"
          name="email"
          label="Email address"
          value={email}
          onChange={handleEmailChange}
          error={errors.email}
          placeholder="Enter your email address"
          autoComplete="username"
          inputMode="email"
          required
        />

        <PasswordField
          id="register-password"
          name="password"
          label="Password"
          value={password}
          onChange={handlePasswordChange}
          error={errors.password}
          placeholder="Create your password"
          autoComplete="new-password"
          hint="At least 15 characters, up to 72 UTF-8 bytes."
          required
        />

        <PasswordField
          id="register-confirmation"
          name="confirmation"
          label="Confirm password"
          value={confirmation}
          onChange={handleConfirmationChange}
          error={errors.confirmation}
          placeholder="Confirm your password"
          autoComplete="new-password"
          required
        />

        <button
          className="auth-submit-button"
          type="submit"
        >
          <span>Create account</span>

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
        </button>

        <div
          className="auth-form-status"
          role="status"
          aria-live="polite"
        >
          {formStatus}
        </div>
      </form>
    </AuthLayout>
  )
}