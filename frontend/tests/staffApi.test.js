import test from 'node:test'
import assert from 'node:assert/strict'
import { createStaffApi } from '../src/api/staffApi.js'

const t = '2026-12-19T09:00:00.000Z'
const location = {
  district_name: 'Karimnagar', municipality: 'Demo municipality',
  department: 'Water services', designation: 'Field inspection',
}
const form = { ...location, requested_role: 'field_engineer' }
const app = {
  ...location, application_id: '11', user_id: '22', requested_role: 'field_engineer',
  status: 'pending', submitted_at: t, reviewed_at: null, review_remarks: null,
  first_name: 'Demo', last_name: 'Applicant', email: 'demo@example.com',
  current_role: 'citizen', account_active: true,
}
const approved = {
  ...app, status: 'approved', reviewed_at: t, review_remarks: 'Verified',
  current_role: 'field_engineer',
}
const jurisdiction = { ...location, user_id: '22', role_code: 'field_engineer', confirmed_at: t }
const row = {
  ...location, user_id: '22', role_code: 'field_engineer',
  first_name: 'Demo', last_name: 'Applicant', email: 'demo@example.com',
  active: true, confirmed_at: t, jurisdiction_confirmed: true,
}
const page = rows => ({ rows, total: rows.length, limit: 25, offset: 0 })
const make = (data, status = 200) => createStaffApi(async () => ({ status, data }))
const noRequest = () => createStaffApi(async () => assert.fail('Invalid input must not request'))

test('requires an authenticated request function', () => {
  assert.throws(() => createStaffApi(null))
})

test('uses the existing district catalogue without inventing districts', async () => {
  const controller = new AbortController()
  const api = createStaffApi(async (path, options) => {
    assert.equal(path, '/staff/districts')
    assert.deepEqual(options, { method: 'GET', signal: controller.signal })
    return { status: 200, data: { districts: ['Karimnagar', 'Hyderabad'] } }
  })
  assert.deepEqual(await api.districts({ signal: controller.signal }), ['Karimnagar', 'Hyderabad'])
  assert.deepEqual(await make({ districts: [] }).districts(), [])
})

test('rejects duplicated, malformed and non-200 district responses', async () => {
  await assert.rejects(make({ districts: ['A', 'A'] }).districts())
  await assert.rejects(make({ districts: ['Bad\nDistrict'] }).districts())
  await assert.rejects(make({ districts: ['A'] }, 201).districts())
})

test('loads own application and jurisdiction with no user identifier in the URL', async () => {
  const api = createStaffApi(async (path, options) => {
    assert.equal(path, '/staff/me')
    assert.equal(options.method, 'GET')
    return { status: 200, data: { application: app, jurisdiction: null } }
  })
  assert.deepEqual(await api.me('22'), { application: app, jurisdiction: null })
  assert.deepEqual(await make({ application: null, jurisdiction: null }).me('22'), {
    application: null, jurisdiction: null,
  })
})

test('rejects another account application or jurisdiction', async () => {
  await assert.rejects(make({ application: app, jurisdiction: null }).me('23'))
  await assert.rejects(make({ application: null, jurisdiction }).me('23'))
  await assert.rejects(noRequest().me('../22'))
})

test('submits a pending self-application without role promotion or identity override', async () => {
  const controller = new AbortController()
  const api = createStaffApi(async (path, options) => {
    assert.equal(path, '/staff/applications')
    assert.deepEqual(options, { method: 'POST', body: form, signal: controller.signal })
    return { status: 201, data: { application: app } }
  })
  assert.deepEqual(await api.apply('22', form, { signal: controller.signal }), app)
})

test('rejects invalid role, district, required field and spoofed identity before requesting', async () => {
  for (const invalid of [
    { requested_role: 'admin' }, { requested_role: 'citizen' },
    { district_name: ' ' }, { municipality: '' }, { designation: 'bad\nname' },
    { department: 'x'.repeat(121) }, { user_id: '99' }, { status: 'approved' },
  ]) await assert.rejects(noRequest().apply('22', { ...form, ...invalid }), { code: 'INVALID_STAFF_REQUEST' })
})

test('rejects application results with premature approval or mismatched identity', async () => {
  await assert.rejects(make({ application: approved }, 201).apply('22', form))
  await assert.rejects(make({ application: { ...app, user_id: '23' } }, 201).apply('22', form))
  await assert.rejects(make({ application: { ...app, district_name: 'Hyderabad' } }, 201).apply('22', form))
})

