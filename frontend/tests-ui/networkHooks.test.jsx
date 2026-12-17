
import {
  describe,
  it,
  expect,
  vi,
} from 'vitest'

import {
  renderHook,
  waitFor,
  act,
} from '@testing-library/react'

import {
  AuthContext,
} from '../src/context/AuthContext.js'

import {
  useNetworkOverview,
  getNetworkErrorMessage,
} from '../src/hooks/useNetworkOverview.js'

import {
  useNetworkMap,
} from '../src/hooks/useNetworkMap.js'

import {
  NETWORK_LAYERS,
} from '../src/features/network/networkValidation.js'

const ID = 'test_network_v1'

function metadata(id = ID) {
  return {
    network_id: id,
    is_synthetic: true,
    coordinate_system: 'Local Cartesian metres',
    srid: 0,
    coordinate_units: 'metres',
    geographic: false,
    live_monitoring: false,
  }
}

function list(ids = [ID]) {
  return {
    count: ids.length,
    networks: ids.map(metadata),
  }
}

function overview(id = ID) {
  return {
    network: metadata(id),
    counts: Object.fromEntries(
      NETWORK_LAYERS.map(name => [name, 0]),
    ),
    node_extent: {
      min_x: null,
      min_y: null,
      max_x: null,
      max_y: null,
    },
  }
}

function map(id = ID) {
  const sources = {
    zones: null,
    nodes: 'stored_node',
    pipes: 'stored_pipe',
    pumps: 'derived_straight_connection',
    tanks: 'associated_node',
    sources: 'associated_reservoir',
    interzone_connections: 'associated_pipe',
  }

  return {
    network: metadata(id),
    layers: Object.fromEntries(
      NETWORK_LAYERS.map(name => [
        name,
        {
          count: 0,
          records: [],
          geometry_source: sources[name],
        },
      ]),
    ),
  }
}

function response(data) {
  return {
    status: 200,
    data,
  }
}

function deferred() {
  let resolve
  let reject

  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })

  return { promise, resolve, reject }
}

function createWrapper(
  request,
  role = 'admin',
  authenticated = true,
) {
  const context = {
    request,
    isAuthenticated: authenticated,
    user: {
      user_id: '1',
      role_code: role,
    },
  }

  function Wrapper({ children }) {
    return (
      <AuthContext.Provider value={context}>
        {children}
      </AuthContext.Provider>
    )
  }

  return Wrapper
}

