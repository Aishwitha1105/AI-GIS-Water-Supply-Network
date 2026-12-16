
import { ApiError } from '../../utils/apiError.js'
import { validateEmail } from './authFormValidation.js'

export const USER_ROLES = Object.freeze({
  ADMIN: 'admin',
  MUNICIPALITY_OFFICER: 'municipality_officer',
  FIELD_ENGINEER: 'field_engineer',
  CITIZEN: 'citizen',
})

const ALLOWED_ROLES = new Set(
  Object.values(USER_ROLES),
)

const MAX_USER_ID = 9223372036854775807n

const MAX_NAME_LENGTH = 100

const CONTROL_CHARACTERS = /\p{Cc}/u

const FORMAT_CHARACTERS = /\p{Cf}/u

const ALLOWED_JOINERS = new Set([
  '\u200C',
  '\u200D',
])

const NAME_CONTENT = /[\p{L}\p{N}]/u

function invalidSession() {
  return new ApiError(
    'The authentication response is invalid.',
    {
      code: 'INVALID_SESSION_RESPONSE',
    },
  )
}

function isRecord(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value)
  )
}

function isValidUserId(value) {
  return (
    typeof value === 'string' &&
    /^[1-9]\d{0,18}$/.test(value) &&
    value.trim() === value &&
    BigInt(value) <= MAX_USER_ID
  )
}

function isValidEmail(value) {
  const result = validateEmail(value)

  return (
    result.valid &&
    result.value === value
  )
}

function containsDisallowedFormatCharacter(value) {
  for (const character of value) {
    if (
      FORMAT_CHARACTERS.test(character) &&
      !ALLOWED_JOINERS.has(character)
    ) {
      return true
    }
  }

  return false
}

function isValidStoredName(value) {
  // Existing accounts may have nullable names.
  // Undefined values are not valid stored identities.

  if (value === null) {
    return true
  }

  if (typeof value !== 'string') {
    return false
  }

  // Reject malformed Unicode before normalization.

  if (!value.isWellFormed()) {
    return false
  }

  if (
    CONTROL_CHARACTERS.test(value) ||
    containsDisallowedFormatCharacter(value)
  ) {
    return false
  }

  // Authentication responses must already contain
  // normalized stored names. Do not repair them.

  if (
    value.length === 0 ||
    value.trim() !== value ||
    value.normalize('NFC') !== value
  ) {
    return false
  }

  if (Array.from(value).length > MAX_NAME_LENGTH) {
    return false
  }

  return NAME_CONTENT.test(value)
}

function isValidTimestamp(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
  ) {
    return false
  }

  const date = new Date(value)

  return (
    Number.isFinite(date.getTime()) &&
    date.toISOString() === value
  )
}

function isValidAccessToken(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 4096 &&
    value.trim() === value &&
    /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value)
  )
}

export function validatePublicUser(user) {
  if (!isRecord(user)) {
    throw invalidSession()
  }

  if (
    !isValidUserId(user.user_id) ||
    !Object.hasOwn(user, 'first_name') ||
    !Object.hasOwn(user, 'last_name') ||
    !isValidStoredName(user.first_name) ||
    !isValidStoredName(user.last_name) ||
    !isValidEmail(user.email) ||
    !ALLOWED_ROLES.has(user.role_code) ||
    user.active !== true ||
    !isValidTimestamp(user.created_at)
  ) {
    throw invalidSession()
  }

  return Object.freeze({
    user_id: user.user_id,
    first_name: user.first_name,
    last_name: user.last_name,
    email: user.email,
    role_code: user.role_code,
    active: user.active,
    created_at: user.created_at,
  })
}

export function validateLoginData(data) {
  if (!isRecord(data)) {
    throw invalidSession()
  }

  if (
    data.token_type !== 'Bearer' ||
    !isValidAccessToken(data.access_token)
  ) {
    throw invalidSession()
  }

  const user = validatePublicUser(data.user)

  return Object.freeze({
    accessToken: data.access_token,
    tokenType: 'Bearer',
    user,
  })
}

export function validateProfileData(data) {
  if (!isRecord(data)) {
    throw invalidSession()
  }

  return validatePublicUser(data.user)
}