test('rejects password or token fields and inconsistent review metadata', async () => {
  for (const invalid of [
    { password_hash: 'unexpected' }, { token_version: 1 }, { access_token: 'unexpected' },
    { submitted_at: 'invalid' }, { reviewed_at: t }, { status: 'approved' },
  ]) await assert.rejects(make({ application: { ...app, ...invalid }, jurisdiction: null }).me('22'))
})

test('passes application filters and reconciles paginated responses', async () => {
  const api = createStaffApi(async (path, options) => {
    assert.equal(path, '/staff/applications')
    assert.equal(options.method, 'GET')
    assert.deepEqual(options.query, {
      limit: '25', offset: '0', district_name: 'Karimnagar', role: 'field_engineer', status: 'pending',
    })
    return { status: 200, data: page([app]) }
  })
  assert.deepEqual(await api.applications({
    district_name: 'Karimnagar', role: 'field_engineer', status: 'pending',
  }), page([app]))
})

test('rejects invalid application or directory filter parameters', async () => {
  for (const filters of [{ limit: 101 }, { offset: 100001 }, { status: 'unknown' },
    { role: 'admin' }, { assignment: 'assigned' }, { offset: '1' }]) {
    await assert.rejects(noRequest().applications(filters))
  }
  await assert.rejects(noRequest().directory({ status: 'pending' }))
  await assert.rejects(noRequest().directory({ assignment: 'eligible' }))
})

test('rejects inconsistent totals, repeated IDs and mismatched filters', async () => {
  await assert.rejects(make({ ...page([app]), total: 2 }).applications())
  await assert.rejects(make(page([app, app])).applications())
  await assert.rejects(make(page([app])).applications({ status: 'approved' }))
  await assert.rejects(make(page([app])).applications({ district_name: 'Hyderabad' }))
})

test('posts an explicit approval and validates matching confirmed jurisdiction', async () => {
  const api = createStaffApi(async (path, options) => {
    assert.equal(path, '/staff/applications/11/review')
    assert.equal(options.method, 'POST')
    assert.deepEqual(options.body, { decision: 'approve', remarks: 'Verified' })
    return { status: 200, data: { application: approved, jurisdiction } }
  })
  assert.deepEqual(await api.review('11', 'approve', 'Verified'), { application: approved, jurisdiction })
})

test('rejects approval without matching role, account, district or jurisdiction', async () => {
  await assert.rejects(make({ application: approved, jurisdiction: null }).review('11', 'approve', 'Verified'))
  await assert.rejects(make({ application: approved, jurisdiction: { ...jurisdiction, district_name: 'Hyderabad' } }).review('11', 'approve', 'Verified'))
  await assert.rejects(make({ application: { ...approved, current_role: 'citizen' }, jurisdiction }).review('11', 'approve', 'Verified'))
  await assert.rejects(make({ application: { ...approved, application_id: '12' }, jurisdiction }).review('11', 'approve', 'Verified'))
})

test('preserves rejected application and rejects a jurisdiction on rejection', async () => {
  const rejected = { ...app, status: 'rejected', reviewed_at: t, review_remarks: 'Not verified' }
  assert.deepEqual(await make({ application: rejected, jurisdiction: null }).review('11', 'reject', 'Not verified'),
    { application: rejected, jurisdiction: null })
  await assert.rejects(make({ application: rejected, jurisdiction }).review('11', 'reject', 'Not verified'))
  await assert.rejects(noRequest().review('11', 'approve', ' '))
})

test('directory filters contain only approved service district data', async () => {
  const api = createStaffApi(async (path, options) => {
    assert.equal(path, '/staff/directory')
    assert.equal(options.method, 'GET')
    assert.deepEqual(options.query, {
      limit: '25', offset: '0', district_name: 'Karimnagar', role: 'field_engineer', assignment: 'assigned',
    })
    return { status: 200, data: page([row]) }
  })
  assert.deepEqual(await api.directory({ district_name: 'Karimnagar', role: 'field_engineer', assignment: 'assigned' }), page([row]))
})

