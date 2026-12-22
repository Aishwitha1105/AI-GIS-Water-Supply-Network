import { useEffect, useMemo, useState } from 'react'
import { ArrowUpRight, RefreshCw, ClipboardList, Users, Wrench, Droplets, MapPin, Bell, Network } from 'lucide-react'
import { useAuth } from '../../hooks/useAuth.js'
import { createDashboardApi, COMPLAINT_STATES, WORK_STATES } from '../../api/dashboardApi.js'
import './DashboardOverview.css'

const TITLES = {
  admin: 'System overview',
  municipality_officer: 'District service overview',
  field_engineer: 'My field operations',
  citizen: 'My water services',
}
const LINKS = {
  admin: ['network', 'analytics', 'regional', 'climate_research', 'allocation', 'hydraulic', 'complaints', 'maintenance'],
  municipality_officer: ['regional', 'climate_research', 'demand', 'allocation', 'hydraulic', 'complaints', 'maintenance', 'alerts'],
  field_engineer: ['maintenance', 'complaints', 'staff_jurisdiction', 'network', 'monitoring', 'analytics'],
  citizen: ['complaints', 'tracking', 'supply', 'alerts', 'staff_application', 'profile'],
}
const ICONS = { staff_admin: Users, users: Users, complaints: ClipboardList, tracking: ClipboardList,
  maintenance: Wrench, alerts: Bell, supply: Droplets, network: Network, staff_jurisdiction: MapPin }
const LABELS = { no_water: 'No water', low_pressure: 'Low pressure', irregular_supply: 'Irregular supply',
  water_quality: 'Water quality', visible_leakage: 'Visible leakage', under_review: 'Under review',
  in_progress: 'In progress', routine_monitoring: 'Routine monitoring', engineering_review_required: 'Engineering review',
  structural_dependency: 'Structural dependency', service_critical: 'Service critical' }
