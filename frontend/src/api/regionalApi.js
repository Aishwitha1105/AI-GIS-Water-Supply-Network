
import {
  validateDistrictName,
  validateDistrictList,
  validateBoundaries,
  validateStations,
  validateAvailability,
  validateDistrictOverview,
} from '../features/regional/regionalValidation.js'

import { ApiError } from '../utils/apiError.js'

export function createRegionalApi(request) {
  if (typeof request !== 'function') {
    throw new Error(
      'An authenticated request function is required.',
    )
  }

  async function read(endpoint, { query, signal } = {}) {
    const response = await request(endpoint, {
      method: 'GET',
      query,
      signal,
    })

    if (signal?.aborted) {
      throw new ApiError(
        'The regional request was cancelled.',
        {
          code: 'REQUEST_CANCELLED',
        },
      )
    }

    if (!response || response.status !== 200) {
      throw new ApiError(
        'Unexpected regional response.',
        {
          code: 'INVALID_API_RESPONSE',
        },
      )
    }

    return response.data
  }

  async function listDistricts({ signal } = {}) {
    const data = await read('/regional/districts', {
      signal,
    })

    return validateDistrictList(data)
  }

  async function getBoundaries({ signal } = {}) {
    const data = await read('/regional/boundaries', {
      signal,
    })

    return validateBoundaries(data)
  }

  async function getOverview(
    districtName,
    { signal } = {},
  ) {
    const district = validateDistrictName(districtName)

    const data = await read('/regional/overview', {
      query: {
        district_name: district,
      },
      signal,
    })

    return validateDistrictOverview(data, district)
  }

  async function getAvailability(
    districtName,
    { signal } = {},
  ) {
    const district = validateDistrictName(districtName)

    const data = await read('/regional/availability', {
      query: {
        district_name: district,
      },
      signal,
    })

    return validateAvailability(data, district)
  }

  async function getStations(
    districtName = null,
    { signal } = {},
  ) {
    const district = districtName === null
      ? null
      : validateDistrictName(districtName)

    const data = await read('/regional/stations', {
      query: district === null
        ? undefined
        : { district_name: district },
      signal,
    })

    return validateStations(data, district)
  }

  return Object.freeze({
    listDistricts,
    getBoundaries,
    getOverview,
    getAvailability,
    getStations,
  })
}
