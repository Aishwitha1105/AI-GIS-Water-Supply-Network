
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  NETWORK_LAYERS,
  validateNetworkId,
  validateNetworkList,
  validateNetworkOverview,
  validateNetworkMap,
  getAssetIdentifier,
} from '../src/features/network/networkValidation.js'

import {
  createNetworkApi,
} from '../src/api/networkApi.js'

const NETWORK_ID = 'test_network_v1'

const METADATA = {
  network_id: NETWORK_ID,
  is_synthetic: true,
  coordinate_system: 'Local Cartesian metres',
  srid: 0,
  coordinate_units: 'metres',
  geographic: false,
  live_monitoring: false,
}

const SPECIFICATIONS = {
  zones: ['zone_id', null, null],
  nodes: ['node_id', 'Point', 'stored_node'],
  pipes: ['pipe_id', 'LineString', 'stored_pipe'],
  pumps: [
    'pump_id',
    'LineString',
    'derived_straight_connection',
  ],
  tanks: [
    'tank_id',
    'Point',
    'associated_node',
  ],
  sources: [
    'source_id',
    'Point',
    'associated_reservoir',
  ],
  interzone_connections: [
    'connection_id',
    'LineString',
    'associated_pipe',
  ],
}

function listFixture() {
  return {
    count: 1,
    networks: [{ ...METADATA }],
  }
}

function overviewFixture() {
  return {
    network: { ...METADATA },
    counts: Object.fromEntries(
      NETWORK_LAYERS.map(name => [name, 1]),
    ),
    node_extent: {
      min_x: 0,
      min_y: 0,
      max_x: 100,
      max_y: 100,
    },
  }
}

function mapFixture() {
  const layers = {}

  for (const [name, specification] of
    Object.entries(SPECIFICATIONS)) {
    const [id, type, source] = specification

    const record = {
      [id]: `${name}_1`,
    }

    if (type === 'Point') {
      record.geometry = {
        type,
        coordinates: [10, 20],
      }
    }

    if (type === 'LineString') {
      record.geometry = {
        type,
        coordinates: [
          [0, 0],
          [10, 20],
        ],
      }
    }

    layers[name] = {
      count: 1,
      geometry_source: source,
      records: [record],
    }
  }

  return {
    network: { ...METADATA },
    layers,
  }
}

function invalidResponse(callback) {
  assert.throws(callback, {
    code: 'INVALID_API_RESPONSE',
  })
}

// Network identifiers

for (const id of [
  'network1',
  'custom_network_v1',
  'network-2',
  'network.v2',
  'A',
]) {
  test(`accepts network identifier ${id}`, () => {
    assert.equal(validateNetworkId(id), id)
  })
}

for (const id of [
  '',
  null,
  undefined,
  123,
  {},
  [],
  '../network',
  'network/overview',
  'network?query=1',
  'network#fragment',
  ' network',
  'network ',
  'network name',
  'https://example.com',
  'a'.repeat(129),
]) {
  test(`rejects network identifier ${String(id)}`, () => {
    assert.throws(
      () => validateNetworkId(id),
      { code: 'INVALID_NETWORK_ID' },
    )
  })
}

// Network list

test('accepts valid network list', () => {
  const data = listFixture()
  assert.equal(validateNetworkList(data), data)
})

test('accepts empty network list', () => {
  const data = {
    count: 0,
    networks: [],
  }

  assert.equal(validateNetworkList(data), data)
})

test('rejects incorrect network list count', () => {
  const data = listFixture()
  data.count = 2

  invalidResponse(() =>
    validateNetworkList(data),
  )
})

test('rejects duplicate network identifiers', () => {
  const data = listFixture()

  data.networks.push({
    ...data.networks[0],
  })

  data.count = 2

  invalidResponse(() =>
    validateNetworkList(data),
  )
})

test('rejects invalid synthetic flag', () => {
  const data = listFixture()
  data.networks[0].is_synthetic = 'true'

  invalidResponse(() =>
    validateNetworkList(data),
  )
})

// Network overview

test('accepts valid network overview', () => {
  const data = overviewFixture()

  assert.equal(
    validateNetworkOverview(data, NETWORK_ID),
    data,
  )
})

test('rejects overview for another network', () => {
  invalidResponse(() =>
    validateNetworkOverview(
      overviewFixture(),
      'another_network',
    ),
  )
})

