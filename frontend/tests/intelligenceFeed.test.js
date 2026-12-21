import test from 'node:test'
import assert from 'node:assert/strict'
import { buildIntelligenceItems } from '../src/features/dashboard/intelligenceFeed.js'

const modules = ['complaints','tracking','staff_admin','staff_jurisdiction','staff_application','maintenance','alerts','analytics']
  .map(id => ({ id }))
const common = {
  scope: { district_name: null },
  complaints: { total: 3, submitted: 2, under_review: 0, assigned: 1, in_progress: 0, closed: 0 },
  work_orders: { total: 1, pending: 0, assigned: 1, in_progress: 0, completed: 0, cancelled: 0 },
  accounts: { pending_applications: 0, unassigned_staff: 2 },
  active_notices: 0,
  pipeline_assessments: [{ assessment_date: '2025-12-31', engineering_review_required: 15, service_critical: 1 }],
  current_assignments: null,
  staff_application_status: null,
  my_routed_open: null,
}
const build = (role, changes = {}, allowed = modules) =>
  buildIntelligenceItems({ ...common, role_code: role, ...changes }, allowed)
const get = (items, id) => items.find(item => item.id === id)

test('administrator feed reflects existing records and correctly preserves zero', () => {
  const result = build('admin')
  assert.equal(get(result,'review').value,2)
  assert.equal(get(result,'applications').value,0)
  assert.equal(get(result,'districts').value,2)
  assert.equal(get(result,'work').value,1)
  assert.equal(get(result,'notices').value,0)
  assert.equal(get(result,'model-review').value,15)
  assert.match(get(result,'model-review').description,/2025-12-31.*not a live fault report/)
})
test('confirmed officer only receives district service and routed counts', () => {
  const result = build('municipality_officer', {
    scope: { district_name: 'Mahabubnagar' }, my_routed_open: 1, active_notices: 2,
  })
  assert.equal(get(result,'routed').value,1)
  assert.equal(get(result,'notices').value,2)
  assert.equal(get(result,'applications'),undefined)
  assert.equal(get(result,'model-review'),undefined)
})
test('unconfirmed officer does not see invented zero district data', () => {
  const result = build('municipality_officer', { complaints: null, work_orders: null, active_notices: null })
  assert.equal(result.length,1)
  assert.equal(result[0].value,'Not confirmed')
})
test('engineer sees current assignments rather than district work totals', () => {
  const result = build('field_engineer', {
    current_assignments: { pending: 1, assigned: 2, in_progress: 3, inspections_recorded: 4 },
  })
  assert.equal(get(result,'assigned').value,3)
  assert.equal(get(result,'progress').value,3)
  assert.equal(get(result,'inspections').value,4)
  assert.equal(get(result,'work'),undefined)
  assert.equal(get(result,'notices'),undefined)
})
test('citizen sees own complaint and application status only', () => {
  const result = build('citizen', { staff_application_status: 'pending', complaints: { total: 5, closed: 2 } })
  assert.equal(get(result,'open').value,3)
  assert.equal(get(result,'closed').value,2)
  assert.equal(get(result,'application').value,'Pending')
  assert.deepEqual(result.map(item=>item.id),['open','closed','application'])
})
test('missing stored assessments are not represented as zero faults', () => {
  const result = build('admin', { pipeline_assessments: [] })
  assert.equal(get(result,'model-empty').value,'Not available')
  assert.equal(get(result,'model-review'),undefined)
})
test('dated model results from several networks are summed with date range', () => {
  const result = build('admin', { pipeline_assessments: [
    { assessment_date:'2025-12-31', engineering_review_required:15, service_critical:1 },
    { assessment_date:'2025-12-30', engineering_review_required:3, service_critical:2 },
  ] })
  assert.equal(get(result,'model-review').value,18)
  assert.equal(get(result,'model-critical').value,3)
  assert.match(get(result,'model-review').description,/2025-12-30 to 2025-12-31/)
})
test('navigation links are restricted to the existing role menu', () => {
  const result = build('admin',{},[{id:'complaints'}])
  assert.equal(get(result,'review').moduleId,'complaints')
  for (const item of result.filter(row=>row.id!=='review')) assert.equal(item.moduleId,null)
})