describe('GIS network overview lifecycle', () => {
  for (const role of [
    'admin',
    'municipality_officer',
    'field_engineer',
  ]) {
    it(`loads network overview for ${role}`, async () => {
      const request = vi.fn()
        .mockResolvedValueOnce(response(list()))
        .mockResolvedValueOnce(response(overview()))

      const { result } = renderHook(
        () => useNetworkOverview(),
        {
          wrapper: createWrapper(request, role),
        },
      )

      await waitFor(() =>
        expect(result.current.status).toBe('success'),
      )

      expect(result.current.networkId).toBe(ID)
      expect(result.current.overview).toEqual(overview())
      expect(request).toHaveBeenCalledTimes(2)
    })
  }

  for (const role of [
    'citizen',
    'unknown',
    null,
  ]) {
    it(`does not request data for ${role}`, () => {
      const request = vi.fn()

      const { result } = renderHook(
        () => useNetworkOverview(),
        {
          wrapper: createWrapper(request, role),
        },
      )

      expect(result.current.status).toBe('idle')
      expect(request).not.toHaveBeenCalled()
    })
  }

  it('does not request data for unauthenticated users', () => {
    const request = vi.fn()

    const { result } = renderHook(
      () => useNetworkOverview(),
      {
        wrapper: createWrapper(
          request,
          'admin',
          false,
        ),
      },
    )

    expect(result.current.status).toBe('idle')
    expect(request).not.toHaveBeenCalled()
  })

  it('exposes loading state while request is pending', () => {
    const pending = deferred()

    const request = vi.fn()
      .mockReturnValue(pending.promise)

    const { result } = renderHook(
      () => useNetworkOverview(),
      { wrapper: createWrapper(request) },
    )

    expect(result.current.status).toBe('loading')
    expect(result.current.overview).toBeNull()
  })

  it('handles an empty network list', async () => {
    const request = vi.fn()
      .mockResolvedValue(response(list([])))

    const { result } = renderHook(
      () => useNetworkOverview(),
      { wrapper: createWrapper(request) },
    )

    await waitFor(() =>
      expect(result.current.status).toBe('empty'),
    )

    expect(request).toHaveBeenCalledTimes(1)
  })

  it('excludes incompatible geographic networks', async () => {
    const data = list()

    data.networks[0].coordinate_system = 'WGS84'
    data.networks[0].is_synthetic = false

    const request = vi.fn()
      .mockResolvedValue(response(data))

    const { result } = renderHook(
      () => useNetworkOverview(),
      { wrapper: createWrapper(request) },
    )

    await waitFor(() =>
      expect(result.current.status).toBe('empty'),
    )

    expect(request).toHaveBeenCalledTimes(1)
  })

  it('loads explicitly selected network', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(
        response(list([ID, 'second_network'])),
      )
      .mockResolvedValueOnce(
        response(overview('second_network')),
      )

    const { result } = renderHook(
      () => useNetworkOverview('second_network'),
      { wrapper: createWrapper(request) },
    )

    await waitFor(() =>
      expect(result.current.status).toBe('success'),
    )

    expect(result.current.networkId)
      .toBe('second_network')

    expect(request.mock.calls[1][0])
      .toBe('/network/second_network/overview')
  })

  it('handles unavailable selected network', async () => {
    const request = vi.fn()
      .mockResolvedValue(response(list()))

    const { result } = renderHook(
      () => useNetworkOverview('missing_network'),
      { wrapper: createWrapper(request) },
    )

    await waitFor(() =>
      expect(result.current.status).toBe('error'),
    )

    expect(result.current.error)
      .toBe('The selected network is unavailable.')

    expect(request).toHaveBeenCalledTimes(1)
  })

  it('handles invalid API response', async () => {
    const request = vi.fn()
      .mockResolvedValue(response({}))

    const { result } = renderHook(
      () => useNetworkOverview(),
      { wrapper: createWrapper(request) },
    )

    await waitFor(() =>
      expect(result.current.status).toBe('error'),
    )

    expect(result.current.overview).toBeNull()
    expect(result.current.error).toBe(
      'The server returned unexpected network data.',
    )
  })

  it('retries after a failed request', async () => {
    const request = vi.fn()
      .mockRejectedValueOnce({
        code: 'NETWORK_ERROR',
      })
      .mockResolvedValueOnce(response(list()))
      .mockResolvedValueOnce(response(overview()))

    const { result } = renderHook(
      () => useNetworkOverview(),
      { wrapper: createWrapper(request) },
    )

    await waitFor(() =>
      expect(result.current.status).toBe('error'),
    )

    act(() => result.current.retry())

    await waitFor(() =>
      expect(result.current.status).toBe('success'),
    )

    expect(request).toHaveBeenCalledTimes(3)
  })

  it('cancels pending request on unmount', async () => {
    const pending = deferred()

    const request = vi.fn()
      .mockReturnValue(pending.promise)

    const { unmount } = renderHook(
      () => useNetworkOverview(),
      { wrapper: createWrapper(request) },
    )

    const signal = request.mock.calls[0][1].signal

    unmount()

    expect(signal.aborted).toBe(true)

    await act(async () => {
      pending.resolve(response(list()))
    })

    expect(request).toHaveBeenCalledTimes(1)
  })
})

