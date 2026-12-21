import { ApiError } from '../utils/apiError.js'

const RETROSPECTIVE = 'RETROSPECTIVE_FORECAST_EVALUATION'
const HISTORICAL = 'HISTORICAL_OBSERVATIONS'
const SPLITS = ['test', 'validation']

function ensure(condition) {
  if (!condition) {
    throw new ApiError('Unexpected forecasting response.', {
      code: 'INVALID_API_RESPONSE',
    })
  }
}

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = value => typeof value === 'string' && value.trim() === value && value.length > 0
const nullableText = value => value === null || text(value)
const number = value => value === null || Number.isFinite(value)
const count = value => Number.isSafeInteger(value) && value >= 0

function date(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false
  const parsed = new Date(value + 'T00:00:00Z')
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

function metadata(value, mode, synthetic) {
  ensure(object(value) &&
    value.data_mode === mode &&
    value.is_synthetic === synthetic &&
    value.live_forecast === false &&
    value.real_world_validation === false &&
    value.production_approved === false &&
    value.physical_control_enabled === false &&
    value.human_review_required === true &&
    (mode !== HISTORICAL || value.live_monitoring === false))
}

function model(value, task) {
  ensure(object(value) && text(value.model_id) && text(value.model_name) &&
    text(value.model_family) && text(value.model_version) &&
    value.task === task && value.is_selected === true &&
    value.is_synthetic === (task === 'water_demand_forecasting') &&
    value.real_world_validation === false && value.production_approved === false &&
    value.evaluation_mode === (task === 'water_demand_forecasting'
      ? 'rolling_one_day_ahead'
      : 'rolling_one_month_ahead') &&
    !Object.hasOwn(value, 'artifact_path') && !Object.hasOwn(value, 'artifact_sha256'))
}

function validatePeriods(periods, keys, monthly = false) {
  ensure(Array.isArray(periods) && periods.length <= 1000)
  const seen = new Set()
  for (const row of periods) {
    ensure(object(row) && keys.every(key => text(row[key])) &&
      count(row.record_count) && row.record_count > 0 &&
      date(row.start_date) && date(row.end_date) && row.start_date <= row.end_date &&
      (!monthly || (row.start_date.endsWith('-01') && row.end_date.endsWith('-01'))))
    const key = JSON.stringify(keys.map(name => row[name]))
    ensure(!seen.has(key))
    seen.add(key)
  }
}

function predictionCatalogue(data, demand) {
  ensure(object(data) && Array.isArray(data.models) && data.models.length <= 100)
  metadata(data.metadata, RETROSPECTIVE, demand)
  const task = demand ? 'water_demand_forecasting' : 'groundwater_forecasting'
  const ids = new Set()
  for (const item of data.models) {
    model(item, task)
    ensure(!ids.has(item.model_id))
    ids.add(item.model_id)
  }
  const keys = demand
    ? ['model_id', 'network_id', 'zone_id', 'split']
    : ['model_id', 'district_name', 'split']
  validatePeriods(data.periods, keys, !demand)
  ensure(data.count === data.periods.length)
  for (const period of data.periods) {
    ensure(ids.has(period.model_id) && SPLITS.includes(period.split) &&
      period.is_synthetic === demand && period.assessment_mode === RETROSPECTIVE &&
      (demand ? period.forecast_horizon_days === 1 : period.forecast_horizon_months === 1))
  }
  if (!demand) validatePeriods(data.observation_periods, ['district_name', 'source'], true)
  return data
}

function climateCatalogue(data) {
  ensure(object(data))
  metadata(data.metadata, HISTORICAL, false)
  validatePeriods(data.periods, ['district_name', 'frequency', 'source'])
  ensure(data.count === data.periods.length)
  for (const period of data.periods) {
    ensure(['monthly', 'daily'].includes(period.frequency))
    if (period.frequency === 'monthly') {
      ensure(period.start_date.endsWith('-01') && period.end_date.endsWith('-01'))
    }
  }
  return data
}

const SERIES = Object.freeze({
  demand: {
    path: '/forecasting/demand/series',
    keys: ['model_id', 'network_id', 'zone_id', 'split', 'start_date', 'end_date'],
    time: 'date',
    maximumRows: 1096,
    maximumDays: 1096,
    task: 'water_demand_forecasting',
    fields: ['required_volume_m3', 'prediction_m3'],
  },
  groundwater: {
    path: '/forecasting/groundwater/series',
    keys: ['model_id', 'district_name', 'split', 'start_date', 'end_date'],
    time: 'month',
    maximumRows: 122,
    maximumDays: 3660,
    task: 'groundwater_forecasting',
    fields: ['actual_depth_m', 'predicted_depth_m'],
  },
  observations: {
    path: '/forecasting/groundwater/observations',
    keys: ['district_name', 'source', 'start_date', 'end_date'],
    time: 'month',
    maximumRows: 122,
    maximumDays: 3660,
    fields: ['mean_groundwater_depth_m', 'median_groundwater_depth_m',
      'min_groundwater_depth_m', 'max_groundwater_depth_m',
      'std_groundwater_depth_m', 'well_count', 'observation_count'],
  },
  monthly: {
    path: '/forecasting/climate/monthly',
    keys: ['district_name', 'source', 'start_date', 'end_date'],
    time: 'month',
    maximumRows: 122,
    maximumDays: 3660,
    frequency: 'monthly',
    fields: ['temperature_mean_c', 'temperature_max_c', 'temperature_min_c',
      'relative_humidity_pct', 'precipitation_total_mm', 'rainy_days',
      'observed_days', 'expected_days', 'coverage_pct',
      'climate_grid_latitude', 'climate_grid_longitude'],
  },
  daily: {
    path: '/forecasting/climate/daily',
    keys: ['district_name', 'source', 'start_date', 'end_date'],
    time: 'date',
    maximumRows: 366,
    maximumDays: 366,
    frequency: 'daily',
    fields: ['temperature_mean_c', 'temperature_max_c', 'temperature_min_c',
      'relative_humidity_pct', 'precipitation_mm',
      'climate_grid_latitude', 'climate_grid_longitude'],
  },
})

function queryMatches(query, keys) {
  return object(query) && Object.keys(query).length === keys.length &&
    keys.every(key => Object.hasOwn(query, key) && text(query[key]))
}

function assertQuery(query, keys) {
  if (!queryMatches(query, keys) || (query.split && !SPLITS.includes(query.split))) {
    throw new ApiError('Invalid forecasting selection.', { code: 'INVALID_FORECASTING_QUERY' })
  }
}

function assertSelection(data, query, keys) {
  ensure(queryMatches(data.selection, keys) && keys.every(key => data.selection[key] === query[key]))
}

function validateSeries(data, query, config) {
  ensure(object(data))
  const prediction = Boolean(config.task)
  const synthetic = config.task === 'water_demand_forecasting'
  metadata(data.metadata, prediction ? RETROSPECTIVE : HISTORICAL, synthetic)
  assertSelection(data, query, config.keys)
  if (prediction) {
    model(data.model, config.task)
    ensure(data.model.model_id === query.model_id)
    ensure(synthetic ? data.forecast_horizon_days === 1 : data.forecast_horizon_months === 1)
  }
  if (config.frequency) ensure(data.frequency === config.frequency)
  ensure(Array.isArray(data.rows) && data.rows.length === data.count && data.count <= config.maximumRows)
  let previous = ''
  for (const row of data.rows) {
    ensure(object(row) && date(row[config.time]) &&
      row[config.time] >= query.start_date && row[config.time] <= query.end_date &&
      row[config.time] > previous &&
      (config.time !== 'month' || row[config.time].endsWith('-01')) &&
      config.fields.every(field => number(row[field])))
    ensure(prediction ? text(row.source_id) : row.source === query.source)
    if (config.frequency === 'monthly' && row.coverage_pct !== null) {
      ensure(row.coverage_pct >= 0 && row.coverage_pct <= 100)
    }
    previous = row[config.time]
  }
  return data
}

function validateEvaluations(data, query) {
  ensure(object(data) && object(data.model) &&
    ['water_demand_forecasting', 'groundwater_forecasting'].includes(data.model.task))
  model(data.model, data.model.task)
  metadata(data.metadata, RETROSPECTIVE, data.model.is_synthetic)
  ensure(data.model.model_id === query.model_id)
  assertSelection(data, query, ['model_id', 'split'])
  ensure(Array.isArray(data.rows) && data.rows.length === data.count && data.count <= 5000)
  const ids = new Set()
  for (const row of data.rows) {
    ensure(object(row) && text(row.evaluation_id) && !ids.has(row.evaluation_id) &&
      row.model_id === query.model_id && row.split === query.split &&
      text(row.evaluation_run) && text(row.source_id) && text(row.metric_name) &&
      text(row.metric_unit) && number(row.metric_value) &&
      ['pooled', 'system', 'zone', 'district'].includes(row.evaluation_scope) &&
      ['district_name', 'network_id', 'zone_id'].every(key => nullableText(row[key])) &&
      (row.sample_count === null || (typeof row.sample_count === 'string' && /^\d+$/.test(row.sample_count))))
    ids.add(row.evaluation_id)
  }
  return data
}

export function createForecastingApi(request) {
  if (typeof request !== 'function') throw new Error('Authenticated request function required')

  async function read(endpoint, query, signal) {
    const response = await request(endpoint, { method: 'GET', query, signal })
    if (signal?.aborted) {
      throw new ApiError('Forecasting request cancelled.', { code: 'REQUEST_CANCELLED' })
    }
    ensure(response && response.status === 200)
    return response.data
  }

  async function getSeries(kind, query, { signal } = {}) {
    if (!Object.hasOwn(SERIES, kind)) throw new Error('Unknown series type')
    const config = SERIES[kind]
    assertQuery(query, config.keys)
    const days = date(query.start_date) && date(query.end_date)
      ? (Date.parse(query.end_date) - Date.parse(query.start_date)) / 86400000 + 1
      : 0
    if (days < 1 || days > config.maximumDays ||
      (config.time === 'month' && (!query.start_date.endsWith('-01') || !query.end_date.endsWith('-01')))) {
      throw new ApiError('Invalid forecasting date range.', { code: 'INVALID_FORECASTING_QUERY' })
    }
    return validateSeries(await read(config.path, query, signal), query, config)
  }

  return Object.freeze({
    async listDemand({ signal } = {}) {
      return predictionCatalogue(await read('/forecasting/demand/catalogue', undefined, signal), true)
    },
    async listGroundwater({ signal } = {}) {
      return predictionCatalogue(await read('/forecasting/groundwater/catalogue', undefined, signal), false)
    },
    async listClimate({ signal } = {}) {
      return climateCatalogue(await read('/forecasting/climate/catalogue', undefined, signal))
    },
    getSeries,
    async getEvaluations(query, { signal } = {}) {
      assertQuery(query, ['model_id', 'split'])
      return validateEvaluations(await read('/forecasting/evaluations', query, signal), query)
    },
  })
}