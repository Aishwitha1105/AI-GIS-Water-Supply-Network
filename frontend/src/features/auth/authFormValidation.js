import isEmail from 'validator/lib/isEmail.js'
export const AUTH_FORM_LIMITS = Object.freeze({
  EMAIL_MAX_LENGTH: 254,
  EMAIL_LOCAL_MAX_LENGTH: 64,
  PASSWORD_MAX_BYTES: 72,
  REGISTRATION_PASSWORD_MIN_LENGTH: 15,
})

export const AUTH_FORM_ERROR_CODES = Object.freeze({
  EMAIL_REQUIRED: 'EMAIL_REQUIRED',
  EMAIL_INVALID: 'EMAIL_INVALID',
  EMAIL_TOO_LONG: 'EMAIL_TOO_LONG',
  PASSWORD_REQUIRED: 'PASSWORD_REQUIRED',
  PASSWORD_INVALID: 'PASSWORD_INVALID',
  PASSWORD_TOO_LONG: 'PASSWORD_TOO_LONG',
  PASSWORD_TOO_SHORT: 'PASSWORD_TOO_SHORT',
  PASSWORD_WHITESPACE_ONLY: 'PASSWORD_WHITESPACE_ONLY',
  PASSWORD_CONFIRMATION_REQUIRED:
    'PASSWORD_CONFIRMATION_REQUIRED',
  PASSWORD_CONFIRMATION_INVALID:
    'PASSWORD_CONFIRMATION_INVALID',
  PASSWORD_CONFIRMATION_MISMATCH:
    'PASSWORD_CONFIRMATION_MISMATCH',
})

function containsPasswordControlCharacters(value) {
  for (const character of value) {
    const code = character.codePointAt(0)

    if (code <= 31 || code === 127) {
      return true
    }
  }

  return false
}

function invalidEmail(code, message) {
  return Object.freeze({
    valid: false,
    value: null,
    code,
    message,
  })
}

function validEmail(value) {
  return Object.freeze({
    valid: true,
    value,
    code: null,
    message: null,
  })
}


export function validateEmail(value) {
  if (
    value === undefined ||
    value === null ||
    value === ''
  ) {
    return invalidEmail(
      AUTH_FORM_ERROR_CODES.EMAIL_REQUIRED,
      'Enter your email address.',
    )
  }

  if (typeof value !== 'string') {
    return invalidEmail(
      AUTH_FORM_ERROR_CODES.EMAIL_INVALID,
      'Enter a valid email address.',
    )
  }

  const email = value
    .trim()
    .toLowerCase()

  if (email.length === 0) {
    return invalidEmail(
      AUTH_FORM_ERROR_CODES.EMAIL_REQUIRED,
      'Enter your email address.',
    )
  }

  if (
    email.length >
    AUTH_FORM_LIMITS.EMAIL_MAX_LENGTH
  ) {
    return invalidEmail(
      AUTH_FORM_ERROR_CODES.EMAIL_TOO_LONG,
      'Email must not exceed 254 characters.',
    )
  }

  if (
    !isEmail(email, {
      allow_utf8_local_part: false,
      require_tld: true,
    })
  ) {
    return invalidEmail(
      AUTH_FORM_ERROR_CODES.EMAIL_INVALID,
      'Enter a valid email address.',
    )
  }

  return validEmail(email)
}


function invalidPassword(code, message) {
  return Object.freeze({
    valid: false,
    code,
    message,
  })
}

function validPassword() {
  return Object.freeze({
    valid: true,
    code: null,
    message: null,
  })
}

function getPasswordByteLength(password) {
  return new TextEncoder().encode(password).length
}

export function validateLoginPassword(password) {
  if (
    password === undefined ||
    password === null ||
    password === ''
  ) {
    return invalidPassword(
      AUTH_FORM_ERROR_CODES.PASSWORD_REQUIRED,
      'Enter your password.',
    )
  }

  if (typeof password !== 'string') {
    return invalidPassword(
      AUTH_FORM_ERROR_CODES.PASSWORD_INVALID,
      'Enter a valid password.',
    )
  }

if (containsPasswordControlCharacters(password)) {
      return invalidPassword(
      AUTH_FORM_ERROR_CODES.PASSWORD_INVALID,
      'Password must not contain control characters.',
    )
  }

  if (
    getPasswordByteLength(password) >
    AUTH_FORM_LIMITS.PASSWORD_MAX_BYTES
  ) {
    return invalidPassword(
      AUTH_FORM_ERROR_CODES.PASSWORD_TOO_LONG,
      'Password must not exceed 72 UTF-8 bytes.',
    )
  }

  return validPassword()
}

export function validateRegistrationPassword(password) {
  const basicResult = validateLoginPassword(password)

  if (!basicResult.valid) {
    return basicResult
  }

  if (password.trim().length === 0) {
    return invalidPassword(
      AUTH_FORM_ERROR_CODES.PASSWORD_WHITESPACE_ONLY,
      'Password must not contain only whitespace.',
    )
  }

  if (
    Array.from(password).length <
    AUTH_FORM_LIMITS.REGISTRATION_PASSWORD_MIN_LENGTH
  ) {
    return invalidPassword(
      AUTH_FORM_ERROR_CODES.PASSWORD_TOO_SHORT,
      'Password must contain at least 15 characters.',
    )
  }

  return validPassword()
}

export function validatePasswordConfirmation(
  password,
  confirmation,
) {
  if (
    confirmation === undefined ||
    confirmation === null ||
    confirmation === ''
  ) {
    return invalidPassword(
      AUTH_FORM_ERROR_CODES.PASSWORD_CONFIRMATION_REQUIRED,
      'Confirm your password.',
    )
  }

  if (
    typeof password !== 'string' ||
    typeof confirmation !== 'string'
  ) {
    return invalidPassword(
      AUTH_FORM_ERROR_CODES.PASSWORD_CONFIRMATION_INVALID,
      'Enter a valid password confirmation.',
    )
  }

  if (password !== confirmation) {
    return invalidPassword(
      AUTH_FORM_ERROR_CODES.PASSWORD_CONFIRMATION_MISMATCH,
      'Passwords do not match.',
    )
  }

  return validPassword()
}
