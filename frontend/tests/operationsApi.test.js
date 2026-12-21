import test from 'node:test'
import assert from 'node:assert/strict'
import { createOperationsApi } from '../src/api/operationsApi.js'

const metadata = {
  is_demonstration: true, physical_control_enabled: false,
  real_world_validation: false, production_approved: false,
}
const t = '2026-12-19T09:00:00.000Z'
const complaint = {
  complaint_id: '42', network_id: 'custom_network_v1', zone_id: 'A', node_id: null,
  category: 'low_pressure', description: 'Demonstration issue', priority: 'medium',
  status: 'submitted', created_at: t, updated_at: t, closed_at: null, is_demonstration: true,
  latitude: null, longitude: null, district_name: 'Karimnagar', municipality: 'Test locality',
  assigned_officer_id: null, officer_assigned_at: null,
}
const complaintDetail = {
  metadata, complaint, history: [{ previous_status: null, new_status: 'submitted', changed_at: t }],
  linked_work_orders: [],
}
const work = {
  work_order_id: '12', network_id: complaint.network_id, pipe_id: 'P_A_H_1_1',
  title: 'Inspection', description: 'Demonstration inspection', work_type: 'inspection',
  priority: 'medium', status: 'assigned', scheduled_at: null, completed_at: null,
  created_at: t, updated_at: t, is_demonstration: true, district_name: 'Karimnagar', municipality: 'Test locality',
}
const workDetail = {
  metadata, work_order: work, history: [{ previous_status: null, new_status: 'assigned', changed_at: t }],
  assignments: [{ engineer_id: '9', first_name: 'Test', last_name: 'Engineer', assigned_at: t, ended_at: null }],
  inspections: [], linked_complaints: [{ complaint_id: complaint.complaint_id }],
}
const catalogue = {
  metadata, networks: [{ network_id: complaint.network_id }],
  zones: [{ network_id: complaint.network_id, zone_id: 'A' }],
  nodes: [{ network_id: complaint.network_id, zone_id: 'A', node_id: 'J_A_01_01' }],
  pipes: [], engineers: [], officers: [], service_district: null,
  districts: [{ district_name: 'Karimnagar' }, { district_name: 'Nizamabad' }],
}
const submit = { network_id: complaint.network_id, zone_id: 'A', category: 'low_pressure', description: complaint.description, district_name: complaint.district_name, municipality: complaint.municipality }
const make = (data, status = 200) => createOperationsApi(async () => ({ status, data }))

