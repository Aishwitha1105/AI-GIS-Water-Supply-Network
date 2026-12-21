import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createForecastingApi } from '../src/api/forecastingApi.js'

const model = {
  model_id: 'water_demand_forecasting:climate_xgb:v1',
  model_name: 'climate_xgb',
  model_family: 'XGBoost',
  model_version: 'v1',
  task: 'water_demand_forecasting',
  evaluation_mode: 'rolling_one_day_ahead',
  is_selected: true,
  is_synthetic: true,
  real_world_validation: false,
  production_approved: false,
  limitations: null,
}

const metadata = {
  data_mode: 'RETROSPECTIVE_FORECAST_EVALUATION',
  is_synthetic: true,
  live_forecast: false,
  real_world_validation: false,
  production_approved: false,
  physical_control_enabled: false,
  human_review_required: true,
}

const selection = {
  model_id: model.model_id,
  network_id: 'custom_network_v1',
  zone_id: 'A',
  split: 'test',
  start_date: '2024-01-01',
  end_date: '2024-01-02',
}

const row = {
  date: '2024-01-01',
  required_volume_m3: 125,
  prediction_m3: 122.4,
  source_id: 'test-source',
}

const series = {
  metadata,
  model,
  selection,
  forecast_horizon_days: 1,
  count: 2,
  rows: [row, { ...row, date: '2024-01-02', prediction_m3: null }],
}

const catalogue = {
  metadata,
  models: [model],
  count: 1,
  periods: [{
    ...selection,
    forecast_horizon_days: 1,
    record_count: 2,
    is_synthetic: true,
    assessment_mode: metadata.data_mode,
  }],
}

function apiFor(data, status = 200) {
  return createForecastingApi(async () => ({ status, data }))
}

const invalid = error => error.code === 'INVALID_API_RESPONSE'
const invalidQuery = error => error.code === 'INVALID_FORECASTING_QUERY'

test('requires an authenticated request function', () => {
  assert.throws(() => createForecastingApi(null))
})

test('retrieves validated demand catalogue using GET', async () => {
  const api = createForecastingApi(async (endpoint, options) => {
    assert.equal(endpoint, '/forecasting/demand/catalogue')
    assert.equal(options.method, 'GET')
    return { status: 200, data: catalogue }
  })
  assert.deepEqual(await api.listDemand(), catalogue)
})

test('forwards the selected demand series and cancellation signal', async () => {
  const controller = new AbortController()
  const api = createForecastingApi(async (endpoint, options) => {
    assert.equal(endpoint, '/forecasting/demand/series')
    assert.deepEqual(options.query, selection)
    assert.equal(options.signal, controller.signal)
    return { status: 200, data: series }
  })
  const result = await api.getSeries('demand', selection, { signal: controller.signal })
  assert.equal(result.rows[1].prediction_m3, null)
})

test('rejects incorrect response status', async () => {
  await assert.rejects(apiFor(catalogue, 201).listDemand(), invalid)
})

test('rejects false live forecast claims', async () => {
  await assert.rejects(apiFor({
    ...catalogue, metadata: { ...metadata, live_forecast: true },
  }).listDemand(), invalid)
})

test('rejects wrong synthetic data label', async () => {
  await assert.rejects(apiFor({
    ...series, metadata: { ...metadata, is_synthetic: false },
  }).getSeries('demand', selection), invalid)
})

test('rejects model artifact path exposure', async () => {
  await assert.rejects(apiFor({
    ...catalogue, models: [{ ...model, artifact_path: 'private-path' }],
  }).listDemand(), invalid)
})

test('rejects mismatched selection', async () => {
  await assert.rejects(apiFor({
    ...series, selection: { ...selection, zone_id: 'B' },
  }).getSeries('demand', selection), invalid)
})

test('rejects count mismatch', async () => {
  await assert.rejects(apiFor({
    ...series, count: 3,
  }).getSeries('demand', selection), invalid)
})

test('rejects duplicate dates', async () => {
  await assert.rejects(apiFor({
    ...series, rows: [row, row],
  }).getSeries('demand', selection), invalid)
})

test('rejects dates outside selected window', async () => {
  await assert.rejects(apiFor({
    ...series, rows: [row, { ...row, date: '2024-01-03' }],
  }).getSeries('demand', selection), invalid)
})

test('rejects numeric strings instead of measurements', async () => {
  await assert.rejects(apiFor({
    ...series, rows: [row, { ...row, date: '2024-01-02', prediction_m3: '0' }],
  }).getSeries('demand', selection), invalid)
})

test('rejects malformed dates before requesting data', async () => {
  const api = createForecastingApi(async () => {
    assert.fail('Unexpected request')
  })
  await assert.rejects(api.getSeries('demand', {
    ...selection, start_date: '2024-02-30',
  }), invalidQuery)
})

test('rejects oversized daily ranges before requesting data', async () => {
  const api = createForecastingApi(async () => {
    assert.fail('Unexpected request')
  })
  await assert.rejects(api.getSeries('daily', {
    district_name: 'Hyderabad', source: 'NASA POWER',
    start_date: '2024-01-01', end_date: '2025-12-31',
  }), invalidQuery)
})

test('rejects duplicate catalogue periods', async () => {
  await assert.rejects(apiFor({
    ...catalogue, count: 2, periods: [...catalogue.periods, ...catalogue.periods],
  }).listDemand(), invalid)
})

test('accepts climate catalogue with historical metadata', async () => {
  const climate = {
    metadata: { ...metadata, data_mode: 'HISTORICAL_OBSERVATIONS',
      is_synthetic: false, live_monitoring: false },
    count: 1,
    periods: [{
      district_name: 'Hyderabad', source: 'NASA POWER', frequency: 'monthly',
      record_count: 1, start_date: '2025-12-01', end_date: '2025-12-01',
    }],
  }
  assert.deepEqual(await apiFor(climate).listClimate(), climate)
})

test('preserves stored evaluation metric units and sample count', async () => {
  const query = { model_id: model.model_id, split: 'test' }
  const data = {
    metadata, model, selection: query, count: 1,
    rows: [{
      evaluation_id: '1', model_id: model.model_id,
      evaluation_run: 'evaluation-test', source_id: 'test-source',
      split: 'test', evaluation_scope: 'zone',
      zone_id: 'A', network_id: 'custom_network_v1', district_name: null,
      metric_name: 'mae', metric_value: 5, metric_unit: 'm3', sample_count: '731',
    }],
  }
  assert.deepEqual(await apiFor(data).getEvaluations(query), data)
})

test('rejects cancelled response', async () => {
  const controller = new AbortController()
  const api = createForecastingApi(async () => {
    controller.abort()
    return { status: 200, data: catalogue }
  })
  await assert.rejects(api.listDemand({ signal: controller.signal }),
    error => error.code === 'REQUEST_CANCELLED')
})