for (const name of NETWORK_LAYERS) {
  test(`rejects negative ${name} count`, () => {
    const data = overviewFixture()
    data.counts[name] = -1

    invalidResponse(() =>
      validateNetworkOverview(data, NETWORK_ID),
    )
  })

  test(`rejects missing ${name} count`, () => {
    const data = overviewFixture()
    delete data.counts[name]

    invalidResponse(() =>
      validateNetworkOverview(data, NETWORK_ID),
    )
  })
}

test('rejects reversed coordinate extent', () => {
  const data = overviewFixture()
  data.node_extent.min_x = 200

  invalidResponse(() =>
    validateNetworkOverview(data, NETWORK_ID),
  )
})

test('rejects non-finite coordinate extent', () => {
  const data = overviewFixture()
  data.node_extent.max_y = Infinity

  invalidResponse(() =>
    validateNetworkOverview(data, NETWORK_ID),
  )
})

test('accepts empty node extent', () => {
  const data = overviewFixture()

  data.counts.nodes = 0
  data.node_extent = {
    min_x: null,
    min_y: null,
    max_x: null,
    max_y: null,
  }

  assert.equal(
    validateNetworkOverview(data, NETWORK_ID),
    data,
  )
})

test('rejects numeric extent for empty nodes', () => {
  const data = overviewFixture()
  data.counts.nodes = 0

  invalidResponse(() =>
    validateNetworkOverview(data, NETWORK_ID),
  )
})

// Research network metadata

for (const [key, value] of [
  ['is_synthetic', false],
  ['srid', 4326],
  ['coordinate_units', 'degrees'],
  ['coordinate_system', 'WGS84'],
  ['geographic', true],
  ['live_monitoring', true],
]) {
  test(`rejects unsupported metadata ${key}`, () => {
    const data = overviewFixture()
    data.network[key] = value

    invalidResponse(() =>
      validateNetworkOverview(data, NETWORK_ID),
    )
  })
}

// Network map

test('accepts valid map with all layers', () => {
  const data = mapFixture()

  assert.equal(
    validateNetworkMap(data, NETWORK_ID),
    data,
  )
})

test('rejects map for another network', () => {
  invalidResponse(() =>
    validateNetworkMap(
      mapFixture(),
      'another_network',
    ),
  )
})

for (const name of NETWORK_LAYERS) {
  test(`rejects missing map layer ${name}`, () => {
    const data = mapFixture()
    delete data.layers[name]

    invalidResponse(() =>
      validateNetworkMap(data, NETWORK_ID),
    )
  })

  test(`rejects inconsistent ${name} count`, () => {
    const data = mapFixture()
    data.layers[name].count = 2

    invalidResponse(() =>
      validateNetworkMap(data, NETWORK_ID),
    )
  })

  test(`rejects duplicate ${name} identifier`, () => {
    const data = mapFixture()
    const layer = data.layers[name]

    layer.records.push({
      ...layer.records[0],
    })

    layer.count = 2

    invalidResponse(() =>
      validateNetworkMap(data, NETWORK_ID),
    )
  })

  test(`rejects incorrect ${name} geometry source`, () => {
    const data = mapFixture()
    data.layers[name].geometry_source = 'unknown'

    invalidResponse(() =>
      validateNetworkMap(data, NETWORK_ID),
    )
  })

  test(`extracts ${name} asset identifier`, () => {
    const data = mapFixture()
    const record = data.layers[name].records[0]

    assert.equal(
      getAssetIdentifier(name, record),
      `${name}_1`,
    )
  })
}

for (const coordinates of [
  [],
  [10],
  [10, 20, 30],
  ['10', 20],
  [Infinity, 20],
  [10, NaN],
  null,
]) {
  test(`rejects invalid point ${String(coordinates)}`, () => {
    const data = mapFixture()

    data.layers.nodes.records[0]
      .geometry.coordinates = coordinates

    invalidResponse(() =>
      validateNetworkMap(data, NETWORK_ID),
    )
  })
}

test('rejects incorrect geometry type', () => {
  const data = mapFixture()

  data.layers.nodes.records[0].geometry.type =
    'Polygon'

  invalidResponse(() =>
    validateNetworkMap(data, NETWORK_ID),
  )
})

