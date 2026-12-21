import { ApiError } from '../utils/apiError.js'

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = value => typeof value === 'string' && value.length > 0
const count = value => Number.isSafeInteger(value) && value >= 0
const number = value => value === null || Number.isFinite(value)
const boolean = value => value === null || typeof value === 'boolean'
const nullableText = value => value === null || text(value)
const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !value.startsWith('0000') && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().slice(0, 10) === value

function ensure(condition) {
  if (!condition) throw new ApiError('Unexpected planning response.', { code: 'INVALID_API_RESPONSE' })
}

function validateMeta(data) {
  ensure(object(data) && object(data.metadata))
  const m = data.metadata
  ensure(m.is_synthetic === true && m.live_monitoring === false &&
    m.live_forecast === false && m.real_world_validation === false &&
    m.production_approved === false && m.human_review_required === true &&
    m.physical_control_enabled === false)
}

function rows(value, max, keys, check) {
  ensure(Array.isArray(value) && value.length <= max)
  const seen = new Set()
  for (const row of value) {
    ensure(object(row) && keys.every(key => text(row[key])) && check(row))
    const key = JSON.stringify(keys.map(name => row[name]))
    ensure(!seen.has(key))
    seen.add(key)
  }
}

const safety = (row, approval) => row.is_synthetic === true &&
  row[approval] === true && row.physical_control_executed === false
const numeric = (row, fields) => fields.every(field => number(row[field]))

function catalogue(data) {
  validateMeta(data)
  rows(data.networks, 100, ['network_id'], row =>
    ['daily_count', 'zone_record_count', 'scenario_count', 'zone_count',
      'candidate_count', 'strategy_count', 'verified_strategy_count'].every(key => count(row[key])) &&
    row.verified_strategy_count <= row.strategy_count &&
    (row.daily_count === 0 ? row.start_date === null && row.end_date === null :
      date(row.start_date) && date(row.end_date) && row.start_date <= row.end_date))
  ensure(data.count === data.networks.length)
  return data
}

function allocation(data, id) {
  validateMeta(data)
  ensure(data.network_id === id)
  rows(data.daily, 2000, ['date', 'source_id', 'split'], row =>
    row.network_id === id && date(row.date) && text(row.resource_state) &&
    safety(row, 'human_review_required') &&
    row.hydraulic_delivery_verified === false &&
    boolean(row.source_availability_assumed_known) &&
    row.assessment_mode === 'CONDITIONAL_SOURCE_BUDGET_SCREENING' &&
    numeric(row, ['forecast_demand_m3', 'available_volume_m3', 'max_withdrawal_lps',
      'withdrawal_upper_bound_m3', 'forecast_source_balance_m3',
      'potential_source_deficit_m3', 'potential_source_surplus_m3']))
  rows(data.zones, 1000, ['scenario_id', 'zone_id'], row =>
    row.network_id === id && text(row.source_id) && text(row.scenario_family) &&
    date(row.date) && text(row.decision) && nullableText(row.recommended_action) &&
    nullableText(row.monitoring_action) && safety(row, 'human_approval_required') &&
    row.real_world_validation === false && row.production_approved === false &&
    row.assessment_mode === 'RETROSPECTIVE_SIMULATION_REPLAY' &&
    boolean(row.monitoring_available) && boolean(row.monitoring_review_required) &&
    boolean(row.monitoring_reliability_established) &&
    boolean(row.transferable_surplus_verified) && boolean(row.daily_transfer_verified) &&
    numeric(row, ['required_m3', 'delivered_m3', 'unmet_m3', 'service_satisfaction_pct',
      'minimum_pressure_m', 'shortage_minutes', 'affected_population', 'initial_storage_m3',
      'final_storage_m3', 'minimum_storage_m3', 'usable_capacity_m3', 'final_storage_pct',
      'direct_candidate_count', 'observed_low_samples', 'screened_low_samples',
      'uncertain_low_samples', 'unavailable_pressure_samples']))
  return data
}

function hydraulic(data, id) {
  validateMeta(data)
  ensure(data.network_id === id)
  rows(data.candidates, 500, ['scenario_id', 'connection_id', 'donor', 'receiver'], row =>
    row.network_id === id && text(row.source_id) && text(row.screening_state) &&
    safety(row, 'human_approval_required') && boolean(row.verified_transfer) &&
    numeric(row, ['open_minutes', 'receiver_unmet_m3', 'donor_minimum_storage_m3',
      'donor_final_storage_m3', 'transferable_volume_m3']))
  rows(data.strategies, 100, ['case_id'], row =>
    row.network_id === id && text(row.source_id) && text(row.decision) &&
    safety(row, 'human_approval_required') && row.applicable_to_daily_replay === false &&
    typeof row.verified_donor_transfer === 'boolean' &&
    Array.isArray(row.receiver_zones) && row.receiver_zones.every(text) &&
    nullableText(row.verification_status) &&
    nullableText(row.selected_connection_id) && nullableText(row.selected_donor) &&
    nullableText(row.selected_receiver) && count(row.simulation_horizon_hours) &&
    numeric(row, ['baseline_unmet_m3', 'verification_baseline_unmet_m3',
      'net_transfer_m3', 'shortage_reduction_m3', 'strategy_unmet_m3', 'energy_kwh']) &&
    (row.verification_checks === null || (object(row.verification_checks) &&
      Object.values(row.verification_checks).every(value => typeof value === 'boolean'))))
  return data
}

export function createPlanningApi(request) {
  if (typeof request !== 'function') throw new Error('Authenticated request required')
  async function read(endpoint, query, signal) {
    const response = await request(endpoint, { method: 'GET', query, signal })
    if (signal?.aborted) throw new ApiError('Planning request cancelled.', { code: 'REQUEST_CANCELLED' })
    ensure(response && response.status === 200)
    return response.data
  }
  async function get(kind, networkId, signal) {
    if (typeof networkId !== 'string' || networkId.length > 150 ||
      !/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(networkId)) {
      throw new ApiError('Invalid planning selection.', { code: 'INVALID_PLANNING_QUERY' })
    }
    const data = await read('/planning/' + kind, { network_id: networkId }, signal)
    return kind === 'allocation' ? allocation(data, networkId) : hydraulic(data, networkId)
  }
  return Object.freeze({
    async listNetworks({ signal } = {}) {
      return catalogue(await read('/planning/catalogue', undefined, signal))
    },
    getAllocation(networkId, { signal } = {}) {
      return get('allocation', networkId, signal)
    },
    getHydraulic(networkId, { signal } = {}) {
      return get('hydraulic', networkId, signal)
    },
  })
}