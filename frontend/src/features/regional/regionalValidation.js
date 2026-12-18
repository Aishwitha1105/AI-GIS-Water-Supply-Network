
import { ApiError } from '../../utils/apiError.js'

function invalid(message) {
  throw new ApiError(message, {
    code: 'INVALID_API_RESPONSE',
  })
}

function isObject(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value)
  )
}

function isCount(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function isText(value) {
  return (
    typeof value === 'string' &&
    value.trim().length > 0
  )
}

function isDistrictName(value) {
  return (
    typeof value === 'string' &&
    value.length <= 100 &&
    /^[A-Za-z]+(?:[ -][A-Za-z]+)*$/.test(value)
  )
}

export function validateDistrictName(value) {
  if (!isDistrictName(value)) {
    throw new ApiError('Invalid district name.', {
      code: 'INVALID_DISTRICT_NAME',
    })
  }

  return value
}

function validateMetadata(metadata) {
  if (
    !isObject(metadata) ||
    metadata.region !== 'Telangana' ||
    metadata.country !== 'India' ||
    metadata.coordinate_system !== 'WGS 84' ||
    metadata.srid !== 4326 ||
    metadata.geographic !== true ||
    metadata.live_monitoring !== false ||
    metadata.data_mode !== 'HISTORICAL_REGIONAL_DATA'
  ) {
    invalid('Invalid regional metadata.')
  }
}

function validateEnvelope(data) {
  if (!isObject(data)) {
    invalid('Invalid regional response.')
  }

  validateMetadata(data.metadata)
}

function validateUnique(values, message) {
  if (new Set(values).size !== values.length) {
    invalid(message)
  }
}

export function isValidPosition(position) {
  return (
    Array.isArray(position) &&
    position.length === 2 &&
    position.every(Number.isFinite) &&
    position[0] >= -180 &&
    position[0] <= 180 &&
    position[1] >= -90 &&
    position[1] <= 90
  )
}

function validateRing(ring) {
  if (
    !Array.isArray(ring) ||
    ring.length < 4 ||
    !ring.every(isValidPosition)
  ) {
    invalid('Invalid geographical polygon ring.')
  }

  const first = ring[0]
  const last = ring[ring.length - 1]

  if (
    first[0] !== last[0] ||
    first[1] !== last[1]
  ) {
    invalid('Geographical polygon ring is not closed.')
  }
}

function validatePolygon(polygon) {
  if (
    !Array.isArray(polygon) ||
    polygon.length === 0
  ) {
    invalid('Invalid geographical polygon.')
  }

  polygon.forEach(validateRing)
}

export function validateBoundaryGeometry(geometry) {
  if (!isObject(geometry)) {
    invalid('Missing district geometry.')
  }

  if (geometry.type === 'Polygon') {
    validatePolygon(geometry.coordinates)
  } else if (geometry.type === 'MultiPolygon') {
    if (
      !Array.isArray(geometry.coordinates) ||
      geometry.coordinates.length === 0
    ) {
      invalid('Invalid district multipolygon.')
    }

    geometry.coordinates.forEach(validatePolygon)
  } else {
    invalid('Unsupported district geometry.')
  }

  return geometry
}

function validateDistrictRecord(district) {
  if (
    !isObject(district) ||
    !isDistrictName(district.district_name) ||
    typeof district.has_boundary !== 'boolean'
  ) {
    invalid('Invalid district record.')
  }

  if (district.has_boundary) {
    if (
      !isText(district.boundary_id) ||
      !isValidPosition([
        district.longitude,
        district.latitude,
      ])
    ) {
      invalid('Invalid district boundary reference.')
    }
  } else if (
    district.boundary_id !== null ||
    district.latitude !== null ||
    district.longitude !== null
  ) {
    invalid('Unexpected missing-boundary coordinates.')
  }
}

export function validateDistrictList(data) {
  validateEnvelope(data)

  if (
    !Array.isArray(data.districts) ||
    !isCount(data.count) ||
    data.count !== data.districts.length ||
    !isCount(data.boundary_count) ||
    !isCount(data.missing_boundary_count)
  ) {
    invalid('Invalid district catalogue.')
  }

  for (const district of data.districts) {
    validateDistrictRecord(district)

    for (const field of [
      'has_groundwater_data',
      'has_climate_data',
      'has_groundwater_model_data',
    ]) {
      if (typeof district[field] !== 'boolean') {
        invalid('Invalid district availability flag.')
      }
    }
  }

  validateUnique(
    data.districts.map(d => d.district_name),
    'Duplicate district names.',
  )

  const mapped = data.districts.filter(
    d => d.has_boundary,
  )

  validateUnique(
    mapped.map(d => d.boundary_id),
    'Duplicate district boundary identifiers.',
  )

  if (
    mapped.length !== data.boundary_count ||
    data.count - mapped.length !==
      data.missing_boundary_count
  ) {
    invalid('Inconsistent district coverage.')
  }

  return data
}

export function validateBoundaries(data) {
  validateEnvelope(data)

  const collection = data.feature_collection

  if (
    !isObject(collection) ||
    collection.type !== 'FeatureCollection' ||
    !Array.isArray(collection.features) ||
    !isCount(data.count) ||
    data.count !== collection.features.length ||
    !Array.isArray(data.missing_districts) ||
    !data.missing_districts.every(isDistrictName)
  ) {
    invalid('Invalid district boundary collection.')
  }

  for (const feature of collection.features) {
    if (
      !isObject(feature) ||
      feature.type !== 'Feature' ||
      !isText(feature.id) ||
      !isObject(feature.properties) ||
      feature.properties.boundary_id !== feature.id ||
      !isDistrictName(
        feature.properties.district_name,
      ) ||
      !isText(feature.properties.source) ||
      !isText(feature.properties.boundary_license)
    ) {
      invalid('Invalid district boundary feature.')
    }

    validateBoundaryGeometry(feature.geometry)
  }

  validateUnique(
    collection.features.map(f => f.id),
    'Duplicate boundary identifiers.',
  )

  validateUnique(
    [
      ...collection.features.map(
        f => f.properties.district_name,
      ),
      ...data.missing_districts,
    ],
    'Duplicate or inconsistent district coverage.',
  )

  return data
}

function validateStation(station) {
  if (
    !isObject(station) ||
    !isText(station.station_code) ||
    !isText(station.station_name) ||
    !isText(station.district) ||
    station.is_synthetic !== false ||
    typeof station.has_valid_coordinates !== 'boolean'
  ) {
    invalid('Invalid water resource station.')
  }

  if (station.has_valid_coordinates) {
    const geometry = station.geometry

    if (
      !isObject(geometry) ||
      geometry.type !== 'Point' ||
      !isValidPosition(geometry.coordinates) ||
      geometry.coordinates[0] !== station.longitude ||
      geometry.coordinates[1] !== station.latitude
    ) {
      invalid('Invalid station coordinates.')
    }
  } else if (station.geometry !== null) {
    invalid('Unexpected station geometry.')
  }
}

function validateStationRecords(stations, count, district) {
  if (
    !Array.isArray(stations) ||
    !isCount(count) ||
    count !== stations.length
  ) {
    invalid('Invalid station collection.')
  }

  stations.forEach(validateStation)

  validateUnique(
    stations.map(s => s.station_code),
    'Duplicate station identifiers.',
  )

  if (
    district !== null &&
    stations.some(
      s => s.district.trim().toLowerCase() !==
        district.toLowerCase(),
    )
  ) {
    invalid('Station district does not match selection.')
  }
}

export function validateStations(
  data,
  district = null,
) {
  validateEnvelope(data)

  if (data.district_name !== district) {
    invalid('Unexpected station district.')
  }

  validateStationRecords(
    data.stations,
    data.count,
    district,
  )

  return data
}

const DATASET_MODES = Object.freeze({
  groundwater_monthly: 'HISTORICAL_OBSERVATIONS',
  groundwater_well_monthly: 'HISTORICAL_OBSERVATIONS',
  groundwater_model_monthly: 'PREPARED_HISTORICAL_DATA',
  climate_daily: 'HISTORICAL_OBSERVATIONS',
  climate_monthly: 'HISTORICAL_OBSERVATIONS',
  groundwater_predictions:
    'RETROSPECTIVE_FORECAST_EVALUATION',
  surface_water_daily: 'HISTORICAL_OBSERVATIONS',
  surface_water_hourly: 'HISTORICAL_OBSERVATIONS',
})

function isDate(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) {
    return false
  }

  const date = new Date(`${value}T00:00:00Z`)

  return (
    Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
  )
}

