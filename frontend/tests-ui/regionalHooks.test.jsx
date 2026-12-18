
import {
  describe,
  test,
  expect,
  vi,
  beforeEach,
} from 'vitest'

import {
  renderHook,
  waitFor,
  act,
} from '@testing-library/react'

import { useAuth } from '../src/hooks/useAuth.js'

import {
  useRegionalData,
} from '../src/hooks/useRegionalData.js'

import {
  useDistrictOverview,
} from '../src/hooks/useDistrictOverview.js'

import {
  districtList,
  boundaryCollection,
  stationList,
  districtOverview,
  apiResponse,
} from '../tests/fixtures/regionalFixtures.js'

vi.mock('../src/hooks/useAuth.js', () => ({
  useAuth: vi.fn(),
}))

function deferred() {
  let resolve
  let reject

  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })

  return { promise, resolve, reject }
}

function successfulRequest(endpoint, options) {
  switch (endpoint) {
    case '/regional/districts':
      return apiResponse(districtList())

    case '/regional/boundaries':
      return apiResponse(boundaryCollection())

    case '/regional/stations':
      return apiResponse(stationList())

    case '/regional/overview':
      return apiResponse(
        districtOverview(options.query.district_name),
      )

    default:
      throw new Error('Unexpected test endpoint')
  }
}

let request
let auth

beforeEach(() => {
  request = vi.fn(async (endpoint, options) =>
    successfulRequest(endpoint, options),
  )

  auth = {
    isAuthenticated: true,
    user: {
      user_id: '1',
      role_code: 'admin',
    },
    request,
  }

  vi.mocked(useAuth).mockImplementation(() => auth)
})

describe('Regional data hooks', () => {
  for (const role of [
    'admin',
    'municipality_officer',
    'field_engineer',
  ]) {
    test(`allows ${role} to load regional data`, async () => {
      auth.user.role_code = role

      const { result } = renderHook(
        () => useRegionalData(),
      )

      await waitFor(() => {
        expect(result.current.status).toBe('success')
      })

      expect(request).toHaveBeenCalledTimes(3)

      expect(
        result.current.data.catalogue.count,
      ).toBe(2)
    })
  }

  test('does not request data for citizens', () => {
    auth.user.role_code = 'citizen'

    const { result } = renderHook(
      () => useRegionalData(),
    )

    expect(result.current.status).toBe('idle')
    expect(request).not.toHaveBeenCalled()
  })

  test('does not request data for guests', () => {
    auth.isAuthenticated = false
    auth.user = null

    const { result } = renderHook(
      () => useRegionalData(),
    )

    expect(result.current.status).toBe('idle')
    expect(request).not.toHaveBeenCalled()
  })

  test('rejects inconsistent geographical coverage', async () => {
    request.mockImplementation(async (endpoint, options) => {
      if (endpoint === '/regional/boundaries') {
        const data = boundaryCollection()

        data.missing_districts = ['Nirmal']

        return apiResponse(data)
      }

      return successfulRequest(endpoint, options)
    })

    const { result } = renderHook(
      () => useRegionalData(),
    )

    await waitFor(() => {
      expect(result.current.status).toBe('error')
    })

    expect(result.current.data).toBeNull()
  })

  test('handles service failure without exposing raw error', async () => {
    request.mockRejectedValue(
      new Error('Internal diagnostic details'),
    )

    const { result } = renderHook(
      () => useRegionalData(),
    )

    await waitFor(() => {
      expect(result.current.status).toBe('error')
    })

    expect(result.current.error).not.toContain(
      'Internal diagnostic details',
    )

    expect(result.current.data).toBeNull()
  })

  test('retries a failed regional request', async () => {
    request.mockRejectedValue(new Error('Failure'))

    const { result } = renderHook(
      () => useRegionalData(),
    )

    await waitFor(() => {
      expect(result.current.status).toBe('error')
    })

    request.mockImplementation(
      async (endpoint, options) =>
        successfulRequest(endpoint, options),
    )

    act(() => {
      result.current.retry()
    })

    await waitFor(() => {
      expect(result.current.status).toBe('success')
    })
  })

  test('cancels regional requests on unmount', () => {
    const pending = deferred()

    request.mockReturnValue(pending.promise)

    const { unmount } = renderHook(
      () => useRegionalData(),
    )

    const signals = request.mock.calls.map(
      call => call[1].signal,
    )

    expect(signals).toHaveLength(3)

    unmount()

    expect(
      signals.every(signal => signal.aborted),
    ).toBe(true)
  })

  test('cancels sibling requests when one request fails', async () => {
    const pending = deferred()

    request.mockImplementation(endpoint => {
      if (endpoint === '/regional/districts') {
        return Promise.reject(new Error('Failure'))
      }

      return pending.promise
    })

    const { result } = renderHook(
      () => useRegionalData(),
    )

    await waitFor(() => {
      expect(result.current.status).toBe('error')
    })

    expect(
      request.mock.calls.every(
        call => call[1].signal.aborted,
      ),
    ).toBe(true)
  })
})

