
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'

import { createRegionalApi } from '../src/api/regionalApi.js'

import {
  districtList,
  boundaryCollection,
  stationList,
  districtAvailability,
  districtOverview,
  apiResponse,
} from './fixtures/regionalFixtures.js'

function setup(data) {
  const calls = []

  const api = createRegionalApi(
    async (endpoint, options) => {
      calls.push({ endpoint, options })

      return apiResponse(data)
    },
  )

  return { api, calls }
}

describe('Regional API client', () => {
  test('requires a request function', () => {
    assert.throws(() => createRegionalApi(null))
  })

  test('exposes a frozen API object', () => {
    const { api } = setup(districtList())

    assert.equal(Object.isFrozen(api), true)
  })

  test('retrieves district catalogue', async () => {
    const data = districtList()
    const { api, calls } = setup(data)

    assert.equal(await api.listDistricts(), data)

    assert.equal(
      calls[0].endpoint,
      '/regional/districts',
    )

    assert.equal(calls[0].options.method, 'GET')
  })

  test('retrieves geographical boundaries', async () => {
    const data = boundaryCollection()
    const { api, calls } = setup(data)

    assert.equal(await api.getBoundaries(), data)

    assert.equal(
      calls[0].endpoint,
      '/regional/boundaries',
    )
  })

  test('retrieves district overview with exact query', async () => {
    const district = 'Bhadradri Kothagudem'
    const data = districtOverview(district)

    const { api, calls } = setup(data)

    assert.equal(
      await api.getOverview(district),
      data,
    )

    assert.equal(
      calls[0].endpoint,
      '/regional/overview',
    )

    assert.deepEqual(calls[0].options.query, {
      district_name: district,
    })
  })

  test('retrieves dataset availability', async () => {
    const data = districtAvailability()
    const { api, calls } = setup(data)

    assert.equal(
      await api.getAvailability('Hyderabad'),
      data,
    )

    assert.equal(
      calls[0].endpoint,
      '/regional/availability',
    )

    assert.deepEqual(calls[0].options.query, {
      district_name: 'Hyderabad',
    })
  })

  test('retrieves statewide stations', async () => {
    const data = stationList()
    const { api, calls } = setup(data)

    assert.equal(await api.getStations(), data)

    assert.equal(
      calls[0].endpoint,
      '/regional/stations',
    )

    assert.equal(calls[0].options.query, undefined)
  })

  test('retrieves district-specific stations', async () => {
    const data = stationList('Nirmal')
    const { api, calls } = setup(data)

    assert.equal(
      await api.getStations('Nirmal'),
      data,
    )

    assert.deepEqual(calls[0].options.query, {
      district_name: 'Nirmal',
    })
  })

  test('does not send invalid district input', async () => {
    const { api, calls } = setup(districtOverview())

    await assert.rejects(
      api.getOverview('../Hyderabad'),
      { code: 'INVALID_DISTRICT_NAME' },
    )

    assert.equal(calls.length, 0)
  })

  test('forwards cancellation signal', async () => {
    const { api, calls } = setup(districtList())
    const controller = new AbortController()

    await api.listDistricts({
      signal: controller.signal,
    })

    assert.equal(
      calls[0].options.signal,
      controller.signal,
    )
  })

  test('rejects cancelled response', async () => {
    const { api } = setup(districtList())
    const controller = new AbortController()

    controller.abort()

    await assert.rejects(
      api.listDistricts({
        signal: controller.signal,
      }),
      { code: 'REQUEST_CANCELLED' },
    )
  })

  test('rejects unexpected HTTP status', async () => {
    const api = createRegionalApi(async () => ({
      status: 201,
      data: districtList(),
    }))

    await assert.rejects(
      api.listDistricts(),
      { code: 'INVALID_API_RESPONSE' },
    )
  })

  test('rejects malformed API data', async () => {
    const { api } = setup({})

    await assert.rejects(
      api.listDistricts(),
      { code: 'INVALID_API_RESPONSE' },
    )
  })

  test('preserves authorization errors', async () => {
    const error = Object.assign(
      new Error('Forbidden'),
      { status: 403 },
    )

    const api = createRegionalApi(async () => {
      throw error
    })

    await assert.rejects(
      api.listDistricts(),
      received => received === error,
    )
  })

  test('preserves rate limit errors', async () => {
    const error = Object.assign(
      new Error('Rate limited'),
      { status: 429 },
    )

    const api = createRegionalApi(async () => {
      throw error
    })

    await assert.rejects(
      api.listDistricts(),
      received => received === error,
    )
  })
})