describe('GIS network map lifecycle', () => {
  it('loads validated network map', async () => {
    const request = vi.fn()
      .mockResolvedValue(response(map()))

    const { result } = renderHook(
      () => useNetworkMap(ID),
      { wrapper: createWrapper(request) },
    )

    await waitFor(() =>
      expect(result.current.status).toBe('success'),
    )

    expect(result.current.map).toEqual(map())
    expect(request.mock.calls[0][0])
      .toBe(`/network/${ID}/map`)
  })

  it('does not load without a selected network', () => {
    const request = vi.fn()

    const { result } = renderHook(
      () => useNetworkMap(null),
      { wrapper: createWrapper(request) },
    )

    expect(result.current.status).toBe('idle')
    expect(request).not.toHaveBeenCalled()
  })

  it('does not expose network map to citizens', () => {
    const request = vi.fn()

    const { result } = renderHook(
      () => useNetworkMap(ID),
      {
        wrapper: createWrapper(request, 'citizen'),
      },
    )

    expect(result.current.status).toBe('idle')
    expect(result.current.map).toBeNull()
    expect(request).not.toHaveBeenCalled()
  })

  it('handles forbidden network map request', async () => {
    const request = vi.fn()
      .mockRejectedValue({ status: 403 })

    const { result } = renderHook(
      () => useNetworkMap(ID),
      { wrapper: createWrapper(request) },
    )

    await waitFor(() =>
      expect(result.current.status).toBe('error'),
    )

    expect(result.current.map).toBeNull()

    expect(result.current.error).toBe(
      'You do not have permission to access network data.',
    )
  })

  it('rejects map for an unexpected network', async () => {
    const request = vi.fn()
      .mockResolvedValue(
        response(map('different_network')),
      )

    const { result } = renderHook(
      () => useNetworkMap(ID),
      { wrapper: createWrapper(request) },
    )

    await waitFor(() =>
      expect(result.current.status).toBe('error'),
    )

    expect(result.current.map).toBeNull()
  })

  it('retries a failed map request', async () => {
    const request = vi.fn()
      .mockRejectedValueOnce({
        code: 'REQUEST_TIMEOUT',
      })
      .mockResolvedValueOnce(response(map()))

    const { result } = renderHook(
      () => useNetworkMap(ID),
      { wrapper: createWrapper(request) },
    )

    await waitFor(() =>
      expect(result.current.status).toBe('error'),
    )

    act(() => result.current.retry())

    await waitFor(() =>
      expect(result.current.status).toBe('success'),
    )

    expect(request).toHaveBeenCalledTimes(2)
  })

  it('ignores stale map after network selection changes', async () => {
    const first = deferred()
    const second = deferred()

    const request = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)

    const { result, rerender } = renderHook(
      ({ id }) => useNetworkMap(id),
      {
        initialProps: { id: ID },
        wrapper: createWrapper(request),
      },
    )

    const firstSignal =
      request.mock.calls[0][1].signal

    rerender({ id: 'second_network' })

    expect(firstSignal.aborted).toBe(true)

    await act(async () => {
      second.resolve(
        response(map('second_network')),
      )
    })

    await waitFor(() =>
      expect(result.current.status).toBe('success'),
    )

    await act(async () => {
      first.resolve(response(map()))
    })

    expect(result.current.map.network.network_id)
      .toBe('second_network')
  })

  it('cancels pending map request on unmount', async () => {
    const pending = deferred()

    const request = vi.fn()
      .mockReturnValue(pending.promise)

    const { unmount } = renderHook(
      () => useNetworkMap(ID),
      { wrapper: createWrapper(request) },
    )

    const signal = request.mock.calls[0][1].signal

    unmount()

    expect(signal.aborted).toBe(true)

    await act(async () => {
      pending.resolve(response(map()))
    })
  })
})

describe('GIS error messages', () => {
  for (const [error, message] of [
    [
      { status: 403 },
      'You do not have permission to access network data.',
    ],
    [
      { status: 404 },
      'The requested network could not be found.',
    ],
    [
      { status: 429 },
      'Too many requests. Please try again later.',
    ],
    [
      { code: 'NETWORK_ERROR' },
      'Unable to connect to the network service.',
    ],
    [
      { code: 'REQUEST_TIMEOUT' },
      'The network request timed out. Please try again.',
    ],
    [
      { code: 'INVALID_API_RESPONSE' },
      'The server returned unexpected network data.',
    ],
    [
      { code: 'UNSUPPORTED_COORDINATE_SYSTEM' },
      'This network coordinate system is not supported.',
    ],
    [
      new Error('Internal database information'),
      'Unable to load network data. Please try again.',
    ],
  ]) {
    it(`returns safe message: ${message}`, () => {
      expect(getNetworkErrorMessage(error))
        .toBe(message)
    })
  }
})