describe('District overview hook', () => {
  test('remains idle without district selection', () => {
    const { result } = renderHook(
      () => useDistrictOverview(null),
    )

    expect(result.current.status).toBe('idle')
    expect(request).not.toHaveBeenCalled()
  })

  test('loads selected district', async () => {
    const { result } = renderHook(
      () => useDistrictOverview('Hyderabad'),
    )

    await waitFor(() => {
      expect(result.current.status).toBe('success')
    })

    expect(
      result.current.data.district.district_name,
    ).toBe('Hyderabad')
  })

  test('accepts district with missing boundary', async () => {
    const { result } = renderHook(
      () => useDistrictOverview('Bhadradri Kothagudem'),
    )

    await waitFor(() => {
      expect(result.current.status).toBe('success')
    })

    expect(
      result.current.data.district.has_boundary,
    ).toBe(false)

    expect(
      result.current.data.latest_climate_observation,
    ).toBeNull()
  })

  test('hides previous data immediately after selection changes', async () => {
    const observed = []
    const pending = deferred()

    const { result, rerender } = renderHook(
      ({ district }) => {
        const state = useDistrictOverview(district)

        observed.push({
          district,
          status: state.status,
          data: state.data,
        })

        return state
      },
      {
        initialProps: {
          district: 'Hyderabad',
        },
      },
    )

    await waitFor(() => {
      expect(result.current.status).toBe('success')
    })

    request.mockReturnValue(pending.promise)

    rerender({ district: 'Nirmal' })

    expect(result.current.status).toBe('loading')
    expect(result.current.data).toBeNull()

    const nirmalRenders = observed.filter(
      item => item.district === 'Nirmal',
    )

    expect(nirmalRenders.length).toBeGreaterThan(0)

    expect(
      nirmalRenders.every(item => item.data === null),
    ).toBe(true)
  })

  test('discards late response from previous district', async () => {
    const first = deferred()
    const second = deferred()

    request
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)

    const { result, rerender } = renderHook(
      ({ district }) => useDistrictOverview(district),
      {
        initialProps: {
          district: 'Hyderabad',
        },
      },
    )

    const firstSignal = request.mock.calls[0][1].signal

    rerender({ district: 'Nirmal' })

    expect(firstSignal.aborted).toBe(true)

    await act(async () => {
      second.resolve(
        apiResponse(districtOverview('Nirmal')),
      )
    })

    await waitFor(() => {
      expect(result.current.status).toBe('success')
    })

    await act(async () => {
      first.resolve(
        apiResponse(districtOverview('Hyderabad')),
      )
    })

    expect(
      result.current.data.district.district_name,
    ).toBe('Nirmal')
  })

  test('clears data when authorization is lost', async () => {
    const { result, rerender } = renderHook(
      () => useDistrictOverview('Hyderabad'),
    )

    await waitFor(() => {
      expect(result.current.status).toBe('success')
    })

    auth = {
      ...auth,
      isAuthenticated: false,
      user: null,
    }

    rerender()

    expect(result.current.status).toBe('idle')
    expect(result.current.data).toBeNull()
  })

  test('clears previous data when authenticated user changes', async () => {
    const { result, rerender } = renderHook(
      () => useDistrictOverview('Hyderabad'),
    )

    await waitFor(() => {
      expect(result.current.status).toBe('success')
    })

    const pending = deferred()

    request.mockReturnValue(pending.promise)

    auth = {
      ...auth,
      user: {
        user_id: '2',
        role_code: 'admin',
      },
    }

    rerender()

    expect(result.current.status).toBe('loading')
    expect(result.current.data).toBeNull()
  })

  test('handles cancellation without remaining in loading state', async () => {
    request.mockRejectedValue(
      Object.assign(new Error('Cancelled'), {
        code: 'REQUEST_CANCELLED',
      }),
    )

    const { result } = renderHook(
      () => useDistrictOverview('Hyderabad'),
    )

    await waitFor(() => {
      expect(result.current.status).toBe('error')
    })

    expect(result.current.data).toBeNull()
  })
})
