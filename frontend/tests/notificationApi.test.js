import test from 'node:test'
import assert from 'node:assert/strict'
import { createNotificationApi } from '../src/api/notificationApi.js'

const created = '2026-12-19T15:00:00.000Z'
const read = '2026-12-19T15:01:00.000Z'
const row = { notification_id: '9223372036854775807', kind: 'complaint_received',
  reference_id: '123', created_at: created, read_at: null }
const older = { ...row, notification_id: '9223372036854775806', read_at: read }
const page = { items: [row, older], unread_count: 1, next_before_id: null }
const make = (data, status = 200) => createNotificationApi(async () => ({ status, data }))
const noRequest = () => createNotificationApi(async () => assert.fail('Invalid request must not be sent'))

test('requires an authenticated API request function', () => {
  assert.throws(() => createNotificationApi(null))
})
test('gets the owner-only list with bounded cursor and cancellation signal', async () => {
  const controller = new AbortController()
  const api = createNotificationApi(async (path, options) => {
    assert.equal(path, '/notifications')
    assert.deepEqual(options, { method: 'GET', query: { limit: '2', before_id: row.notification_id }, signal: controller.signal })
    return { status: 200, data: { items: [older], unread_count: 1, next_before_id: null } }
  })
  assert.deepEqual(await api.list({ limit: 2, before_id: row.notification_id }, { signal: controller.signal }),
    { items: [older], unread_count: 1, next_before_id: null })
})
test('accepts empty pages and bigint identifiers without precision loss', async () => {
  assert.deepEqual(await make(page).list(), page)
  assert.deepEqual(await make({ items: [], unread_count: 0, next_before_id: null }).list(),
    { items: [], unread_count: 0, next_before_id: null })
})
test('rejects identity spoofing and malformed pagination before sending', async () => {
  for (const filters of [{ user_id: '1' }, { limit: 0 }, { limit: 51 }, { limit: '20' },
    { before_id: '9223372036854775808' }, { before_id: '0' }]) {
    await assert.rejects(noRequest().list(filters), /Invalid notification request/)
  }
})
test('checks response status and rejects private or unexpected metadata', async () => {
  await assert.rejects(make(page, 201).list())
  await assert.rejects(make({ ...page, recipient_user_id: '7' }).list())
  await assert.rejects(make({ ...page, items: [{ ...row, password_hash: 'secret' }] }).list())
  await assert.rejects(make({ ...page, items: [{ ...row, kind: 'unknown' }] }).list())
})
test('reconciles ordered unique ids, cursor and unread counts', async () => {
  await assert.rejects(make({ ...page, items: [older, row] }).list())
  await assert.rejects(make({ ...page, items: [row, row] }).list())
  await assert.rejects(make({ ...page, next_before_id: row.notification_id }).list({ limit: 2 }))
  await assert.rejects(make({ ...page, unread_count: 0 }).list())
  await assert.rejects(make(page).list({ before_id: row.notification_id }))
  assert.equal((await make({ ...page, next_before_id: older.notification_id }).list({ limit: 2 })).next_before_id, older.notification_id)
})
test('rejects malformed timestamps and read-before-created timestamps', async () => {
  await assert.rejects(make({ ...page, items: [{ ...row, created_at: 'invalid' }] }).list())
  await assert.rejects(make({ ...page, items: [{ ...row, read_at: '2025-12-19T15:00:00.000Z' }] }).list())
})
test('marks one notification read with correct PATCH endpoint and no identity body', async () => {
  const result = { notification_id: row.notification_id, read_at: read }
  const api = createNotificationApi(async (path, options) => {
    assert.equal(path, '/notifications/' + row.notification_id + '/read')
    assert.deepEqual(options, { method: 'PATCH', body: {}, signal: undefined })
    return { status: 200, data: result }
  })
  assert.deepEqual(await api.markRead(row.notification_id), result)
  await assert.rejects(make({ ...result, notification_id: '2' }).markRead(row.notification_id))
  await assert.rejects(make({ ...result, read_at: null }).markRead(row.notification_id))
  await assert.rejects(noRequest().markRead('0'))
})
test('marks all visible notifications read and checks updated count', async () => {
  const api = createNotificationApi(async (path, options) => {
    assert.equal(path, '/notifications/read-all')
    assert.deepEqual(options, { method: 'PATCH', body: {}, signal: undefined })
    return { status: 200, data: { updated_count: 3 } }
  })
  assert.deepEqual(await api.markAllRead(), { updated_count: 3 })
  assert.deepEqual(await make({ updated_count: 0 }).markAllRead(), { updated_count: 0 })
  await assert.rejects(make({ updated_count: -1 }).markAllRead())
})
test('honors cancelled responses and preserves authentication errors', async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(make(page).list({}, { signal: controller.signal }), e => e.code === 'REQUEST_CANCELLED')
  const forbidden = new Error('Forbidden')
  forbidden.status = 403
  const api = createNotificationApi(async () => { throw forbidden })
  await assert.rejects(api.list(), e => e === forbidden)
})