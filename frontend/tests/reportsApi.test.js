import test from 'node:test'
import assert from 'node:assert/strict'
import {createReportsApi,validateFilters,operationsCsv,pipelineCsv,csvCell} from '../src/api/reportsApi.js'
const role='admin',officer='municipality_officer',district='Karimnagar',other='Mancherial'
const cat={role_code:role,confirmed_district:null,districts:[district,other]}
const localCat={role_code:officer,confirmed_district:district,districts:[district]}
const period={start_date:'2026-01-31',end_date:'2026-02-01'}
const data={
  role_code:role,as_of:'2026-12-19T12:00:00.000Z',scope:{district_name:null,timezone:'Asia/Kolkata'},period,
  complaints:{total:3,statuses:{submitted:2,under_review:0,assigned:0,in_progress:0,closed:1},categories:{no_water:0,low_pressure:3,water_quality:0,irregular_supply:0,visible_leakage:0,other:0}},
  work_orders:{total:2,statuses:{pending:1,assigned:0,in_progress:0,completed:1,cancelled:0},work_types:{inspection:2,preventive:0,corrective:0}},
  monthly:[{month:'2026-01',complaints:1,work_orders:1},{month:'2026-02',complaints:2,work_orders:1}],
  by_district:[{district_name:district,complaints:2,work_orders:1},{district_name:null,complaints:1,work_orders:1}],
  pipeline_assessments:[{network_id:'custom_network_v1',assessment_date:'2025-12-31',assessed_pipes:217,routine_monitoring:196,engineering_review_required:15,structural_dependency:5,service_critical:1}]
}
const mock=(v,status=200)=>createReportsApi(async()=>({data:v,status}))
const invalid=fn=>assert.rejects(fn,e=>e.code==='INVALID_API_RESPONSE')
const bad=fn=>assert.rejects(fn,e=>e.code==='INVALID_REPORT_FILTERS')
const local={...data,role_code:officer,scope:{...data.scope,district_name:district},pipeline_assessments:null,
  by_district:[{district_name:district,complaints:3,work_orders:2}]}
