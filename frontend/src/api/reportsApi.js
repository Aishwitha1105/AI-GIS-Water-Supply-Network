import { ApiError } from '../utils/apiError.js'

export const COMPLAINT_STATES=['submitted','under_review','assigned','in_progress','closed']
export const WORK_STATES=['pending','assigned','in_progress','completed','cancelled']
export const CATEGORIES=['no_water','low_pressure','water_quality','irregular_supply','visible_leakage','other']
export const WORK_TYPES=['inspection','preventive','corrective']
export const MODEL_STATES=['routine_monitoring','engineering_review_required','structural_dependency','service_critical']
const roles=['admin','municipality_officer']
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&
  Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))
const clean=v=>typeof v==='string'&&v.length>0&&v.length<=120&&v===v.trim()&&
  !Array.from(v).some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127)
const count=v=>Number.isSafeInteger(v)&&v>=0
const day=v=>typeof v==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(v)&&
  Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v
const timestamp=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(v)&&
  day(v.slice(0,10))&&Number.isFinite(Date.parse(v))&&Number(v.slice(11,13))<24
const bad=()=>{throw new ApiError('Invalid report filters.',{code:'INVALID_REPORT_FILTERS'})}
const ensure=ok=>{if(!ok)throw new ApiError('Unexpected report response.',{code:'INVALID_API_RESPONSE'})}
const sum=values=>values.reduce((n,v)=>n+v,0)
const checkedSum=(values,total)=>values.every(count)&&count(total)&&sum(values)===total
export function validateFilters(filters){
  if(!filters||typeof filters!=='object'||Array.isArray(filters)||
    ![null,Object.prototype].includes(Object.getPrototypeOf(filters))||
    Reflect.ownKeys(filters).some(k=>!['start_date','end_date','district_name'].includes(k))||
    !day(filters.start_date)||!day(filters.end_date))bad()
  const days=(Date.parse(filters.end_date)-Date.parse(filters.start_date))/86400000+1
  const district=filters.district_name
  if(days<1||days>366||(district!==undefined&&district!==null&&!clean(district)))bad()
  return {start_date:filters.start_date,end_date:filters.end_date,...(district==null?{}:{district_name:district})}
}
function months(start,end){
  const result=[],d=new Date(start.slice(0,7)+'-01T00:00:00Z')
  while(d.toISOString().slice(0,7)<=end.slice(0,7)){
    result.push(d.toISOString().slice(0,7));d.setUTCMonth(d.getUTCMonth()+1)
  }
  return result
}
export function validateCatalogue(data,role){
  ensure(roles.includes(role)&&exact(data,['role_code','confirmed_district','districts'])&&data.role_code===role&&
    Array.isArray(data.districts)&&data.districts.length<=100&&data.districts.every(clean)&&new Set(data.districts).size===data.districts.length)
  ensure(role==='admin'?data.confirmed_district===null:
    data.confirmed_district===null?data.districts.length===0:
      clean(data.confirmed_district)&&data.districts.length===1&&data.districts[0]===data.confirmed_district)
  return data
}
function validateCounts(record,states,total){
  ensure(exact(record,states)&&checkedSum(states.map(k=>record[k]),total))
}
function validateGroup(record,states,types,typeKey){
  ensure(exact(record,['total','statuses',typeKey])&&count(record.total))
  validateCounts(record.statuses,states,record.total)
  validateCounts(record[typeKey],types,record.total)
}
export function validateReport(data,role,query,catalogue){
  validateCatalogue(catalogue,role)
  const district=role==='admin'?query.district_name??null:catalogue.confirmed_district
  ensure(exact(data,['role_code','as_of','scope','period','complaints','work_orders','monthly','by_district','pipeline_assessments'])&&
    data.role_code===role&&timestamp(data.as_of)&&exact(data.scope,['district_name','timezone'])&&
    data.scope.district_name===district&&data.scope.timezone==='Asia/Kolkata'&&
    (role==='admin'||district!==null)&&exact(data.period,['start_date','end_date'])&&
    data.period.start_date===query.start_date&&data.period.end_date===query.end_date)
  validateGroup(data.complaints,COMPLAINT_STATES,CATEGORIES,'categories')
  validateGroup(data.work_orders,WORK_STATES,WORK_TYPES,'work_types')
  const expected=months(query.start_date,query.end_date)
  ensure(Array.isArray(data.monthly)&&data.monthly.length===expected.length&&data.monthly.every((r,i)=>
    exact(r,['month','complaints','work_orders'])&&r.month===expected[i]&&count(r.complaints)&&count(r.work_orders)))
  ensure(Array.isArray(data.by_district)&&data.by_district.length<=catalogue.districts.length+1)
  const seen=new Set()
  for(const row of data.by_district){
    ensure(exact(row,['district_name','complaints','work_orders'])&&
      (district!==null?row.district_name===district:row.district_name===null||catalogue.districts.includes(row.district_name))&&
      !seen.has(row.district_name)&&count(row.complaints)&&count(row.work_orders)&&(row.complaints>0||row.work_orders>0))
    seen.add(row.district_name)
  }
  for(const key of ['complaints','work_orders']){
    ensure(checkedSum(data.monthly.map(r=>r[key]),data[key].total)&&checkedSum(data.by_district.map(r=>r[key]),data[key].total))
  }
  if(role==='admin'){
    ensure(Array.isArray(data.pipeline_assessments)&&data.pipeline_assessments.length<=100)
    const networks=new Set()
    for(const row of data.pipeline_assessments){
      ensure(exact(row,['network_id','assessment_date','assessed_pipes',...MODEL_STATES])&&clean(row.network_id)&&day(row.assessment_date)&&
        checkedSum(MODEL_STATES.map(k=>row[k]),row.assessed_pipes)&&row.assessed_pipes>0&&!networks.has(row.network_id))
      networks.add(row.network_id)
    }
  }else ensure(data.pipeline_assessments===null)
  return data
}
export function createReportsApi(request){
  if(typeof request!=='function')throw new Error('Authenticated request function required.')
  async function get(path,query,signal){
    const response=await request('/reports/'+path,{method:'GET',...(query?{query}:{}),signal})
    if(signal?.aborted)throw new ApiError('Report request cancelled.',{code:'REQUEST_CANCELLED'})
    ensure(response?.status===200)
    return response.data
  }
  return Object.freeze({
    async catalogue(role,{signal}={}){
      if(!roles.includes(role))bad()
      return validateCatalogue(await get('catalogue',null,signal),role)
    },
    async summary(role,filters,catalogue,{signal}={}){
      if(!roles.includes(role))bad()
      validateCatalogue(catalogue,role)
      const query=validateFilters(filters)
      if(role==='municipality_officer'&&(!catalogue.confirmed_district||
        (query.district_name!==undefined&&query.district_name!==catalogue.confirmed_district)))bad()
      if(query.district_name!==undefined&&!catalogue.districts.includes(query.district_name))bad()
      return validateReport(await get('summary',query,signal),role,query,catalogue)
    }
  })
}