test('rejects line with fewer than two points', () => {
  const data = mapFixture()

  data.layers.pipes.records[0]
    .geometry.coordinates = [[0, 0]]

  invalidResponse(() =>
    validateNetworkMap(data, NETWORK_ID),
  )
})

test('rejects malformed line position', () => {
  const data = mapFixture()

  data.layers.pipes.records[0]
    .geometry.coordinates = [
      [0, 0],
      [10],
    ]

  invalidResponse(() =>
    validateNetworkMap(data, NETWORK_ID),
  )
})

test('accepts empty map layers', () => {
  const data = mapFixture()

  for (const layer of Object.values(data.layers)) {
    layer.records = []
    layer.count = 0
  }

  assert.equal(
    validateNetworkMap(data, NETWORK_ID),
    data,
  )
})

test('returns null for unknown asset layer', () => {
  assert.equal(
    getAssetIdentifier('unknown', {}),
    null,
  )
})

test('returns null for invalid asset record', () => {
  assert.equal(
    getAssetIdentifier('pipes', null),
    null,
  )
})

// Authenticated API service

test('requires authenticated request function', () => {
  assert.throws(() => createNetworkApi(null))
})

test('exposes immutable API methods', () => {
  const api = createNetworkApi(async () => {})

  assert.equal(Object.isFrozen(api), true)
})

test('requests network list using GET', async () => {
  const controller = new AbortController()
  const data = listFixture()

  const api = createNetworkApi(
    async (endpoint, options) => {
      assert.equal(endpoint, '/network')
      assert.equal(options.method, 'GET')
      assert.equal(options.signal, controller.signal)

      return { status: 200, data }
    },
  )

  assert.equal(
    await api.listNetworks({
      signal: controller.signal,
    }),
    data,
  )
})

test('requests correct overview endpoint', async () => {
  const data = overviewFixture()

  const api = createNetworkApi(
    async (endpoint, options) => {
      assert.equal(
        endpoint,
        `/network/${NETWORK_ID}/overview`,
      )

      assert.equal(options.method, 'GET')

      return { status: 200, data }
    },
  )

  assert.equal(
    await api.getOverview(NETWORK_ID),
    data,
  )
})

test('requests correct map endpoint', async () => {
  const data = mapFixture()

  const api = createNetworkApi(
    async (endpoint, options) => {
      assert.equal(
        endpoint,
        `/network/${NETWORK_ID}/map`,
      )

      assert.equal(options.method, 'GET')

      return { status: 200, data }
    },
  )

  assert.equal(
    await api.getMap(NETWORK_ID),
    data,
  )
})

test('rejects invalid identifier before request', async () => {
  let calls = 0

  const api = createNetworkApi(async () => {
    calls += 1
  })

  await assert.rejects(
    api.getMap('../network'),
    { code: 'INVALID_NETWORK_ID' },
  )

  assert.equal(calls, 0)
})

for (const status of [201, 204, 400, 500]) {
  test(`rejects unexpected response status ${status}`, async () => {
    const api = createNetworkApi(async () => ({
      status,
      data: listFixture(),
    }))

    await assert.rejects(
      api.listNetworks(),
      { code: 'INVALID_API_RESPONSE' },
    )
  })
}

test('rejects missing response', async () => {
  const api = createNetworkApi(async () => null)

  await assert.rejects(
    api.listNetworks(),
    { code: 'INVALID_API_RESPONSE' },
  )
})

test('rejects malformed successful response', async () => {
  const api = createNetworkApi(async () => ({
    status: 200,
    data: {},
  }))

  await assert.rejects(
    api.listNetworks(),
    { code: 'INVALID_API_RESPONSE' },
  )
})

test('rejects cancelled response', async () => {
  const controller = new AbortController()

  const api = createNetworkApi(async () => {
    controller.abort()

    return {
      status: 200,
      data: listFixture(),
    }
  })

  await assert.rejects(
    api.listNetworks({
      signal: controller.signal,
    }),
    { code: 'REQUEST_CANCELLED' },
  )
})

test('propagates authenticated request errors', async () => {
  const error = Object.assign(
    new Error('Forbidden'),
    { status: 403 },
  )

  const api = createNetworkApi(async () => {
    throw error
  })

  await assert.rejects(
    api.listNetworks(),
    received => received === error,
  )
})
