
import {
  validateNetworkId,
  validateNetworkList,
  validateNetworkOverview,
  validateNetworkMap,
} from '../features/network/networkValidation.js'

import { ApiError } from '../utils/apiError.js'

export function createNetworkApi(request) {
  if (typeof request !== 'function') {
    throw new Error(
      'An authenticated request function is required.',
    )
  }

  async function read(endpoint, signal) {
    const response = await request(
      endpoint,
      {
        method: 'GET',
        signal,
      },
    )

    if (signal?.aborted) {
      throw new ApiError(
        'The network request was cancelled.',
        {
          code: 'REQUEST_CANCELLED',
        },
      )
    }

    if (
      !response ||
      response.status !== 200
    ) {
      throw new ApiError(
        'Unexpected network response.',
        {
          code: 'INVALID_API_RESPONSE',
        },
      )
    }

    return response.data
  }

  async function listNetworks(
    { signal } = {},
  ) {
    const data = await read(
      '/network',
      signal,
    )

    return validateNetworkList(data)
  }

  async function getOverview(
    networkId,
    { signal } = {},
  ) {
    const id = validateNetworkId(networkId)

    const data = await read(
      `/network/${id}/overview`,
      signal,
    )

    return validateNetworkOverview(
      data,
      id,
    )
  }

  async function getMap(
    networkId,
    { signal } = {},
  ) {
    const id = validateNetworkId(networkId)

    const data = await read(
      `/network/${id}/map`,
      signal,
    )

    return validateNetworkMap(
      data,
      id,
    )
  }

  return Object.freeze({
    listNetworks,
    getOverview,
    getMap,
  })
}
