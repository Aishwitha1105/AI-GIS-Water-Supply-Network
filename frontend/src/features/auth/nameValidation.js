
export const MAX_NAME_LENGTH = 100

const CONTROL_CHARACTERS = /\p{Cc}/u

const FORMAT_CHARACTERS = /\p{Cf}/u

const ALLOWED_JOINERS = new Set([
  '\u200C',
  '\u200D',
])

const NAME_CONTENT = /[\p{L}\p{N}]/u

export const NAME_ERROR_CODES = Object.freeze({
  INVALID_FIRST_NAME: 'INVALID_FIRST_NAME',
  INVALID_LAST_NAME: 'INVALID_LAST_NAME',
})

function invalidName(code, message) {
  return Object.freeze({
    valid: false,
    value: null,
    code,
    message,
  })
}

function validName(value) {
  return Object.freeze({
    valid: true,
    value,
    code: null,
    message: null,
  })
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

function validateName(
  value,
  {
    required,
    label,
    errorCode,
  },
) {
  function invalid(message) {
    return invalidName(errorCode, message)
  }

  if (value === undefined || value === null) {
    if (required) {
      return invalid(`${label} is required.`)
    }

    return validName(null)
  }

  if (typeof value !== 'string') {
    return invalid(`${label} must be a string.`)
  }

  if (!value.isWellFormed()) {
    return invalid(
      `${label} contains invalid Unicode characters.`,
    )
  }

  if (CONTROL_CHARACTERS.test(value)) {
    return invalid(
      `${label} must not contain control characters.`,
    )
  }

  if (containsDisallowedFormatCharacter(value)) {
    return invalid(
      `${label} contains unsupported formatting characters.`,
    )
  }

  const normalized = value
    .normalize('NFC')
    .trim()

  if (normalized.length === 0) {
    if (required) {
      return invalid(`${label} is required.`)
    }

    return validName(null)
  }

  const characterCount =
    Array.from(normalized).length

  if (characterCount > MAX_NAME_LENGTH) {
    return invalid(
      `${label} must not exceed ${MAX_NAME_LENGTH} characters.`,
    )
  }

  if (!NAME_CONTENT.test(normalized)) {
    return invalid(
      `${label} must contain at least one letter or number.`,
    )
  }

  return validName(normalized)
}

export function validateFirstName(value) {
  return validateName(value, {
    required: true,
    label: 'First name',
    errorCode: NAME_ERROR_CODES.INVALID_FIRST_NAME,
  })
}

export function validateLastName(value) {
  return validateName(value, {
    required: false,
    label: 'Last name',
    errorCode: NAME_ERROR_CODES.INVALID_LAST_NAME,
  })
}