function validateDatasets(datasets) {
  if (
    !Array.isArray(datasets) ||
    datasets.length !== Object.keys(DATASET_MODES).length
  ) {
    invalid('Invalid dataset availability collection.')
  }

  for (const item of datasets) {
    if (
      !isObject(item) ||
      !Object.hasOwn(DATASET_MODES, item.dataset) ||
      !isCount(item.record_count) ||
      item.available !== (item.record_count > 0) ||
      item.data_mode !== DATASET_MODES[item.dataset]
    ) {
      invalid('Invalid dataset availability record.')
    }

    if (item.available) {
      if (
        !isDate(item.start_date) ||
        !isDate(item.end_date) ||
        item.start_date > item.end_date
      ) {
        invalid('Invalid dataset date range.')
      }
    } else if (
      item.start_date !== null ||
      item.end_date !== null
    ) {
      invalid('Unexpected dates for unavailable dataset.')
    }
  }

  validateUnique(
    datasets.map(d => d.dataset),
    'Duplicate dataset records.',
  )
}

export function validateAvailability(data, district) {
  validateEnvelope(data)

  if (
    data.district_name !== district ||
    typeof data.has_boundary !== 'boolean'
  ) {
    invalid('Invalid district availability response.')
  }

  validateDatasets(data.datasets)

  return data
}

