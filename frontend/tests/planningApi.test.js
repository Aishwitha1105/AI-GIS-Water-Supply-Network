import test from 'node:test'
import assert from 'node:assert/strict'
import { createPlanningApi } from '../src/api/planningApi.js'

const id = 'custom_network_v1'
const metadata = {
  is_synthetic: true, live_monitoring: false, live_forecast: false,
  real_world_validation: false, production_approved: false,
  human_review_required: true, physical_control_enabled: false,
}
const base = { metadata, network_id: id }
const approval = { network_id: id, is_synthetic: true, physical_control_executed: false, human_approval_required: true }
const candidate = {
  ...approval, scenario_id: 'controlled__2016-01-01_zone_E_isolation',
  source_id: 'allocation_v2_transfer_candidates', connection_id: 'IZ_B_E',
  donor: 'B', receiver: 'E', screening_state: 'CLOSED_TIE_REVIEW', verified_transfer: false,
  open_minutes: 0, receiver_unmet_m3: 2146, donor_minimum_storage_m3: 1963,
  donor_final_storage_m3: 2634, transferable_volume_m3: null,
}
const strategy = {
  ...approval, case_id: 'T0_normal', source_id: 'allocation_v2_strategy_catalogue',
  decision: 'NO_SHORTAGE_TRANSFER_NOT_REQUIRED', verified_donor_transfer: false,
  receiver_zones: [], applicable_to_daily_replay: false, verification_status: null,
  selected_connection_id: null, selected_donor: null, selected_receiver: null,
  simulation_horizon_hours: 168, baseline_unmet_m3: 0, verification_baseline_unmet_m3: null,
  net_transfer_m3: null, shortage_reduction_m3: null, strategy_unmet_m3: null,
  energy_kwh: null, verification_checks: null,
}
const daily = {
  network_id: id, date: '2023-01-01', source_id: 'allocation_v2_daily_resources',
  split: 'validation', resource_state: 'POTENTIAL_DEFICIT',
  is_synthetic: true, human_review_required: true, physical_control_executed: false,
  hydraulic_delivery_verified: false, source_availability_assumed_known: true,
  assessment_mode: 'CONDITIONAL_SOURCE_BUDGET_SCREENING',
  forecast_demand_m3: 10430, available_volume_m3: 9396,
  max_withdrawal_lps: 195, withdrawal_upper_bound_m3: 9396,
  forecast_source_balance_m3: -1034, potential_source_deficit_m3: 1034,
  potential_source_surplus_m3: 0,
}
const api = data => createPlanningApi(async () => ({ status: 200, data }))
const hyd = { ...base, candidates: [candidate], strategies: [strategy] }

test('uses authenticated GET with selected network and signal', async () => {
  const controller = new AbortController()
  const client = createPlanningApi(async (endpoint, request) => {
    assert.equal(endpoint, '/planning/hydraulic')
    assert.deepEqual(request, { method: 'GET', query: { network_id: id }, signal: controller.signal })
    return { status: 200, data: hyd }
  })
  assert.equal((await client.getHydraulic(id, { signal: controller.signal })).candidates.length, 1)
})
test('preserves unavailable transfer evidence as null', async () => {
  const result = await api(hyd).getHydraulic(id)
  assert.equal(result.candidates[0].transferable_volume_m3, null)
  assert.equal(result.strategies[0].strategy_unmet_m3, null)
})
test('rejects physical control claims', async () => {
  await assert.rejects(api({ ...hyd, metadata: { ...metadata, physical_control_enabled: true } }).getHydraulic(id))
  await assert.rejects(api({ ...hyd, candidates: [{ ...candidate, physical_control_executed: true }] }).getHydraulic(id))
})
test('rejects real-world or daily replay approval claims', async () => {
  await assert.rejects(api({ ...hyd, metadata: { ...metadata, real_world_validation: true } }).getHydraulic(id))
  await assert.rejects(api({ ...hyd, strategies: [{ ...strategy, applicable_to_daily_replay: true }] }).getHydraulic(id))
})
test('rejects duplicate candidate and case records', async () => {
  await assert.rejects(api({ ...hyd, candidates: [candidate, candidate] }).getHydraulic(id))
  await assert.rejects(api({ ...hyd, strategies: [strategy, strategy] }).getHydraulic(id))
})
test('keeps forecast budget and hydraulic verification separate', async () => {
  const data = { ...base, daily: [daily], zones: [] }
  assert.equal((await api(data).getAllocation(id)).daily[0].forecast_source_balance_m3, -1034)
  await assert.rejects(api({ ...data, daily: [{ ...daily, hydraulic_delivery_verified: true }] }).getAllocation(id))
})
test('rejects invalid calendar dates and numeric strings', async () => {
  const data = { ...base, daily: [daily], zones: [] }
  await assert.rejects(api({ ...data, daily: [{ ...daily, date: '2023-02-30' }] }).getAllocation(id))
  await assert.rejects(api({ ...data, daily: [{ ...daily, forecast_demand_m3: '10430' }] }).getAllocation(id))
})
test('rejects mismatched network selections', async () => {
  await assert.rejects(api({ ...hyd, network_id: 'other' }).getHydraulic(id))
  await assert.rejects(api({ ...hyd, candidates: [{ ...candidate, network_id: 'other' }] }).getHydraulic(id))
})
test('rejects malformed identifier before requesting', async () => {
  const client = createPlanningApi(async () => { assert.fail('Request should not be sent') })
  await assert.rejects(client.getHydraulic('../anything'), /Invalid planning selection/)
})
test('rejects cancelled responses', async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(api(hyd).getHydraulic(id, { signal: controller.signal }), /cancelled/)
})