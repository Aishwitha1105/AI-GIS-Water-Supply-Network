
import {
  useEffect,
  useRef,
  useState,
} from 'react'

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

import {
  validateFirstName,
  validateLastName,
} from '../features/auth/nameValidation.js'


import {
  AUTH_ERROR_CONTEXT,
  getAuthErrorMessage,
} from '../features/auth/authErrorMessages.js'


export default function RegisterPage({
  registrationOperation,
  onNavigateToLogin,
  onRegistrationSuccess,
}) {
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] =
    useState('')

  const [errors, setErrors] = useState({
    firstName: null,
    lastName: null,
    email: null,
    password: null,
    confirmation: null,
  })

  const [formError, setFormError] =
    useState(null)

  const [isSubmitting, setIsSubmitting] =
    useState(false)

  const submissionLock = useRef(false)
  const requestController = useRef(null)

  useEffect(() => {
    return () => {
      requestController.current?.abort()
      requestController.current = null
    }
  }, [])

  function handleFirstNameChange(event) {
    setFirstName(event.target.value)

    setErrors(current => ({
      ...current,
      firstName: null,
    }))

    setFormError(null)
  }

  function handleLastNameChange(event) {
    setLastName(event.target.value)

    setErrors(current => ({
      ...current,
      lastName: null,
    }))

    setFormError(null)
  }

  function handleEmailChange(event) {
    setEmail(event.target.value)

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
      confirmation: null,
    }))

    setFormError(null)
  }

  function handleConfirmationChange(event) {
    setConfirmation(event.target.value)

    setErrors(current => ({
      ...current,
      confirmation: null,
    }))

    setFormError(null)
  }

  async function handleSubmit(event) {
    event.preventDefault()

    if (submissionLock.current) {
      return
    }

    setFormError(null)

    const firstNameResult =
      validateFirstName(firstName)

    const lastNameResult =
      validateLastName(lastName)

    const emailResult =
      validateEmail(email)

    const passwordResult =
      validateRegistrationPassword(password)

    const confirmationResult =
      validatePasswordConfirmation(
        password,
        confirmation,
      )

    setErrors({
      firstName: firstNameResult.message,
      lastName: lastNameResult.message,
      email: emailResult.message,
      password: passwordResult.message,
      confirmation: confirmationResult.message,
    })

    const validationResults = [
      ['first_name', firstNameResult],
      ['last_name', lastNameResult],
      ['email', emailResult],
      ['password', passwordResult],
      ['confirmation', confirmationResult],
    ]

    const firstInvalidField =
      validationResults.find(
        ([, result]) => !result.valid,
      )

    if (firstInvalidField) {
      event.currentTarget.elements
        .namedItem(firstInvalidField[0])
        ?.focus()

      return
    }

    submissionLock.current = true

    const controller = new AbortController()

    requestController.current = controller

    setIsSubmitting(true)

    setFirstName(firstNameResult.value)
    setLastName(lastNameResult.value ?? '')
    setEmail(emailResult.value)

    try {
      const user =
        await registrationOperation.register(
          {
            first_name: firstNameResult.value,
            last_name: lastNameResult.value,
            email: emailResult.value,
            password,
          },
          {
            signal: controller.signal,
          },
        )

      if (
        controller.signal.aborted ||
        requestController.current !== controller
      ) {
        return
      }

      setPassword('')
      setConfirmation('')

      onRegistrationSuccess(user.email)
    } catch (error) {
      if (
        controller.signal.aborted ||
        requestController.current !== controller
      ) {
        return
      }

      const result = getAuthErrorMessage(
        error,
        AUTH_ERROR_CONTEXT.REGISTRATION,
      )

      if (!result.cancelled) {
        setFormError(result.message)
      }
    } finally {
      if (
        requestController.current === controller
      ) {
        requestController.current = null

        submissionLock.current = false

        setPassword('')
        setConfirmation('')
        setIsSubmitting(false)
      }
    }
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
            disabled={isSubmitting}
          >
            Sign in
          </button>
        </p>
      }
    >
      <form
        className="auth-form"
        onSubmit={handleSubmit}
        aria-busy={isSubmitting}
        noValidate
      >
        <AuthTextField
          id="register-first-name"
          name="first_name"
          label="First name"
          value={firstName}
          onChange={handleFirstNameChange}
          error={errors.firstName}
          placeholder="Enter your first name"
          autoComplete="given-name"
          inputMode="text"
          disabled={isSubmitting}
          required
        />

        <AuthTextField
          id="register-last-name"
          name="last_name"
          label="Last name (optional)"
          value={lastName}
          onChange={handleLastNameChange}
          error={errors.lastName}
          placeholder="Enter your last name"
          autoComplete="family-name"
          inputMode="text"
          disabled={isSubmitting}
        />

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
          disabled={isSubmitting}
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
          disabled={isSubmitting}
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
          disabled={isSubmitting}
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
          disabled={isSubmitting}
        >
          <span>
            {isSubmitting
              ? 'Creating account...'
              : 'Create account'}
          </span>

          {!isSubmitting && (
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
          )}
        </button>

        <div
          className="auth-form-status"
          role="status"
          aria-live="polite"
        >
          {isSubmitting
            ? 'Please wait while your account is created.'
            : null}
        </div>
      </form>
    </AuthLayout>
  )
}
