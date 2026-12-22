import { useMemo } from 'react'
import { createPipelineAnalyticsApi } from '../../api/pipelineAnalyticsApi.js'
import { useIntelligenceRequest } from '../../hooks/useIntelligenceRequest.js'
import {
  PRIORITY_STYLES, transferOptions,
} from '../../features/network/networkVisualEvidence.js'
import './NetworkVisualControls.css'

const text=value=>typeof value==='string'&&value.trim()?value.replaceAll('_',' '):'Unavailable'
const fmt=value=>Number.isFinite(value)?new Intl.NumberFormat('en-IN',{maximumFractionDigits:2}).format(value)+' m³':'Unavailable'

export function NetworkModeControls({mode,onMode,canRisk,canTransfer,onRefresh}){
  return <div className="nv-mode-row">
    <div className="nv-mode-options" role="group" aria-label="Network map view">
      {[
        ['assets','Infrastructure',true],
        ['risk','Maintenance priority',canRisk],
        ['transfer','Transfer connections',canTransfer],
      ].filter(item=>item[2]).map(([id,label])=><button key={id} type="button"
        aria-pressed={mode===id} onClick={()=>onMode(id)}>{label}</button>)}
    </div>
    {mode!=='assets'&&<button type="button" className="network-secondary-button" onClick={onRefresh}>Refresh evidence</button>}
  </div>
}
export function NetworkEvidenceStatus({state}){
  if(state.status==='loading')return <p className="network-message" role="status">Loading map evidence…</p>
  if(state.status==='error')return <p className="network-message" role="alert">{state.error}</p>
  return null
}
export function RiskControls({snapshot,overlay,category,onCategory,onDate,onSelectPipe}){
  if(!snapshot.date)return <p className="network-message">No stored pipeline assessments for this network.</p>
  const priority=[...overlay.mappedRows].filter(row=>row.maintenance_category!=='ROUTINE_MONITORING')
    .sort((a,b)=>PRIORITY_STYLES[b.maintenance_category].order-PRIORITY_STYLES[a.maintenance_category].order||a.pipe_id.localeCompare(b.pipe_id))
  return <section className="nv-evidence">
    <div className="nv-control-row">
      <label>Assessment date
        <select value={snapshot.date} onChange={e=>onDate(e.target.value)}>
          {snapshot.dates.map(row=><option key={row.assessment_date} value={row.assessment_date}>{row.assessment_date}</option>)}
        </select>
      </label>
      <label>Pipeline category
        <select value={category} onChange={e=>onCategory(e.target.value)}>
          <option value="all">All pipelines</option>
          {Object.entries(PRIORITY_STYLES).map(([id,style])=><option key={id} value={id}>{style.label}</option>)}
        </select>
      </label>
      <label>Locate priority pipeline
        <select value="" onChange={e=>{if(e.target.value)onSelectPipe(e.target.value)}}>
          <option value="">Choose pipeline</option>
          {priority.map(row=><option key={row.pipe_id} value={row.pipe_id}>{row.pipe_id} · {PRIORITY_STYLES[row.maintenance_category].label}</option>)}
        </select>
      </label>
    </div>
    <div className="nv-legend" aria-label="Pipeline categories across network">
      {Object.entries(PRIORITY_STYLES).map(([id,style])=><button type="button" key={id}
        aria-pressed={category===id} onClick={()=>onCategory(category===id?'all':id)}>
        <i style={{background:style.color}}/><span>{style.label}</span><strong>{overlay.counts[id]}</strong>
      </button>)}
    </div>
    <p className="nv-footnote">{overlay.mappedRows.length} spatial pipelines assessed on {snapshot.date}. Counts cover the entire modeled network. Categories indicate inspection priority, not confirmed failures.</p>
    {overlay.unmatched>0&&<p className="nv-footnote">{overlay.unmatched} assessment records have no matching map geometry.</p>}
  </section>
}
const loadPipeDetails=(request,query,signal)=>createPipelineAnalyticsApi(request).getDetails(query,{signal})
const number=value=>Number.isFinite(value)?new Intl.NumberFormat('en-IN',{maximumFractionDigits:4}).format(value):'Unavailable'

