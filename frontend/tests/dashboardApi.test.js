import test from 'node:test'
import assert from 'node:assert/strict'
import { createDashboardApi } from '../src/api/dashboardApi.js'

const time = '2026-12-19T12:00:00.000Z'
const emptyComplaints = () => ({total:0,submitted:0,under_review:0,assigned:0,in_progress:0,closed:0})
const emptyWork = () => ({total:0,pending:0,assigned:0,in_progress:0,completed:0,cancelled:0})
function fixture(role='citizen', district=null) {
  const admin=role==='admin', officer=role==='municipality_officer', engineer=role==='field_engineer'
  const available=!officer||district!==null
  return {role_code:role,as_of:time,
    scope:{kind:{admin:'all_project_records',municipality_officer:'service_district',field_engineer:'assignment_history',citizen:'own_complaints'}[role],district_name:district},
    complaints:available?emptyComplaints():null,work_orders:(admin||engineer||officer&&available)?emptyWork():null,
    my_routed_open:officer&&available?0:null,
    current_assignments:engineer?{pending:0,assigned:0,in_progress:0,inspections_recorded:0}:null,
    accounts:admin?{active_citizens:0,active_staff:0,unassigned_staff:0,pending_applications:0}:null,
    active_notices:admin||officer&&available?0:null,staff_application_status:null,
    network:role==='citizen'?null:{networks:1,zones:5,nodes:136,pipes:217,tanks:5,pumps:5},
    pipeline_assessments:admin||engineer?[{network_id:'custom_network_v1',assessment_date:'2025-12-31',
      assessed_pipes:217,routine_monitoring:196,engineering_review_required:15,structural_dependency:5,service_critical:1}]:null,
    recent_complaints:[],recent_work_orders:[]}
}
const response=(data,status=200)=>createDashboardApi(async()=>({status,data}))
const invalid=fn=>assert.rejects(fn,e=>e.code==='INVALID_API_RESPONSE')
function addComplaint(data,id='9223372036854775807'){
  data.complaints.total++;data.complaints.submitted++;
  data.recent_complaints.push({complaint_id:id,category:'low_pressure',priority:'medium',status:'submitted',updated_at:time})
}
test('uses authenticated GET without allowing role or district in the URL',async()=>{
  const controller=new AbortController()
  const data=fixture('admin')
  const api=createDashboardApi(async(path,options)=>{
    assert.equal(path,'/dashboard/overview')
    assert.deepEqual(options,{method:'GET',signal:controller.signal})
    return {status:200,data}
  })
  assert.deepEqual(await api.getOverview('admin',{signal:controller.signal}),data)
})
test('validates all four roles and their scope',async()=>{
  for(const [role,district] of [['admin',null],['municipality_officer','Karimnagar'],['field_engineer','Karimnagar'],['citizen',null]]){
    const data=fixture(role,district);assert.deepEqual(await response(data).getOverview(role),data)
  }
})
test('distinguishes unconfirmed district unavailable data from actual zeros',async()=>{
  const data=fixture('municipality_officer')
  assert.equal((await response(data).getOverview(data.role_code)).complaints,null)
  data.complaints=emptyComplaints()
  await invalid(()=>response(data).getOverview(data.role_code))
})
test('rejects role mismatch and private or unexpected fields',async()=>{
  await invalid(()=>response(fixture('admin')).getOverview('citizen'))
  const data=fixture();data.password_hash='private'
  await invalid(()=>response(data).getOverview('citizen'))
  delete data.password_hash;data.accounts={active_citizens:10}
  await invalid(()=>response(data).getOverview('citizen'))
})
test('rejects invalid role before requesting and incorrect HTTP status',async()=>{
  let called=false
  const api=createDashboardApi(async()=>{called=true})
  await assert.rejects(()=>api.getOverview('unknown'),e=>e.code==='INVALID_DASHBOARD_REQUEST')
  assert.equal(called,false)
  await invalid(()=>response(fixture(),201).getOverview('citizen'))
})
test('reconciles counts and rejects negative, fractional or numeric string counts',async()=>{
  for(const v of [-1,1.5,'0',5]){
    const data=fixture();data.complaints.total=v
    await invalid(()=>response(data).getOverview('citizen'))
  }
})
test('keeps assignment history separate and validates current assignment subset',async()=>{
  const data=fixture('field_engineer','Karimnagar')
  data.current_assignments.assigned=1
  await invalid(()=>response(data).getOverview('field_engineer'))
  data.current_assignments.assigned=0;data.current_assignments.inspections_recorded=3
  assert.equal((await response(data).getOverview('field_engineer')).current_assignments.inspections_recorded,3)
})
test('checks model date and category totals without converting calendar dates',async()=>{
  const data=fixture('admin')
  data.pipeline_assessments[0].assessment_date='2025-02-30'
  await invalid(()=>response(data).getOverview('admin'))
  data.pipeline_assessments[0].assessment_date='2025-12-31'
  data.pipeline_assessments[0].service_critical=2
  await invalid(()=>response(data).getOverview('admin'))
})
test('preserves exact bigint identities, rejects duplicates and extra recent-row fields',async()=>{
  const data=fixture();addComplaint(data)
  assert.equal((await response(data).getOverview('citizen')).recent_complaints[0].complaint_id,'9223372036854775807')
  addComplaint(data);await invalid(()=>response(data).getOverview('citizen'))
  data.recent_complaints[1].complaint_id='2';data.recent_complaints[1].email='private'
  await invalid(()=>response(data).getOverview('citizen'))
})
test('rejects rows exceeding totals and invalid timestamps',async()=>{
  const data=fixture();addComplaint(data)
  data.recent_complaints[0].updated_at='2026-02-30T12:00:00Z'
  await invalid(()=>response(data).getOverview('citizen'))
  data.recent_complaints[0].updated_at=time;data.complaints.total=0;data.complaints.submitted=0
  await invalid(()=>response(data).getOverview('citizen'))
})
test('honors cancellation and preserves server authorization errors',async()=>{
  const controller=new AbortController();controller.abort()
  await assert.rejects(()=>response(fixture()).getOverview('citizen',{signal:controller.signal}),e=>e.code==='REQUEST_CANCELLED')
  const error=Object.assign(new Error('Session revoked'),{status:401})
  await assert.rejects(()=>createDashboardApi(async()=>{throw error}).getOverview('citizen'),e=>e===error)
})