
import { ApiError } from '../../utils/apiError.js'

export const NETWORK_LAYERS = Object.freeze([
  'zones',
  'nodes',
  'pipes',
  'pumps',
  'tanks',
  'sources',
  'interzone_connections',
])

const LAYER_SPECIFICATIONS = Object.freeze({
  zones: {
    id: 'zone_id',
    geometry: null,
    source: null,
  },
  nodes: {
    id: 'node_id',
    geometry: 'Point',
    source: 'stored_node',
  },
  pipes: {
    id: 'pipe_id',
    geometry: 'LineString',
    source: 'stored_pipe',
  },
  pumps: {
    id: 'pump_id',
    geometry: 'LineString',
    source: 'derived_straight_connection',
  },
  tanks: {
    id: 'tank_id',
    geometry: 'Point',
    source: 'associated_node',
  },
  sources: {
    id: 'source_id',
    geometry: 'Point',
    source: 'associated_reservoir',
  },
  interzone_connections: {
    id: 'connection_id',
    geometry: 'LineString',
    source: 'associated_pipe',
  },
})

function invalidResponse() {
  throw new ApiError(
    'The server returned invalid network data.',
    {
      code: 'INVALID_API_RESPONSE',
    },
  )
}

function isObject(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value)
  )
}

function isCount(value) {
  return (
    Number.isSafeInteger(value) &&
    value >= 0
  )
}

function isIdentifier(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 128 &&
    value.trim() === value
  )
}

export function validateNetworkId(value) {
  if (
    !isIdentifier(value) ||
    !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(value)
  ) {
    throw new ApiError(
      'Invalid network identifier.',
      {
        code: 'INVALID_NETWORK_ID',
      },
    )
  }

  return value
}

function validateNetworkMetadata(
  network,
  expectedId,
) {
  if (
    !isObject(network) ||
    network.network_id !== expectedId ||
    network.is_synthetic !== true ||
    network.coordinate_system !==
      'Local Cartesian metres' ||
    network.srid !== 0 ||
    network.coordinate_units !== 'metres' ||
    network.geographic !== false ||
    network.live_monitoring !== false
  ) {
    invalidResponse()
  }

  return network
}

export function validateNetworkList(data) {
  if (
    !isObject(data) ||
    !Array.isArray(data.networks) ||
    !isCount(data.count) ||
    data.count !== data.networks.length
  ) {
    invalidResponse()
  }

  const identifiers = new Set()

  for (const network of data.networks) {
    if (
      !isObject(network) ||
      !isIdentifier(network.network_id) ||
      typeof network.coordinate_system !== 'string' ||
      typeof network.is_synthetic !== 'boolean' ||
      identifiers.has(network.network_id)
    ) {
      invalidResponse()
    }

    validateNetworkId(network.network_id)

    identifiers.add(network.network_id)
  }

  return data
}

export function validateNetworkOverview(
  data,
  expectedId,
) {
  if (
    !isObject(data) ||
    !isObject(data.counts) ||
    !isObject(data.node_extent)
  ) {
    invalidResponse()
  }

  validateNetworkMetadata(
    data.network,
    expectedId,
  )

  for (const layer of NETWORK_LAYERS) {
    if (!isCount(data.counts[layer])) {
      invalidResponse()
    }
  }

  const {
    min_x,
    min_y,
    max_x,
    max_y,
  } = data.node_extent

  const extent = [
    min_x,
    min_y,
    max_x,
    max_y,
  ]

  if (data.counts.nodes === 0) {
    if (!extent.every(value => value === null)) {
      invalidResponse()
    }
  } else if (
    !extent.every(Number.isFinite) ||
    min_x > max_x ||
    min_y > max_y
  ) {
    invalidResponse()
  }

  return data
}

function isPosition(value) {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1])
  )
}

function validateGeometry(
  geometry,
  expectedType,
) {
  if (
    !isObject(geometry) ||
    geometry.type !== expectedType
  ) {
    invalidResponse()
  }

  if (expectedType === 'Point') {
    if (!isPosition(geometry.coordinates)) {
      invalidResponse()
    }

    return
  }

  if (
    !Array.isArray(geometry.coordinates) ||
    geometry.coordinates.length < 2 ||
    !geometry.coordinates.every(isPosition)
  ) {
    invalidResponse()
  }
}

export function validateNetworkMap(
  data,
  expectedId,
) {
  if (
    !isObject(data) ||
    !isObject(data.layers)
  ) {
    invalidResponse()
  }

  validateNetworkMetadata(
    data.network,
    expectedId,
  )

  for (const name of NETWORK_LAYERS) {
    const layer = data.layers[name]
    const specification =
      LAYER_SPECIFICATIONS[name]

    if (
      !isObject(layer) ||
      !isCount(layer.count) ||
      !Array.isArray(layer.records) ||
      layer.records.length !== layer.count ||
      layer.geometry_source !==
        specification.source
    ) {
      invalidResponse()
    }

    const identifiers = new Set()

    for (const record of layer.records) {
      if (
        !isObject(record) ||
        !isIdentifier(record[specification.id]) ||
        identifiers.has(record[specification.id])
      ) {
        invalidResponse()
      }

      identifiers.add(
        record[specification.id],
      )

      if (specification.geometry !== null) {
        validateGeometry(
          record.geometry,
          specification.geometry,
        )
      }
    }
  }

  return data
}

export function getAssetIdentifier(
  layer,
  record,
) {
  if (
    !Object.hasOwn(
      LAYER_SPECIFICATIONS,
      layer,
    ) ||
    !isObject(record)
  ) {
    return null
  }

  return (
    record[LAYER_SPECIFICATIONS[layer].id] ??
    null
  )
}