test('preserves unassigned and inactive staff as not confirmed', async () => {
  const unassigned = {
    ...row, district_name: null, municipality: null, department: null,
    designation: null, confirmed_at: null, jurisdiction_confirmed: false,
  }
  const inactive = { ...row, active: false, jurisdiction_confirmed: false }
  assert.deepEqual(await make(page([unassigned])).directory({ assignment: 'unassigned' }), page([unassigned]))
  assert.deepEqual(await make(page([inactive])).directory({ assignment: 'assigned' }), page([inactive]))
  await assert.rejects(make(page([{ ...inactive, jurisdiction_confirmed: true }])).directory())
  await assert.rejects(make(page([{ ...unassigned, district_name: 'Karimnagar' }])).directory())
})

test('updates jurisdiction with PUT without modifying role or activation', async () => {
  const controller = new AbortController()
  const api = createStaffApi(async (path, options) => {
    assert.equal(path, '/staff/directory/22/jurisdiction')
    assert.deepEqual(options, { method: 'PUT', body: location, signal: controller.signal })
    return { status: 200, data: { jurisdiction } }
  })
  assert.deepEqual(await api.assignJurisdiction('22', location, { signal: controller.signal }), jurisdiction)
  await assert.rejects(noRequest().assignJurisdiction('22', { ...location, role_code: 'admin' }))
  await assert.rejects(make({ jurisdiction: { ...jurisdiction, user_id: '99' } }).assignJurisdiction('22', location))
})

test('rejects cancelled responses and preserves authorization errors from request', async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(make({ districts: ['Karimnagar'] }).districts({ signal: controller.signal }), { code: 'REQUEST_CANCELLED' })
  const denied = Object.assign(new Error('Denied'), { status: 403 })
  await assert.rejects(createStaffApi(async () => { throw denied }).directory(), error => error === denied)
})

const preview = {
  user_id: '22', role_code: 'field_engineer', active: true,
  open_complaints: [],
  open_work_orders: [{ work_order_id: '42', district_name: 'Karimnagar', status: 'in_progress' }],
  replacement_district: 'Karimnagar',
  replacement_candidates: [{ user_id: '23', first_name: 'Local', last_name: 'Engineer', district_name: 'Karimnagar' }],
}
test('reads open duties and eligible replacements only for the selected staff account', async () => {
  const api = createStaffApi(async (path, options) => {
    assert.equal(path, '/staff/directory/22/removal')
    assert.equal(options.method, 'GET')
    return { status: 200, data: preview }
  })
  assert.deepEqual(await api.removalPreview('22'), preview)
  await assert.rejects(make(preview).removalPreview('99'))
})
test('rejects duplicate duties, foreign replacements and closed records in removal preview', async () => {
  await assert.rejects(make({...preview, open_work_orders: [...preview.open_work_orders, ...preview.open_work_orders]}).removalPreview('22'))
  await assert.rejects(make({...preview, replacement_candidates: [{...preview.replacement_candidates[0], district_name:'Other'}]}).removalPreview('22'))
  await assert.rejects(make({...preview, open_work_orders: [{...preview.open_work_orders[0], status:'completed'}]}).removalPreview('22'))
})
test('preserves blocked legacy duties without inventing a district', async () => {
  const legacy = {...preview, open_work_orders:[{...preview.open_work_orders[0], district_name:null}],
    replacement_district:null, replacement_candidates:[]}
  assert.deepEqual(await make(legacy).removalPreview('22'), legacy)
})
test('removes staff with explicit reason and replacement without deleting their account', async () => {
  const result = {user_id:'22', role_code:'citizen', active:true, replacement_id:'23',
    complaints_transferred:0, work_orders_transferred:1}
  const api = createStaffApi(async (path, options) => {
    assert.equal(path, '/staff/directory/22/removal')
    assert.equal(options.method, 'POST')
    assert.deepEqual(options.body, {reason:'Staff transfer', replacement_id:'23'})
    return {status:200, data:result}
  })
  assert.deepEqual(await api.removeAccess('22',' Staff transfer ','23'),result)
  await assert.rejects(make({...result, role_code:'field_engineer'}).removeAccess('22','Staff transfer','23'))
  await assert.rejects(noRequest().removeAccess('22','Staff transfer','22'))
  await assert.rejects(noRequest().removeAccess('22','','23'))
})
test('idle staff removal uses null replacement and zero transferred duties', async () => {
  const result = {user_id:'22', role_code:'citizen', active:false, replacement_id:null,
    complaints_transferred:0, work_orders_transferred:0}
  assert.deepEqual(await make(result).removeAccess('22','No longer employed'),result)
  await assert.rejects(make({...result,work_orders_transferred:1}).removeAccess('22','No longer employed'))
})