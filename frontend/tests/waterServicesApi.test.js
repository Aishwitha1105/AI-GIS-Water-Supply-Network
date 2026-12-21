import test from 'node:test'
import assert from 'node:assert/strict'
import { createWaterServicesApi } from '../src/api/waterServicesApi.js'

const district = 'Karimnagar'
const groundwater = { source: 'Stored observations', month: '2025-12-01',
  mean_groundwater_depth_m: 7.25, well_count: 12, observation_count: 18 }
const rainfall = { source: 'Stored climate records', month: '2025-11-01',
  precipitation_total_mm: 34.2, coverage_pct: 97 }
const historical = { district_name: district, data_mode: 'HISTORICAL_REGIONAL_DATA', live_supply_available: false,
  groundwater: [groundwater], rainfall: [rainfall] }
const body = { district_name: district, category: 'maintenance', title: 'Project update', message: 'Test notice', duration_hours: 24 }
const notice = { notice_id: '9223372036854775807', district_name: district, category: body.category,
  title: body.title, message: body.message, published_at: '2026-12-19T10:00:00.000Z',
  expires_at: '2026-12-20T10:00:00.000Z', status: 'active' }
const page = { district_name: district, items: [notice], next_before_id: null }
const make = (data, status = 200) => createWaterServicesApi(async () => ({ status, data }))
const noRequest = () => createWaterServicesApi(async () => assert.fail('Invalid request must not be sent'))

test('requires an authenticated request and validates the district catalogue', async () => {
  assert.throws(() => createWaterServicesApi(null))
  assert.deepEqual(await make({ districts: [district] }).districts(), [district])
  assert.deepEqual(await make({ districts: [] }).districts(), [])
  await assert.rejects(make({ districts: [district, district] }).districts())
})
test('requests historical data with exact district and signal', async () => {
  const controller = new AbortController()
  const api = createWaterServicesApi(async (path, options) => {
    assert.equal(path, '/water-services/information')
    assert.deepEqual(options, { method: 'GET', query: { district_name: district }, signal: controller.signal })
    return { status: 200, data: historical }
  })
  assert.deepEqual(await api.information(district, { signal: controller.signal }), historical)
})
test('preserves unavailable readings and empty district datasets', async () => {
  const empty = { ...historical, groundwater: [], rainfall: [] }
  assert.deepEqual(await make(empty).information(district), empty)
  const missing = { ...historical, groundwater: [{ ...groundwater, mean_groundwater_depth_m: null,
    well_count: null, observation_count: null }] }
  assert.deepEqual(await make(missing).information(district), missing)
})
test('rejects fabricated live-supply status, mismatched district and malformed data', async () => {
  for (const bad of [
    { ...historical, live_supply_available: true },
    { ...historical, district_name: 'Other' },
    { ...historical, groundwater: [{ ...groundwater, month: '2025-02-30' }] },
    { ...historical, groundwater: [groundwater, groundwater] },
    { ...historical, rainfall: [{ ...rainfall, coverage_pct: 105 }] },
    { ...historical, rainfall: [{ ...rainfall, precipitation_total_mm: '34.2' }] },
  ]) await assert.rejects(make(bad).information(district))
})
test('requests notices with bounded cursor and preserves bigint identity', async () => {
  const api = createWaterServicesApi(async (path, options) => {
    assert.equal(path, '/water-services/notices')
    assert.deepEqual(options.query, { district_name: district, limit: '1' })
    return { status: 200, data: page }
  })
  assert.deepEqual(await api.notices(district, { limit: 1 }), page)
  await assert.rejects(noRequest().notices(district, { before_id: '0' }))
  await assert.rejects(noRequest().notices(district, { user_id: '7' }))
  await assert.rejects(noRequest().notices(district, { limit: 51 }))
})
test('rejects wrong district, private metadata, duplicate IDs and broken cursors', async () => {
  for (const bad of [
    { ...page, items: [{ ...notice, district_name: 'Other' }] },
    { ...page, items: [{ ...notice, published_by: '22' }] },
    { ...page, items: [notice, notice] },
    { ...page, next_before_id: '1' },
    { ...page, items: [{ ...notice, expires_at: notice.published_at }] },
  ]) await assert.rejects(make(bad).notices(district, { limit: 2 }))
  await assert.rejects(make(page).notices(district, { before_id: notice.notice_id }))
})
test('manager history preserves expired and withdrawn status', async () => {
  for (const status of ['expired', 'withdrawn']) {
    const history = { ...page, items: [{ ...notice, status }] }
    assert.deepEqual(await make(history).notices(district), history)
  }
})
test('publishes an explicitly scoped announcement with correct duration', async () => {
  const api = createWaterServicesApi(async (path, options) => {
    assert.equal(path, '/water-services/notices')
    assert.equal(options.method, 'POST')
    assert.deepEqual(options.body, body)
    return { status: 201, data: notice }
  })
  assert.deepEqual(await api.publish(body), notice)
  await assert.rejects(make(notice, 200).publish(body))
  await assert.rejects(make({ ...notice, message: 'Different' }, 201).publish(body))
  await assert.rejects(make({ ...notice, expires_at: '2026-12-21T10:00:00.000Z' }, 201).publish(body))
})
test('rejects spoofed publisher and invalid notice fields before requesting', async () => {
  for (const bad of [{ ...body, published_by: '1' }, { ...body, duration_hours: 721 },
    { ...body, message: ' ' }, { ...body, category: 'wrong' }])
    await assert.rejects(noRequest().publish(bad))
})
test('withdraws only the requested notice using an explicit reason', async () => {
  const result = { ...notice, status: 'withdrawn' }
  const api = createWaterServicesApi(async (path, options) => {
    assert.equal(path, '/water-services/notices/' + notice.notice_id + '/withdraw')
    assert.equal(options.method, 'PATCH')
    assert.deepEqual(options.body, { reason: 'Test ended' })
    return { status: 200, data: result }
  })
  assert.deepEqual(await api.withdraw(notice.notice_id, 'Test ended'), result)
  await assert.rejects(make(notice).withdraw(notice.notice_id, 'Test ended'))
  await assert.rejects(noRequest().withdraw('0', 'Test ended'))
})
test('honors abort and preserves server authorization failures', async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(make(page).notices(district, {}, { signal: controller.signal }), e => e.code === 'REQUEST_CANCELLED')
  const e = new Error('Forbidden')
  e.status = 403
  const api = createWaterServicesApi(async () => { throw e })
  await assert.rejects(api.districts(), err => err === e)
})