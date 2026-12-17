
import { ApiError } from '../../utils/apiError.js'

import {
  validateFirstName,
  validateLastName,
} from './nameValidation.js'

import {
  validateEmail,
  validateRegistrationPassword,
} from './authFormValidation.js'

import {
  validateProfileData,
  USER_ROLES,
} from './sessionValidation.js'

function invalidRegistrationResponse() {
  return new ApiError(
    'The registration response is invalid.',
    {
      code: 'INVALID_API_RESPONSE',
    },
  )
}

function requireValid(result, code) {
  if (!result.valid) {
    throw new ApiError(result.message, {
      status: 400,
      code,
    })
  }
}

export function createRegistrationOperation(authApi) {
  if (
    !authApi ||
    typeof authApi.register !== 'function'
  ) {
    throw new Error(
      'A valid registration API is required',
    )
  }

  async function register(
    {
      first_name,
      last_name,
      email,
      password,
    },
    { signal } = {},
  ) {
    const firstNameResult =
      validateFirstName(first_name)

    const lastNameResult =
      validateLastName(last_name)

    const emailResult =
      validateEmail(email)

    const passwordResult =
      validateRegistrationPassword(password)

    requireValid(
      firstNameResult,
      'INVALID_FIRST_NAME',
    )

    requireValid(
      lastNameResult,
      'INVALID_LAST_NAME',
    )

    requireValid(
      emailResult,
      'INVALID_EMAIL',
    )

    requireValid(
      passwordResult,
      'INVALID_PASSWORD',
    )

    const response = await authApi.register(
      {
        first_name: firstNameResult.value,
        last_name: lastNameResult.value,
        email: emailResult.value,
        password,
      },
      { signal },
    )

    if (signal?.aborted) {
      throw new ApiError(
        'The request was cancelled.',
        {
          code: 'REQUEST_CANCELLED',
        },
      )
    }

    if (response?.status !== 201) {
      throw invalidRegistrationResponse()
    }

    const user =
      validateProfileData(response.data)

    if (
      user.role_code !== USER_ROLES.CITIZEN ||
      user.active !== true ||
      user.first_name !== firstNameResult.value ||
      user.last_name !== lastNameResult.value ||
      user.email !== emailResult.value
    ) {
      throw invalidRegistrationResponse()
    }

    return user
  }

  return Object.freeze({
    register,
  })
}