test('reads the authorized catalogue without inventing engineer or pipe records', async () => {
  const api = make(catalogue)
  const result = await api.catalogue()
  assert.deepEqual(result.engineers, [])
  assert.deepEqual(result.pipes, [])
  assert.equal(result.nodes[0].zone_id, 'A')
})
test('rejects invalid catalogue references and duplicate model IDs', async () => {
  await assert.rejects(make({ ...catalogue, nodes: [{ ...catalogue.nodes[0], zone_id: 'unknown' }] }).catalogue())
  await assert.rejects(make({ ...catalogue, networks: [...catalogue.networks, ...catalogue.networks] }).catalogue())
})
test('passes bounded pagination filters through authenticated GET', async () => {
  const controller = new AbortController()
  const api = createOperationsApi(async (path, args) => {
    assert.equal(path, '/operations/complaints')
    assert.equal(args.method, 'GET')
    assert.equal(args.signal, controller.signal)
    assert.deepEqual(args.query, { limit: '25', offset: '0', status: 'submitted' })
    return { status: 200, data: { metadata, rows: [complaint], total: 1, limit: 25, offset: 0 } }
  })
  const result = await api.list('complaints', { status: 'submitted' }, { signal: controller.signal })
  assert.equal(result.total, 1)
})
test('rejects mismatched pagination, duplicates and wrong status', async () => {
  const data = { metadata, rows: [complaint], total: 1, limit: 25, offset: 0 }
  await assert.rejects(make({ ...data, total: 2 }).list('complaints'))
  await assert.rejects(make({ ...data, rows: [complaint, complaint], total: 2 }).list('complaints'))
  await assert.rejects(make(data).list('complaints', { status: 'closed' }))
})
test('rejects invalid identifiers and pagination before requesting', async () => {
  const api = createOperationsApi(async () => assert.fail('Must not request'))
  for (const id of ['../42', '0', '9223372036854775808', 42]) {
    await assert.rejects(api.detail('complaints', id))
  }
  await assert.rejects(api.list('complaints', { limit: 101 }))
  await assert.rejects(api.list('workOrders', { status: 'submitted' }))
  await assert.rejects(api.mutate('closeComplaint', null, { remarks: 'test' }))
})
test('uses POST to submit a complaint with the original body and signal', async () => {
  const controller = new AbortController()
  const api = createOperationsApi(async (path, args) => {
    assert.equal(path, '/operations/complaints')
    assert.deepEqual(args, { method: 'POST', body: submit, signal: controller.signal })
    return { status: 201, data: complaintDetail }
  })
  assert.equal((await api.mutate('submitComplaint', null, submit, { signal: controller.signal })).complaint.complaint_id, '42')
})
test('rejects a response carrying another complaint identifier', async () => {
  await assert.rejects(make(complaintDetail).detail('complaints', '43'))
})
test('rejects unsafe metadata and non-demonstration records', async () => {
  await assert.rejects(make({ ...complaintDetail, metadata: { ...metadata, physical_control_enabled: true } }).detail('complaints', '42'))
  await assert.rejects(make({ ...complaintDetail, complaint: { ...complaint, is_demonstration: false } }).detail('complaints', '42'))
})
test('rejects incomplete coordinate pairs and broken status chains', async () => {
  await assert.rejects(make({ ...complaintDetail, complaint: { ...complaint, latitude: 17 } }).detail('complaints', '42'))
  await assert.rejects(make({ ...complaintDetail, history: [{ previous_status: 'assigned', new_status: 'submitted', changed_at: t }] }).detail('complaints', '42'))
})
test('loads work order and assigned engineer without fabricating inspection data', async () => {
  const result = await make(workDetail).detail('workOrders', '12')
  assert.equal(result.assignments[0].engineer_id, '9')
  assert.deepEqual(result.inspections, [])
})
test('requires expected mutation status and record state', async () => {
  await assert.rejects(make(complaintDetail, 200).mutate('submitComplaint', null, submit))
  await assert.rejects(make(complaintDetail, 200).mutate('reviewComplaint', '42', { priority: 'high', remarks: 'test review' }))
  const changed = {
    ...complaintDetail, complaint: { ...complaint, status: 'under_review' },
    history: [...complaintDetail.history, { previous_status: 'submitted', new_status: 'under_review', changed_at: t }],
  }
  const api = createOperationsApi(async (path, args) => {
    assert.equal(path, '/operations/complaints/42/review')
    assert.equal(args.method, 'POST')
    return { status: 200, data: changed }
  })
  assert.equal((await api.mutate('reviewComplaint', '42', { priority: 'medium', remarks: 'demo' })).complaint.status, 'under_review')
})
test('completion preserves recorded inspection and requires the completed state', async () => {
  const complete = {
    ...workDetail, work_order: { ...work, status: 'completed', completed_at: t },
    assignments: [{ ...workDetail.assignments[0], ended_at: t }],
    history: [...workDetail.history, { previous_status: 'assigned', new_status: 'in_progress', changed_at: t },
      { previous_status: 'in_progress', new_status: 'completed', changed_at: t }],
    inspections: [{ inspection_id: '27', findings: 'Review simulated evidence', condition_assessment: 'fair', follow_up_required: true, inspected_at: t }],
  }
  const api = createOperationsApi(async (path, args) => {
    assert.equal(path, '/operations/work-orders/12/complete')
    assert.equal(args.method, 'POST')
    return { status: 200, data: complete }
  })
  assert.equal((await api.mutate('completeWorkOrder', '12', { findings: 'Review simulated evidence', condition_assessment: 'fair', follow_up_required: true })).inspections[0].follow_up_required, true)
})
test('rejects cancelled responses', async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(make(catalogue).catalogue({ signal: controller.signal }), /cancelled/)
})

const localEngineer = { user_id: '9', first_name: 'Test', last_name: 'Engineer', district_name: 'Karimnagar', role_code: 'field_engineer' }
const localOfficer = { user_id: '25', first_name: 'Test', last_name: 'Officer', district_name: 'Karimnagar', role_code: 'municipality_officer' }

test('validates district catalogue and eligible staff roles', async () => {
  const data = { ...catalogue, engineers: [localEngineer], officers: [localOfficer] }
  const result = await make(data).catalogue()
  assert.equal(result.officers[0].district_name, 'Karimnagar')
  await assert.rejects(make({ ...data, districts: [...data.districts, data.districts[0]] }).catalogue())
  await assert.rejects(make({ ...data, officers: [{ ...localOfficer, district_name: 'Unknown' }] }).catalogue())
  await assert.rejects(make({ ...data, officers: [{ ...localOfficer, role_code: 'field_engineer' }] }).catalogue())
  await assert.rejects(make({ ...data, officers: [{ ...localOfficer, user_id: '9' }] }).catalogue())
})