const label = v => LABELS[v] || v.replaceAll('_',' ').replace(/^./,c=>c.toUpperCase())
const number = value => new Intl.NumberFormat().format(value)
const date = value => new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(new Date(value))
const open = data => data.total - data.closed
function errorMessage(error) {
  if(error?.status===401 || error?.code==='TOKEN_REVOKED') return 'Your session has changed. Sign in again.'
  if(error?.status===403) return 'You do not have access to this overview.'
  if(error?.status===429) return 'Too many requests. Try again shortly.'
  return 'Unable to load your overview. Retry to retrieve the latest records.'
}
function useOverview(request, userId, role, revision) {
  const identity = useMemo(()=>({request,userId,role,revision}),[request,userId,role,revision])
  const [result,setResult] = useState(null)
  useEffect(()=>{
    const controller = new AbortController()
    async function load(){
      try{
        const data = await createDashboardApi(identity.request).getOverview(identity.role,{signal:controller.signal})
        if(!controller.signal.aborted)setResult({identity,status:'success',data})
      }catch(error){
        if(!controller.signal.aborted)setResult({identity,status:'error',message:errorMessage(error)})
      }
    }
    void load()
    return ()=>controller.abort()
  },[identity])
  return result?.identity===identity?result:{status:'loading'}
}
function Metric({ title, value, description, moduleId, navigate, icon: Icon }) {
  return <article className="ov-metric">
    {Icon && <Icon size={21} aria-hidden="true" className="ov-metric-icon" />}
    <span>{title}</span><strong>{number(value)}</strong>
    {description && <p>{description}</p>}
    {moduleId && <button type="button" className="ov-inline" onClick={()=>navigate(moduleId)}>
      View details <ArrowUpRight size={14} aria-hidden="true" />
    </button>}
  </article>
}
function StatusBreakdown({ title, summary, states, moduleId, navigate }) {
  return <section className="ov-card">
    <div className="ov-section-head"><h3>{title}</h3>
      <button type="button" className="ov-inline" onClick={()=>navigate(moduleId)}>View all <ArrowUpRight size={14} aria-hidden="true" /></button>
    </div>
    <p className="ov-muted">{number(summary.total)} total records</p>
    {summary.total===0 ? <p className="ov-empty">No records yet.</p> :
      <div className="ov-breakdown">
        {states.map(state=><div className="ov-bar-row" key={state}>
          <span>{label(state)}</span><strong>{number(summary[state])}</strong>
          <div className="ov-bar-track" aria-hidden="true"><div className={'ov-bar ov-'+state} style={{width:(summary[state]/summary.total*100)+'%'}} /></div>
        </div>)}
      </div>}
  </section>
}
function Recent({ items, complaints, moduleId, navigate }) {
  const id = complaints?'complaint_id':'work_order_id'
  return <section className="ov-card">
    <div className="ov-section-head"><h3>{complaints?'Recent complaints':'Recent work orders'}</h3>
      <button className="ov-inline" type="button" onClick={()=>navigate(moduleId)}>Open records <ArrowUpRight size={14} aria-hidden="true" /></button>
    </div>
    {items.length===0 ? <p className="ov-empty">No matching records yet.</p> :
      <ul className="ov-records">{items.map(item=><li key={item[id]}>
        <div><strong>#{item[id]} · {label(complaints?item.category:item.work_type)}</strong>
          <span className="ov-muted">{date(item.updated_at)}</span></div>
        <span className={'ov-status ov-status-'+item.status}>{label(item.status)}</span>
      </li>)}</ul>}
  </section>
}
function ModelOverview({data,navigate}) {
  if(!data.network)return null
  const keys=['networks','zones','nodes','pipes','tanks','pumps']
  const fields=['routine_monitoring','engineering_review_required','structural_dependency','service_critical']
  return <section className="ov-card ov-model">
    <div className="ov-section-head"><h3>Water network</h3>
      <button className="ov-inline" type="button" onClick={()=>navigate('network')}>Open network map <ArrowUpRight size={14} aria-hidden="true" /></button></div>
    <p className="ov-muted">Simulated network assets</p>
    <dl className="ov-assets">{keys.map(key=><div key={key}><dt>{label(key)}</dt><dd>{number(data.network[key])}</dd></div>)}</dl>
    {data.pipeline_assessments!==null&&<>
      <div className="ov-section-head"><h4>Pipeline assessment</h4>
        <button className="ov-inline" type="button" onClick={()=>navigate('analytics')}>Pipeline inspection <ArrowUpRight size={14} aria-hidden="true" /></button></div>
      {data.pipeline_assessments.length===0?<p className="ov-empty">No assessments are available.</p>:
        data.pipeline_assessments.map(row=><article className="ov-assessment" key={row.network_id}>
          <h4>{row.network_id === 'custom_network_v1' ? 'Water supply network' : row.network_id}</h4><p className="ov-muted">{row.assessment_date} · {number(row.assessed_pipes)} assessed pipes</p>
          <dl className="ov-assets">{fields.map(key=><div key={key}><dt>{label(key)}</dt><dd>{number(row[key])}</dd></div>)}</dl>
        </article>)}
    </>}
  </section>
}
function Summary({ data, navigate }) {
  const admin=data.role_code==='admin',officer=data.role_code==='municipality_officer'
  const engineer=data.role_code==='field_engineer',citizen=data.role_code==='citizen'
  const c=data.complaints,w=data.work_orders,a=data.accounts,active=data.current_assignments
  const metrics=[]
  if(admin)metrics.push(
    ['Active citizens',a.active_citizens,'Registered public accounts','users',Users],
    ['Active staff',a.active_staff,'Officers and field engineers','staff_admin',Users],
    ['Pending staff applications',a.pending_applications,'Awaiting approval','staff_admin',ClipboardList],
    ['Staff without district',a.unassigned_staff,'Require district confirmation','staff_admin',MapPin])
  if(c && !engineer)metrics.push(
    [citizen?'My open requests':'Open complaints',open(c),'Not yet closed','complaints',ClipboardList],
    [citizen?'Closed requests':'Closed complaints',c.closed,null,citizen?'tracking':'complaints',ClipboardList])
  if(w && !engineer)metrics.push(
    ['Open work orders',w.pending+w.assigned+w.in_progress,'Pending, assigned or in progress','maintenance',Wrench],
    ['Completed work orders',w.completed,null,'maintenance',Wrench])
  if(data.my_routed_open!==null)metrics.push(['Routed to me',data.my_routed_open,'Open complaints assigned to your account','complaints',ClipboardList])
  if(data.active_notices!==null)metrics.push(['Active notices',data.active_notices,'Published and not expired','alerts',Bell])
  if(engineer)metrics.push(
    ['Current assigned work',active.assigned+active.pending,'Not started','maintenance',Wrench],
    ['Work in progress',active.in_progress,'Current assignments','maintenance',Wrench],
    ['My recorded inspections',active.inspections_recorded,null,'maintenance',ClipboardList],
    ['Linked complaint history',c.total,'Complaints linked to your assignments','complaints',ClipboardList])
  return <>
    {officer && !data.scope.district_name ? <section className="ov-note" role="status">
      Your service district has not been confirmed. Contact your administrator before managing district complaints or notices.
      <button className="ov-inline" type="button" onClick={()=>navigate('staff_jurisdiction')}>View my jurisdiction <ArrowUpRight size={14} aria-hidden="true" /></button>
    </section> : <p className="ov-scope"><MapPin size={16} aria-hidden="true" />{
      admin?'Service records':citizen?'Your own service requests':officer?
      'Service district: '+data.scope.district_name:
      (data.scope.district_name?'Service district: '+data.scope.district_name:'Service district not confirmed')+' · Your assignment records'
    }</p>}
    <ModelOverview data={data} navigate={navigate}/>
    {data.network && metrics.length>0 && <h3 className="ov-service-heading">Service overview</h3>}
    {metrics.length>0 && <div className="ov-metrics">{metrics.map(([title,value,description,moduleId,icon])=>
      <Metric key={title} {...{title,value,description,moduleId,icon,navigate}} />)}</div>}
    {citizen && <section className="ov-card">
      <div className="ov-section-head"><h3>Staff application</h3><button className="ov-inline" type="button" onClick={()=>navigate('staff_application')}>View application <ArrowUpRight size={14} aria-hidden="true" /></button></div>
      <p>{data.staff_application_status===null?'No application submitted. Apply here if you want to work as an officer or field engineer.':
        'Latest application: '+label(data.staff_application_status)}</p>
    </section>}
    {(c||w)&&<div className="ov-pair">
      {c&&<StatusBreakdown title={engineer?'Linked complaint history':'Complaint progress'} summary={c} states={COMPLAINT_STATES} moduleId={citizen?'tracking':'complaints'} navigate={navigate} />}
      {w&&<StatusBreakdown title={engineer?'All assigned work history':'Work order progress'} summary={w} states={WORK_STATES} moduleId="maintenance" navigate={navigate} />}
    </div>}
    {(c||w)&&<div className="ov-pair">
      {c&&<Recent items={data.recent_complaints} complaints moduleId={citizen?'tracking':'complaints'} navigate={navigate} />}
      {w&&<Recent items={data.recent_work_orders} complaints={false} moduleId="maintenance" navigate={navigate} />}
    </div>}
  </>
}
function OverviewContent({user,request,modules,onSelectModule}){
  const [revision,setRevision]=useState(0)
  const state=useOverview(request,String(user.user_id),user.role_code,revision)
  const refresh=()=>setRevision(v=>v+1)
  const navigate=id=>{if(modules.some(m=>m.id===id))onSelectModule(id)}
  const links=LINKS[user.role_code].map(id=>modules.find(m=>m.id===id)).filter(Boolean)
  return <div className="ov-root">
    <header className="ov-head">
      <div><h2>{TITLES[user.role_code]}</h2>
        {state.status==='success'&&<p className="ov-muted">Updated {date(state.data.as_of)}</p>}</div>
      <button type="button" className="ov-refresh" onClick={refresh} disabled={state.status==='loading'}><RefreshCw size={16} aria-hidden="true"/> Refresh</button>
    </header>
    {state.status==='loading'&&<p role="status" className="ov-note">Loading your records…</p>}
    {state.status==='error'&&<div className="ov-error" role="alert"><p>{state.message}</p><button className="ov-refresh" type="button" onClick={refresh}>Retry</button></div>}
    {state.status==='success'&&<Summary data={state.data} navigate={navigate}/>}
    <section className="ov-card">
      <h3>Quick access</h3>
      <div className="ov-links">{links.map(module=>{
        const Icon=ICONS[module.id]||ArrowUpRight
        return <button type="button" key={module.id} onClick={()=>navigate(module.id)}>
          <Icon size={19} aria-hidden="true"/><div><strong>{module.label}</strong><span>{module.description}</span></div>
          <ArrowUpRight size={16} aria-hidden="true"/>
        </button>
      })}</div>
    </section>
  </div>
}
export default function DashboardOverview({modules,onSelectModule}){
  const {user,request,isAuthenticated}=useAuth()
  if(!isAuthenticated||!user||!Object.hasOwn(TITLES,user.role_code)||typeof request!=='function')
    return <p role="status">Sign in to view your dashboard.</p>
  return <OverviewContent key={String(user.user_id)+':'+user.role_code}
    user={user} request={request} modules={modules} onSelectModule={onSelectModule}/>
}