// Prefix potentially executable spreadsheet cells, quote all strings, and escape quotes.
export function csvCell(value){
  if(typeof value==='number'){
    if(!count(value))throw new Error('Invalid numeric CSV cell')
    return String(value)
  }
  let s=String(value??'')
  if(/^[\s\uFEFF]*[=+\-@]/u.test(s)||[9,10,13].includes(s.charCodeAt(0)))s="'"+s
  return '"'+s.replaceAll('"','""')+'"'
}
const csv=rows=>'\uFEFF'+rows.map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n'
export function operationsCsv(data){
  const scope=data.scope.district_name??'All project districts (including unlocated)'
  const prefix=[scope,data.period.start_date,data.period.end_date,data.scope.timezone,data.as_of,'Project service records']
  const rows=[['Scope','From date','To date','Timezone','Generated at (UTC)','Data context','Group','Record type','Metric','Count']]
  const push=(group,type,metric,n)=>rows.push([...prefix,group,type,metric,n])
  for(const [kind,group,typeKey] of [['Complaints',data.complaints,'categories'],['Work orders',data.work_orders,'work_types']]){
    push('Summary',kind,'Total created',group.total)
    for(const [state,n] of Object.entries(group.statuses))push('Current status',kind,state,n)
    for(const [type,n] of Object.entries(group[typeKey]))push('Category / type',kind,type,n)
  }
  for(const r of data.monthly){
    push('Creation month','Complaints',r.month,r.complaints)
    push('Creation month','Work orders',r.month,r.work_orders)
  }
  for(const r of data.by_district){
    push('District','Complaints',r.district_name??'Not recorded',r.complaints)
    push('District','Work orders',r.district_name??'Not recorded',r.work_orders)
  }
  return csv(rows)
}
export function pipelineCsv(data){
  if(!Array.isArray(data.pipeline_assessments)||data.role_code!=='admin')throw new Error('Model report not available')
  return csv([['Network','Assessment date','Data context','Assessed pipes',...MODEL_STATES],
    ...data.pipeline_assessments.map(r=>[r.network_id,r.assessment_date,'Stored synthetic hydraulic model assessment',r.assessed_pipes,
      ...MODEL_STATES.map(k=>r[k])])])
}