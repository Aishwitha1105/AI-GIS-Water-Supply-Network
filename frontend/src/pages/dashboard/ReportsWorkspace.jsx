import { useEffect, useMemo, useState } from 'react'
import { Download, RefreshCw, ClipboardList } from 'lucide-react'
import { useAuth } from '../../hooks/useAuth.js'
import {
  createReportsApi, validateFilters, operationsCsv, pipelineCsv,
  COMPLAINT_STATES, WORK_STATES, CATEGORIES, WORK_TYPES, MODEL_STATES,
} from '../../api/reportsApi.js'
import './ReportsWorkspace.css'

const LABELS={
  submitted:'Submitted',under_review:'Under review',assigned:'Assigned',in_progress:'In progress',closed:'Closed',
  pending:'Pending',completed:'Completed',cancelled:'Cancelled',
  no_water:'No water',low_pressure:'Low pressure',water_quality:'Water quality',irregular_supply:'Irregular supply',
  visible_leakage:'Visible leakage',other:'Other',inspection:'Inspection',preventive:'Preventive',corrective:'Corrective',
  routine_monitoring:'Routine monitoring',engineering_review_required:'Engineering review',
  structural_dependency:'Structural dependency',service_critical:'Service critical',
}
const fmt=v=>new Intl.NumberFormat('en-IN').format(v)
const monthLabel=v=>new Intl.DateTimeFormat('en-IN',{month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(v+'-01T00:00:00Z'))
const timeLabel=v=>new Intl.DateTimeFormat('en-IN',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kolkata'}).format(new Date(v))
function defaultDates(){
  const parts=new Intl.DateTimeFormat('en-CA',{year:'numeric',month:'2-digit',day:'2-digit',timeZone:'Asia/Kolkata'}).formatToParts(new Date())
  const get=type=>parts.find(p=>p.type===type).value
  const end=get('year')+'-'+get('month')+'-'+get('day')
  return {start_date:new Date(Date.parse(end)-29*86400000).toISOString().slice(0,10),end_date:end}
}
function errorMessage(e){
  if(e?.code==='DISTRICT_NOT_CONFIRMED')return 'Your service district must be confirmed by an administrator before you can view reports.'
  if(e?.status===401||e?.code==='TOKEN_REVOKED')return 'Your session has changed. Please sign in again.'
  if(e?.status===403)return 'You do not have access to this report. Refresh your district settings.'
  if(e?.status===429)return 'Too many requests. Please wait a moment and try again.'
  if(e?.code==='INVALID_REPORT_FILTERS')return 'Choose valid dates (up to 366 days) and an available district.'
  return 'Unable to load the report. Refresh to try again.'
}
function download(name,content){
  const url=URL.createObjectURL(new Blob([content],{type:'text/csv;charset=utf-8'}))
  try{
    const a=document.createElement('a')
    a.href=url
    a.download=name
    document.body.appendChild(a)
    try{a.click()}finally{a.remove()}
  }finally{window.setTimeout(()=>URL.revokeObjectURL(url),1000)}
}
function Breakdown({title,values,keys,total,color}){
  return <section className="rp-card">
    <h3>{title}</h3>
    <div className="rp-breakdown">
      {keys.map(key=><div key={key} className="rp-bar-row">
        <div><span>{LABELS[key]}</span><strong>{fmt(values[key])}</strong></div>
        <div className="rp-track" aria-hidden="true"><span className={color} style={{width:(total?values[key]/total*100:0)+'%'}}/></div>
      </div>)}
    </div>
  </section>
}
function Monthly({rows}){
  const max=Math.max(1,...rows.flatMap(r=>[r.complaints,r.work_orders]))
  return <section className="rp-card">
    <h3>Monthly activity</h3>
    <p className="rp-muted">Records created during the selected dates.</p>
    <div className="rp-legend"><span><i className="rp-teal"/>Complaints</span><span><i className="rp-violet"/>Work orders</span></div>
    <div className="rp-months">
      {rows.map(r=><div className="rp-month" key={r.month}>
        <strong>{monthLabel(r.month)}</strong>
        <div className="rp-month-pair">
          {[['complaints','rp-teal','Complaints'],['work_orders','rp-violet','Work orders']].map(([key,color,label])=>
            <div key={key} className="rp-month-series" aria-label={label+': '+fmt(r[key])}>
              <div className="rp-track" aria-hidden="true"><span className={color} style={{width:r[key]/max*100+'%'}}/></div>
              <span>{fmt(r[key])}</span>
            </div>)}
        </div>
      </div>)}
    </div>
  </section>
}
function Result({data,onDownload,onModelDownload}){
  const c=data.complaints,w=data.work_orders
  const metrics=[['Complaints received',c.total],['Complaints closed',c.statuses.closed],
    ['Work orders created',w.total],['Work orders completed',w.statuses.completed]]
  return <>
    <section className="rp-summary-head">
      <div><h3>{data.scope.district_name??'All project districts'}</h3>
        <p>{data.period.start_date} to {data.period.end_date} · IST</p>
        <p className="rp-muted">Updated {timeLabel(data.as_of)} IST</p></div>
      <button type="button" className="rp-primary" onClick={onDownload}><Download size={16} aria-hidden="true"/> Download service CSV</button>
    </section>
    <p className="rp-note">Counts cover project records created in this date range. Progress reflects their current status.</p>
    <div className="rp-metrics">{metrics.map(([name,value])=><article key={name}><span>{name}</span><strong>{fmt(value)}</strong></article>)}</div>
    <Monthly rows={data.monthly}/>
    <div className="rp-pair">
      <Breakdown title="Complaint progress" values={c.statuses} keys={COMPLAINT_STATES} total={c.total} color="rp-teal"/>
      <Breakdown title="Maintenance progress" values={w.statuses} keys={WORK_STATES} total={w.total} color="rp-violet"/>
      <Breakdown title="Reported water issues" values={c.categories} keys={CATEGORIES} total={c.total} color="rp-teal"/>
      <Breakdown title="Maintenance types" values={w.work_types} keys={WORK_TYPES} total={w.total} color="rp-violet"/>
    </div>
    <section className="rp-card"><h3>District activity</h3>
      {data.by_district.length===0?<p className="rp-muted">No matching records.</p>:
        <div className="rp-table-wrap"><table className="rp-table">
          <thead><tr><th scope="col">District</th><th scope="col">Complaints</th><th scope="col">Work orders</th></tr></thead>
          <tbody>{data.by_district.map(r=><tr key={r.district_name??'__unlocated'}><th scope="row">{r.district_name??'Not recorded (older records)'}</th>
            <td>{fmt(r.complaints)}</td><td>{fmt(r.work_orders)}</td></tr>)}</tbody>
          <tfoot><tr><th scope="row">Total</th><td>{fmt(c.total)}</td><td>{fmt(w.total)}</td></tr></tfoot>
        </table></div>}
    </section>
    {data.pipeline_assessments!==null&&<section className="rp-card">
      <div className="rp-section-title"><h3>Pipeline assessment summary</h3>
        <button type="button" className="rp-secondary" disabled={!data.pipeline_assessments.length} onClick={onModelDownload}>
          <Download size={16} aria-hidden="true"/> Download model CSV
        </button></div>
      <p className="rp-muted">Latest stored hydraulic-model assessments for each model network. The service dates and district filter do not change these results.</p>
      {data.pipeline_assessments.length===0?<p>No stored assessments are available.</p>:
        data.pipeline_assessments.map(r=><article className="rp-model" key={r.network_id}>
          <h4>{r.network_id}</h4><p>{r.assessment_date} · {fmt(r.assessed_pipes)} assessed pipes</p>
          <dl>{MODEL_STATES.map(k=><div key={k}><dt>{LABELS[k]}</dt><dd>{fmt(r[k])}</dd></div>)}</dl>
        </article>)}
    </section>}
  </>
}
function ReportsContent({user,request}){
  const role=user.role_code
  const api=useMemo(()=>createReportsApi(request),[request])
  const [revision,setRevision]=useState(0)
  const [draft,setDraft]=useState(()=>({...defaultDates(),district_name:''}))
  const [applied,setApplied]=useState(()=>({...defaultDates(),district_name:''}))
  const [catalogueState,setCatalogueState]=useState(null)
  const [reportState,setReportState]=useState(null)
  const [message,setMessage]=useState('')
  const catKey=useMemo(()=>({api,role,revision}),[api,role,revision])
  useEffect(()=>{
    const ctrl=new AbortController()
    async function load(){
      try{
        const data=await catKey.api.catalogue(catKey.role,{signal:ctrl.signal})
        if(!ctrl.signal.aborted)setCatalogueState({key:catKey,data})
      }catch(e){
        if(!ctrl.signal.aborted)setCatalogueState({key:catKey,error:errorMessage(e)})
      }
    }
    void load()
    return ()=>ctrl.abort()
  },[catKey])
  const currentCat=catalogueState?.key===catKey?catalogueState:null
  const cat=currentCat?.data
  const reportKey=useMemo(()=>{
    if(!cat||(role==='municipality_officer'&&!cat.confirmed_district))return null
    return {api,role,cat,filters:{start_date:applied.start_date,end_date:applied.end_date,
      ...(role==='admin'&&applied.district_name?{district_name:applied.district_name}:{})}}
  },[api,role,cat,applied])
  useEffect(()=>{
    if(!reportKey)return undefined
    const ctrl=new AbortController()
    async function load(){
      try{
        const data=await reportKey.api.summary(reportKey.role,reportKey.filters,reportKey.cat,{signal:ctrl.signal})
        if(!ctrl.signal.aborted)setReportState({key:reportKey,data})
      }catch(e){
        if(!ctrl.signal.aborted)setReportState({key:reportKey,error:errorMessage(e)})
      }
    }
    void load()
    return ()=>ctrl.abort()
  },[reportKey])
  const currentReport=reportKey&&reportState?.key===reportKey?reportState:null
  const data=currentReport?.data
  const loading=!!reportKey&&!currentReport
  const refresh=()=>{setMessage('');setRevision(v=>v+1)}
  function apply(event){
    event.preventDefault()
    try{
      const filters=validateFilters({start_date:draft.start_date,end_date:draft.end_date,...(draft.district_name?{district_name:draft.district_name}:{})})
      if(filters.district_name&&!cat.districts.includes(filters.district_name))throw new Error('Invalid district')
      setApplied({...filters,district_name:filters.district_name??''});setMessage('')
    }catch{setMessage('Select valid dates within 366 days and an available district.')}
  }
  function exportReport(model){
    try{
      const name=model?'pipeline-assessments.csv':'water-service-report-'+data.period.start_date+'-to-'+data.period.end_date+'.csv'
      download(name,model?pipelineCsv(data):operationsCsv(data))
      setMessage('')
    }catch{setMessage('The download could not be prepared. Try again.')}
  }
  return <div className="rp-root">
    <header className="rp-header"><div><h2><ClipboardList size={23} aria-hidden="true"/> Reports and statistics</h2>
      <p>Review complaints, maintenance and district activity.</p></div>
      <button type="button" className="rp-secondary" onClick={refresh}><RefreshCw size={16} aria-hidden="true"/> Refresh</button>
    </header>
    {message&&<p className="rp-error" role="alert">{message}</p>}
    {!currentCat&&<p role="status" className="rp-note">Loading report settings…</p>}
    {currentCat?.error&&<p className="rp-error" role="alert">{currentCat.error}</p>}
    {cat&&role==='municipality_officer'&&!cat.confirmed_district&&<p className="rp-note" role="status">Ask your administrator to confirm your service district before generating reports.</p>}
    {cat&&(role==='admin'||cat.confirmed_district)&&<form className="rp-card rp-filter" onSubmit={apply}>
      <label>From date<input type="date" min="2000-01-01" max="2099-12-31" required value={draft.start_date} onChange={e=>setDraft(v=>({...v,start_date:e.target.value}))}/></label>
      <label>To date<input type="date" min={draft.start_date||'2000-01-01'} max="2099-12-31" required value={draft.end_date} onChange={e=>setDraft(v=>({...v,end_date:e.target.value}))}/></label>
      {role==='admin'?<label>Service district<select value={draft.district_name} onChange={e=>setDraft(v=>({...v,district_name:e.target.value}))}>
        <option value="">All districts</option>{cat.districts.map(d=><option key={d} value={d}>{d}</option>)}</select></label>:
        <label>Service district<input readOnly value={cat.confirmed_district}/></label>}
      <button type="submit" className="rp-primary">Generate report</button>
    </form>}
    {loading&&<p role="status" className="rp-note">Loading report…</p>}
    {currentReport?.error&&<p className="rp-error" role="alert">{currentReport.error}</p>}
    {data&&<Result data={data} onDownload={()=>exportReport(false)} onModelDownload={()=>exportReport(true)}/>}
  </div>
}
export default function ReportsWorkspace(){
  const {user,request,isAuthenticated}=useAuth()
  if(!isAuthenticated||!user||!['admin','municipality_officer'].includes(user.role_code)||typeof request!=='function')
    return <p role="status">Reports are available to authorized administrators and municipality officers.</p>
  return <ReportsContent key={String(user.user_id)+':'+user.role_code} user={user} request={request}/>
}