test('rejects cross-district results for a confirmed officer catalogue', async () => {
  const data = { ...catalogue, engineers: [localEngineer], service_district: 'Karimnagar' }
  assert.equal((await make(data).catalogue()).service_district, 'Karimnagar')
  await assert.rejects(make({ ...data, engineers: [{ ...localEngineer, district_name: 'Nizamabad' }] }).catalogue())
  await assert.rejects(make({ ...data, officers: [localOfficer] }).catalogue())
  await assert.rejects(make({ ...data, service_district: 'Unknown' }).catalogue())
})

test('accepts legacy records without a location, rejects incomplete locations and routing pairs', async () => {
  const data = { ...complaintDetail, complaint: { ...complaint, district_name: null, municipality: null } }
  assert.equal((await make(data).detail('complaints', '42')).complaint.district_name, null)
  await assert.rejects(make({ ...data, complaint: { ...data.complaint, municipality: 'Test locality' } }).detail('complaints', '42'))
  await assert.rejects(make({ ...complaintDetail, complaint: { ...complaint, assigned_officer_id: '25' } }).detail('complaints', '42'))
  await assert.rejects(make({ ...data, complaint: { ...data.complaint, assigned_officer_id: '25', officer_assigned_at: t } }).detail('complaints', '42'))
  await assert.rejects(make({ ...workDetail, work_order: { ...work, district_name: null } }).detail('workOrders', '12'))
})

test('requires location in new complaints before requesting and checks the returned location', async () => {
  const api = createOperationsApi(async () => assert.fail('Must not request'))
  await assert.rejects(api.mutate('submitComplaint', null, { ...submit, district_name: '' }))
  await assert.rejects(api.mutate('submitComplaint', null, { ...submit, municipality: ' '.repeat(3) }))
  await assert.rejects(make({ ...complaintDetail, complaint: { ...complaint, district_name: 'Nizamabad' } }, 201).mutate('submitComplaint', null, submit))
})

test('routes a complaint via the explicit officer endpoint without changing its complaint status', async () => {
  const routed = { ...complaintDetail, complaint: { ...complaint, assigned_officer_id: '25', officer_assigned_at: t } }
  const api = createOperationsApi(async (path, args) => {
    assert.equal(path, '/operations/complaints/42/route')
    assert.deepEqual(args.body, { officer_id: '25' })
    assert.equal(args.method, 'POST')
    return { status: 200, data: routed }
  })
  const result = await api.mutate('routeComplaint', '42', { officer_id: '25' })
  assert.equal(result.complaint.status, 'submitted')
  assert.equal(result.complaint.assigned_officer_id, '25')
  await assert.rejects(make(routed).mutate('routeComplaint', '42', { officer_id: '26' }))
  await assert.rejects(make(complaintDetail).mutate('routeComplaint', '42', { officer_id: '25' }))
  const noRequest = createOperationsApi(async () => assert.fail('Must not request'))
  await assert.rejects(noRequest.mutate('routeComplaint', '42', { officer_id: '0' }))
  await assert.rejects(noRequest.mutate('routeComplaint', '42', { officer_id: '25', district_name: 'Karimnagar' }))
})

test('requires location for standalone work and verifies result', async () => {
  const body = {
    network_id: work.network_id, pipe_id: work.pipe_id, title: work.title,
    description: work.description, work_type: work.work_type, priority: work.priority,
    district_name: work.district_name, municipality: work.municipality, engineer_id: '9',
  }
  const api = createOperationsApi(async (path, args) => {
    assert.equal(path, '/operations/work-orders')
    assert.deepEqual(args.body, body)
    return { status: 201, data: { ...workDetail, linked_complaints: [] } }
  })
  assert.equal((await api.mutate('createWorkOrder', null, body)).work_order.district_name, 'Karimnagar')
  const noRequest = createOperationsApi(async () => assert.fail('Must not request'))
  await assert.rejects(noRequest.mutate('createWorkOrder', null, { ...body, municipality: null }))
  await assert.rejects(make({ ...workDetail, work_order: { ...work, district_name: 'Nizamabad' } }, 201).mutate('createWorkOrder', null, body))
})