test('catalogue is authenticated and reports support only administrator and municipality officer',async()=>{
  assert.throws(()=>createReportsApi())
  const ctrl=new AbortController()
  const api=createReportsApi(async(path,options)=>{
    assert.equal(path,'/reports/catalogue');assert.deepEqual(options,{method:'GET',signal:ctrl.signal})
    return {status:200,data:cat}
  })
  assert.deepEqual(await api.catalogue(role,{signal:ctrl.signal}),cat)
  await bad(()=>api.catalogue('citizen'))
  assert.deepEqual(await mock(localCat).catalogue(officer),localCat)
  assert.deepEqual(await mock({role_code:officer,confirmed_district:null,districts:[]}).catalogue(officer),
    {role_code:officer,confirmed_district:null,districts:[]})
})
test('rejects duplicate or foreign district catalogue, wrong role and private fields',async()=>{
  for(const c of [{...cat,districts:[district,district]},{...cat,user_id:'1'}, {...cat,confirmed_district:district},{...cat,role_code:officer}])
    await invalid(()=>mock(c).catalogue(role))
  await invalid(()=>mock({...localCat,districts:[district,other]}).catalogue(officer))
})
test('validates calendar dates, 366-day bound, strict fields and no identity selector',async()=>{
  for(const q of [{...period,start_date:'2026-02-30'},{...period,end_date:'2027-12-01'},{...period,end_date:'2026-01-30'},
    {...period,user_id:'1'},{...period,district_name:' '},{...period,district_name:[district]},{...period,role_code:role}])
    assert.throws(()=>validateFilters(q),e=>e.code==='INVALID_REPORT_FILTERS')
  assert.deepEqual(validateFilters({start_date:'2024-01-01',end_date:'2024-12-31'}),{start_date:'2024-01-01',end_date:'2024-12-31'})
})
test('passes exact report filters and cancellation signal without role or identity in URL',async()=>{
  const ctrl=new AbortController()
  const api=createReportsApi(async(path,opts)=>{
    assert.equal(path,'/reports/summary');assert.deepEqual(opts,{method:'GET',query:period,signal:ctrl.signal})
    return {status:200,data}
  })
  assert.deepEqual(await api.summary(role,period,cat,{signal:ctrl.signal}),data)
})
test('enforces confirmed officer scope and denies invalid district before requesting',async()=>{
  let calls=0
  const api=createReportsApi(async()=>{calls++;return {status:200,data:local}})
  await bad(()=>api.summary(officer,{...period,district_name:other},localCat))
  await bad(()=>api.summary(officer,period,{role_code:officer,confirmed_district:null,districts:[]}))
  await bad(()=>api.summary(role,{...period,district_name:'Unknown'},cat))
  assert.equal(calls,0)
  assert.deepEqual(await api.summary(officer,period,localCat),local)
  await invalid(()=>mock({...local,by_district:[{district_name:other,complaints:3,work_orders:2}]}).summary(officer,period,localCat))
  await invalid(()=>mock({...local,pipeline_assessments:data.pipeline_assessments}).summary(officer,period,localCat))
})
test('rejects totals, categories, missing states, unsafe counts and extra private data',async()=>{
  for(const c of [{...data.complaints,total:4},{...data.complaints,statuses:{...data.complaints.statuses,submitted:2.5}},
    {...data.complaints,categories:{...data.complaints.categories,low_pressure:'3'}},{...data.complaints,email:'test@example.invalid'}])
    await invalid(()=>mock({...data,complaints:c}).summary(role,period,cat))
  await invalid(()=>mock({...data,as_of:'2026-02-30T00:00:00Z'}).summary(role,period,cat))
  await invalid(()=>mock({...data,scope:{...data.scope,timezone:'UTC'}}).summary(role,period,cat))
})
test('checks exact month range, district uniqueness and scope reconciliation',async()=>{
  for(const monthly of [[...data.monthly].reverse(),[{...data.monthly[0],complaints:3},data.monthly[1]],[]])
    await invalid(()=>mock({...data,monthly}).summary(role,period,cat))
  for(const by_district of [[data.by_district[0],data.by_district[0]],[{district_name:'Unknown',complaints:3,work_orders:2}],[]])
    await invalid(()=>mock({...data,by_district}).summary(role,period,cat))
  await invalid(()=>mock(data).summary(role,{...period,district_name:district},cat))
})
test('empty report is valid with zero counts and complete zero-filled months',async()=>{
  const zero=x=>Object.fromEntries(Object.keys(x).map(k=>[k,0]))
  const empty={...data,complaints:{total:0,statuses:zero(data.complaints.statuses),categories:zero(data.complaints.categories)},
    work_orders:{total:0,statuses:zero(data.work_orders.statuses),work_types:zero(data.work_orders.work_types)},
    monthly:data.monthly.map(r=>({...r,complaints:0,work_orders:0})),by_district:[],pipeline_assessments:[]}
  assert.deepEqual(await mock(empty).summary(role,period,cat),empty)
})
test('rejects unrelated model data, duplicates and incorrect assessment totals',async()=>{
  const r=data.pipeline_assessments[0]
  for(const pipeline_assessments of [[{...r,assessed_pipes:216}],[r,r],[{...r,assessment_date:'2025-02-29'}],[{...r,live:true}]])
    await invalid(()=>mock({...data,pipeline_assessments}).summary(role,period,cat))
})
test('exports separate service/model CSV files with context, count and formula protection',()=>{
  const service=operationsCsv(data),model=pipelineCsv(data)
  assert.ok(service.startsWith('\uFEFF"Scope"'))
  assert.ok(service.includes('"Asia/Kolkata"'))
  assert.ok(service.includes('"Current status","Complaints","closed",1'))
  assert.ok(service.includes('"Not recorded"'))
  assert.ok(!service.includes('custom_network_v1'))
  assert.ok(model.includes('"custom_network_v1","2025-12-31","Stored synthetic hydraulic model assessment",217,196,15,5,1'))
  assert.ok(!model.includes('Karimnagar'))
  assert.throws(()=>pipelineCsv(local))
  for(const value of ['=1+1',' +1','-2','@test','\ttext','\ntext'])assert.ok(csvCell(value).startsWith('"\''))
  assert.equal(csvCell('a"b,c'),'"a""b,c"')
})
test('preserves authorization errors and cancellation; wrong status rejected',async()=>{
  await invalid(()=>mock(data,201).summary(role,period,cat))
  const ctrl=new AbortController();ctrl.abort()
  await assert.rejects(()=>mock(data).summary(role,period,cat,{signal:ctrl.signal}),e=>e.code==='REQUEST_CANCELLED')
  const denied=Object.assign(new Error('Denied'),{status:403})
  await assert.rejects(()=>createReportsApi(async()=>{throw denied}).summary(role,period,cat),e=>e===denied)
})