function DetailedRisk({networkId,pipeId,date}){
  const query=useMemo(()=>({network_id:networkId,pipe_id:pipeId,assessment_date:date}),[networkId,pipeId,date])
  const state=useIntelligenceRequest(loadPipeDetails,query)
  if(state.status==='loading'||state.status==='idle')return <p role="status">Loading pipeline evidence…</p>
  if(state.status!=='success')return <p>Detailed pipeline evidence is unavailable.</p>
  const pipe=state.data.pipeline
  const verified=pipe.hydraulic_screening_accepted===true&&pipe.hydraulic_consequence_verified===true
  return <>
    <h4>AI susceptibility</h4>
    {pipe.snapshot_eligible===true?<dl className="nv-data">
      <div><dt>1-day model score</dt><dd>{number(pipe.experimental_ai_score_1d)}</dd></div>
      <div><dt>7-day model score</dt><dd>{number(pipe.experimental_ai_score_7d)}</dd></div>
      <div><dt>30-day asset rank</dt><dd>{number(pipe.asset_rank_30d)}</dd></div>
    </dl>:<p>Susceptibility evidence unavailable or ineligible for this assessment.</p>}
    <p className="nv-footnote">Model scores and ranks are not measured failure probabilities.</p>
    <h4>Hydraulic impact</h4>
    {verified?<dl className="nv-data">
      <div><dt>Additional unmet volume</dt><dd>{fmt(pipe.hydraulic_additional_unmet_volume_m3)}</dd></div>
      <div><dt>Minimum pressure (m)</dt><dd>{number(pipe.hydraulic_minimum_consumer_pressure_m)}</dd></div>
      <div><dt>Affected model population</dt><dd>{number(pipe.hydraulic_affected_population)}</dd></div>
    </dl>:<p>Verified hydraulic consequence estimates unavailable.</p>}
  </>
}

export function SelectedRisk({row,pipeId,date,networkId}){
  if(!row)return <section className="nv-evidence"><h4>{pipeId}</h4><p>No assessment recorded for this pipeline on {date}.</p></section>
  const style=PRIORITY_STYLES[row.maintenance_category]
  return <section className="nv-evidence">
    <h4>{pipeId} · <span style={{color:style.color}}>{style.label}</span></h4>
    <dl className="nv-data">
      <div><dt>Assessment date</dt><dd>{date}</dd></div>
      <div><dt>Supply area</dt><dd>{row.zone_id??'Unavailable'}</dd></div>
      <div><dt>Inspection shortlist</dt><dd>{row.shortlist_position??'Not shortlisted'}</dd></div>
      <div><dt>Structural dependency</dt><dd>{row.structural_dependency_flag===true?'Yes':row.structural_dependency_flag===false?'No':'Unavailable'}</dd></div>
    </dl>
    <p><strong>Recommended action:</strong> {text(row.recommended_action)}</p>
    {row.recommendation_reason&&<p>{text(row.recommendation_reason)}</p>}
    <DetailedRisk key={JSON.stringify([networkId,pipeId,date])} networkId={networkId} pipeId={pipeId} date={date}/>
  </section>
}
export function TransferControls({data,selected,onSelect,connection}){
  const options=transferOptions(data)
  if(!options.length)return <p className="network-message">No stored transfer connection cases.</p>
  return <section className="nv-evidence">
    <div className="nv-control-row">
      <label>Transfer case
        <select value={selected?.key??''} onChange={e=>onSelect(e.target.value)}>
          {options.map(option=><option key={option.key} value={option.key}>{option.label}</option>)}
        </select>
      </label>
    </div>
    {selected&&<>
      <div className="nv-transfer-summary">
        <div><span>Donor area</span><strong>{selected.donor}</strong></div>
        <span className="nv-arrow" aria-hidden="true">→</span>
        <div><span>Receiving area</span><strong>{selected.receiver}</strong></div>
        <div><span>{selected.verified?'Verified modeled transfer':'Screening result'}</span>
          <strong>{fmt(selected.volume)}</strong></div>
      </div>
      <p><strong>{selected.connectionId}</strong> · {selected.verified?'Verified in stored simulation':'Not verified'} · {text(selected.state)}</p>
      {selected.shortageReduction!=null&&<p>Modeled shortage reduction: {fmt(selected.shortageReduction)}</p>}
      {connection?<p className="nv-footnote"><i className="nv-transfer-swatch" style={{background:selected.verified?'#116aab':'#bd7520'}}/> Highlighted link: {connection.connection_id}. The map displays the recorded inter-area connection, not a complete hydraulic flow path.</p>:
        <p className="nv-footnote">The selected record has no matching spatial connection. No route is drawn.</p>}
    </>}
  </section>
}