function validateObservation(observation, numericFields) {
  if (observation === null) {
    return
  }

  if (
    !isObject(observation) ||
    !isDate(observation.month) ||
    !isText(observation.source)
  ) {
    invalid('Invalid historical observation.')
  }

  for (const field of numericFields) {
    const value = observation[field]

    if (value !== null && !Number.isFinite(value)) {
      invalid('Invalid historical measurement.')
    }
  }
}

export function validateDistrictOverview(data, district) {
  validateEnvelope(data)
  validateDistrictRecord(data.district)

  if (data.district.district_name !== district) {
    invalid('District overview does not match selection.')
  }

  validateDatasets(data.datasets)

  validateStationRecords(
    data.stations,
    data.station_count,
    district,
  )

  validateObservation(
    data.latest_groundwater_observation,
    [
      'mean_groundwater_depth_m',
      'median_groundwater_depth_m',
      'min_groundwater_depth_m',
      'max_groundwater_depth_m',
      'well_count',
      'observation_count',
    ],
  )

  validateObservation(
    data.latest_climate_observation,
    [
      'temperature_mean_c',
      'temperature_max_c',
      'temperature_min_c',
      'relative_humidity_pct',
      'precipitation_total_mm',
      'rainy_days',
      'observed_days',
      'coverage_pct',
    ],
  )

  const limitations = data.limitations

  if (
    !isObject(limitations) ||
    limitations.groundwater_depth_is_water_volume !== false ||
    limitations.live_observations_available !== false ||
    limitations.actual_pipeline_network_available !== false ||
    limitations.physical_control_enabled !== false
  ) {
    invalid('Invalid regional research limitations.')
  }

  return data
}
