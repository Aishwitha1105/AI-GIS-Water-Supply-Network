import { useEffect, useMemo, useState } from 'react'
import { Chart as ChartJS, CategoryScale, LinearScale, PointElement, LineElement, BarElement, Tooltip, Legend } from 'chart.js'
import { Bar, Line } from 'react-chartjs-2'
import { ChartNoAxesCombined, RefreshCw } from 'lucide-react'
import { useAuth } from '../../hooks/useAuth.js'
import { createClimateResearchApi, ABLATION, ENSO, MODEL_LABELS } from '../../api/climateResearchApi.js'
import './ClimateResearchWorkspace.css'
import DistrictStressWorkspace from './DistrictStressWorkspace.jsx'

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, BarElement, Tooltip, Legend)

const MODELS=MODEL_LABELS
const COLORS={seasonal_naive:'#9aaab3',persistence:'#687a87',xgboost_historical:'#147d85',xgboost_enso:'#7662b3',xgboost_climate:'#387fb8',xgboost_climate_enso:'#b87532'}
const EXPERIMENTS={[ABLATION]:'Weather + ENSO models', [ENSO]:'ENSO models'}
const VIEWS=[['stress','District conditions'],['district','District trends'],['enso','ENSO history'],['comparison','Model performance'],['importance','Model inputs']]
const fmt=(v,n=3)=>v===null?'Unavailable':v.toLocaleString('en-IN',{minimumFractionDigits:n,maximumFractionDigits:n})
const integer=v=>v.toLocaleString('en-IN')
const month=v=>v.slice(0,7)
const signed=v=>v===null?'Unavailable':(v>0?'+':'')+fmt(v,2)
const period=s=>s==='validation'?'2023 · Validation':'2024–2025 · Test'
function message(e){
  if(e?.status===401||e?.code==='TOKEN_REVOKED')return 'Your session has changed. Please sign in again.'
  if(e?.status===403)return 'You do not have access to this module.'
  if(e?.status===429)return 'Too many requests. Please wait a moment, then refresh.'
  if(e?.status===404)return 'The requested groundwater records are unavailable.'
  if(e?.code==='INVALID_API_RESPONSE')return 'The returned data could not be validated.'
  return 'Unable to load groundwater data. Refresh to try again.'
}

// A request is tied to its exact API, filters and refresh revision. Never render
// data from a previous experiment or district while the next request is pending.
function useResource(api,action,query={}, revision=0){
  const queryKey=JSON.stringify(query)
  const key=useMemo(()=>({api,action,query:JSON.parse(queryKey),revision}),[api,action,queryKey,revision])
  const [result,setResult]=useState(null)
  useEffect(()=>{
    const controller=new AbortController()
    async function load(){
      try{
        const data=await key.api.get(key.action,key.query,{signal:controller.signal})
        if(!controller.signal.aborted)setResult({key,data})
      }catch(e){
        if(!controller.signal.aborted)setResult({key,error:message(e)})
      }
    }
    void load()
    return ()=>controller.abort()
  },[key])
  return result?.key===key?result:null
}
function Resource({result,children}){
  if(!result)return <div className="cr-status" role="status" aria-live="polite">Loading data…</div>
  if(result.error)return <div className="cr-error" role="alert">{result.error}</div>
  return children(result.data)
}
function Choice({label,value,onChange,options}){
  return <label className="cr-choice">{label}<select value={value} onChange={e=>onChange(e.target.value)}>
    {options.map(([v,name])=><option key={v} value={v}>{name}</option>)}
  </select></label>
}
function SplitChoice({value,onChange}){
  return <Choice label="Evaluation period" value={value} onChange={onChange} options={['test','validation'].map(s=>[s,period(s)])}/>
}
function ModelChoice({exp,value,onChange,label='Forecast model'}){
  return <Choice label={label} value={value} onChange={onChange} options={exp.models.map(m=>[m.model_key,MODELS[m.model_key]])}/>
}
function Metric({label,value,detail}){
  return <div className="cr-metric"><span>{label}</span><strong>{value}</strong>{detail&&<small>{detail}</small>}</div>
}
function Card({title,description,children}){
  return <section className="cr-card"><h3>{title}</h3>{description&&<p className="cr-muted">{description}</p>}{children}</section>
}
const commonOptions={responsive:true,maintainAspectRatio:false,animation:false,plugins:{legend:{position:'bottom',labels:{usePointStyle:true,boxWidth:10}},tooltip:{mode:'index',intersect:false}}}
function lineOptions(unit){
  return {...commonOptions,interaction:{mode:'index',intersect:false},scales:{
    x:{ticks:{maxTicksLimit:12,maxRotation:0},grid:{display:false}},
    y:{title:{display:true,text:unit},grid:{color:'rgba(80,114,126,.12)'}}
  }}
}
function lineSeries(label,data,color,dashed=false){
  return {label,data,borderColor:color,backgroundColor:color,borderWidth:2,pointRadius:0,pointHoverRadius:4,
    borderDash:dashed?[6,4]:[],tension:0,spanGaps:false}
}
function Table({caption,headers,rows}){
  return <div className="cr-table-wrap" tabIndex={0} aria-label={caption}><table className="cr-table">
    <caption>{caption}</caption><thead><tr>{headers.map(h=><th scope="col" key={h}>{h}</th>)}</tr></thead>
    <tbody>{rows.map(({id,cells})=><tr key={id}>{cells.map((c,i)=>i===0?<th scope="row" key={i}>{c}</th>:<td key={i}>{c}</td>)}</tr>)}</tbody>
  </table></div>
}
function Comparison({api,exp,revision}){
  const [metric,setMetric]=useState('mae_m')
  const [tableSplit,setTableSplit]=useState('test')
  const result=useResource(api,'comparison',{experiment_id:exp.experiment_id},revision)
  return <Resource result={result}>{data=>{
    const val=data.validation.find(r=>r.model_key===data.validation_selected_model)
    const test=data.test.find(r=>r.model_key===data.lowest_test_mae_model)
    const historical=data.test.find(r=>r.model_key==='xgboost_historical')
    const enso=data.test.find(r=>r.model_key==='xgboost_enso')
    const persistence=data.test.find(r=>r.model_key==='persistence')
    const delta=historical.mae_m?100*(enso.mae_m-historical.mae_m)/historical.mae_m:null
    const improvement=persistence.mae_m?100*(persistence.mae_m-test.mae_m)/persistence.mae_m:null
    const keys=data.test.map(m=>m.model_key)
    const chart={labels:keys.map(k=>MODELS[k]),datasets:['validation','test'].map((s,i)=>({
      label:period(s),data:keys.map(k=>data[s].find(r=>r.model_key===k)[metric]),backgroundColor:i?'#147d85':'#8faabd',borderRadius:4,
    }))}
    return <>
      <div className="cr-metrics">
        <Metric label="Validation-selected model" value={MODELS[val.model_key]} detail={fmt(val.mae_m)+' m validation MAE'}/>
        <Metric label="Lowest test MAE" value={fmt(test.mae_m)+' m'} detail={MODELS[test.model_key]}/>
        <Metric label="Paired test samples / model" value={integer(test.sample_count)} detail={exp.district_count+' districts × 24 months'}/>
        <Metric label="Best test vs persistence" value={improvement===null?'Unavailable':signed(improvement)+'%'} detail="Compared with persistence"/>
      </div>
      <Card title="Forecast model comparison" description="Compare forecast errors for the same districts and months.">
        <div className="cr-controls"><Choice label="Error metric" value={metric} onChange={setMetric} options={ [['mae_m','MAE · mean absolute error'],['rmse_m','RMSE · root mean squared error']] }/></div>
        <div className="cr-chart cr-chart-tall">
          <Bar role="img" aria-label="Grouped validation and test forecast error for each model" data={chart} options={{...commonOptions,indexAxis:'y',scales:{x:{beginAtZero:true,title:{display:true,text:metric==='mae_m'?'MAE (m) · lower is better':'RMSE (m) · lower is better'}},y:{grid:{display:false}}}}}/>
        </div>
        <div className="cr-insight"><ChartNoAxesCombined size={20} aria-hidden="true"/>
          <div><strong>Model result</strong>
          <p>ENSO-only XGBoost test MAE is {fmt(enso.mae_m)} m versus {fmt(historical.mae_m)} m for historical XGBoost.
          {delta!==null&&' That is '+fmt(Math.abs(delta),2)+'% '+(delta>0?'higher':delta<0?'lower':'different')+' error.'}
          {' '}Validation selection: {MODELS[val.model_key]}. Lowest test MAE: {MODELS[test.model_key]}. Model selection uses validation results.</p></div>
        </div>
      </Card>
      <Card title="Complete evaluation metrics">
        <div className="cr-controls"><SplitChoice value={tableSplit} onChange={setTableSplit}/></div>
        <Table caption={period(tableSplit)+' · pooled metrics'} headers={['Model','Samples','MAE (m)','RMSE (m)','R²']} rows={data[tableSplit].map(r=>({id:r.model_key,cells:[MODELS[r.model_key],integer(r.sample_count),fmt(r.mae_m,6),fmt(r.rmse_m,6),fmt(r.r2,4)]}))}/>
        <p className="cr-muted">Lower MAE and RMSE indicate smaller errors. R² measures fit relative to the observed target variation; it is not a percentage accuracy.</p>
      </Card>
    </>
  }}</Resource>
}
function DistrictExplorer({api,exp,revision}){
  const [districtName,setDistrictName]=useState(exp.districts.includes('Hyderabad')?'Hyderabad':exp.districts[0])
  const [split,setSplit]=useState('test')
  const [model,setModel]=useState('xgboost_historical')
  const [showAll,setShowAll]=useState(false)
  const [showTable,setShowTable]=useState(false)
  const query={experiment_id:exp.experiment_id,split}
  const series=useResource(api,'series',{...query,district_name:districtName},revision)
  const districtMetrics=useResource(api,'districts',{...query,model_key:model},revision)
  return <>
    <Card title="District groundwater trends" description="Choose a district, period and forecast model.">
      <div className="cr-controls">
        <Choice label="District" value={districtName} onChange={setDistrictName} options={exp.districts.map(d=>[d,d])}/>
        <SplitChoice value={split} onChange={setSplit}/>
        <ModelChoice exp={exp} value={model} onChange={setModel}/>
      </div>
      <label className="cr-check"><input type="checkbox" checked={showAll} onChange={e=>setShowAll(e.target.checked)}/> Compare all experiment models</label>
    </Card>
    <Resource result={series}>{data=>{
      const rows=data.rows
      const selected=showAll?data.model_keys:[model]
      const errors=rows.map(r=>r.predictions[model]-r.actual_depth_m)
      const mae=errors.reduce((s,v)=>s+Math.abs(v),0)/rows.length
      const rmse=Math.sqrt(errors.reduce((s,v)=>s+v*v,0)/rows.length)
      const bias=errors.reduce((s,v)=>s+v,0)/rows.length
      const labels=rows.map(r=>month(r.month))
      return <>
        <div className="cr-metrics">
          <Metric label="Observed district-months" value={integer(rows.length)} detail={districtName+' · '+period(split)}/>
          <Metric label="MAE" value={fmt(mae)+' m'} detail={MODELS[model]}/>
          <Metric label="RMSE" value={fmt(rmse)+' m'} detail="Calculated from paired predictions"/>
          <Metric label="Mean signed error" value={signed(bias)+' m'} detail="Prediction minus observation"/>
        </div>
        <Card title="Observed and predicted groundwater depth" description={districtName+' · '+period(split)+' · rolling one-month-ahead evaluation'}>
          <div className="cr-chart cr-chart-tall"><Line role="img" aria-label="Observed and predicted monthly groundwater depth" data={{labels,datasets:[
            lineSeries('Observed depth',rows.map(r=>r.actual_depth_m),'#142f43'),
            ...selected.map(k=>lineSeries(MODELS[k],rows.map(r=>r.predictions[k]),COLORS[k],true)),
          ]}} options={lineOptions('m below ground level')}/></div>
          <p className="cr-muted">A larger depth means groundwater is farther below the ground surface. Depth is not a measurement of total available water volume.</p>
        </Card>
        <Card title="Forecast residuals" description={MODELS[model]+' · positive residuals mean the prediction is deeper than observed.'}>
          <div className="cr-chart"><Bar role="img" aria-label="Monthly signed forecast residuals in metres" data={{labels,datasets:[{label:'Prediction − observation',data:errors,backgroundColor:errors.map(v=>v>=0?'#b87532':'#387fb8'),borderRadius:3}]}} options={lineOptions('Error (m)')}/></div>
        </Card>
        <Card title="ENSO context during the evaluated months" description="Observed ONI and lagged values during the selected months.">
          <div className="cr-chart"><Line role="img" aria-label="Historical ONI in target months and three-month lag" data={{labels,datasets:[
            lineSeries('Target-month ONI',rows.map(r=>r.oni_c),'#7662b3'),
            lineSeries('ONI lag 3 months',rows.map(r=>r.oni_lag_3m),'#147d85',true),
            lineSeries('Warm threshold (+0.5)',rows.map(()=>0.5),'#b87532',true),
            lineSeries('Cool threshold (−0.5)',rows.map(()=>-0.5),'#387fb8',true),
          ]}} options={lineOptions('ONI (°C)')}/></div>
          <p className="cr-muted">Association does not establish causation.</p>
        </Card>
        <Card title="Monthly prediction records">
          <button className="cr-button" type="button" onClick={()=>setShowTable(v=>!v)} aria-expanded={showTable}>{showTable?'Hide':'Show'} paired values</button>
          {showTable&&<Table caption={MODELS[model]+' · '+districtName} headers={['Month','Observed (m)','Predicted (m)','Residual (m)','ONI (°C)']} rows={rows.map(r=>({id:r.month,cells:[month(r.month),fmt(r.actual_depth_m),fmt(r.predictions[model]),signed(r.predictions[model]-r.actual_depth_m),fmt(r.oni_c,2)]}))}/>}
        </Card>
      </>
    }}</Resource>
    <Resource result={districtMetrics}>{data=>{
      const sorted=[...data.rows].sort((a,b)=>a.mae_m-b.mae_m||a.district_name.localeCompare(b.district_name))
      const max=Math.max(...sorted.map(r=>r.mae_m),0.001)
      const matches=sorted.length===exp.districts.length&&sorted.every(r=>exp.districts.includes(r.district_name))
      if(!matches)return <p className="cr-error" role="alert">District metrics do not match the selected experiment.</p>
      return <Card title="District-level error ranking" description={MODELS[model]+' · '+period(split)+' · select a district to open its time series.'}>
        <div className="cr-ranking">{sorted.map((r,i)=><button type="button" className="cr-rank" key={r.district_name} onClick={()=>setDistrictName(r.district_name)} aria-pressed={r.district_name===districtName}>
          <span className="cr-rank-label"><span>{i+1}. {r.district_name}</span><strong>{fmt(r.mae_m)} m</strong></span>
          <span className="cr-track" aria-hidden="true"><span style={{width:r.mae_m/max*100+'%'}}/></span>
        </button>)}</div>
        <Table caption="All included districts · evaluation metrics" headers={['District','Samples','MAE (m)','RMSE (m)','R²']} rows={sorted.map(r=>({id:r.district_name,cells:[r.district_name,integer(r.sample_count),fmt(r.mae_m),fmt(r.rmse_m),fmt(r.r2,4)]}))}/>
      </Card>
    }}</Resource>
  </>
}
function EnsoHistory({api,revision}){
  const [range,setRange]=useState('all')
  const [lag,setLag]=useState('none')
  const result=useResource(api,'enso',{},revision)
  return <Resource result={result}>{data=>{
    const rows=range==='all'?data.rows:data.rows.slice(-Number(range)*12)
    const counts={Warm:0,Neutral:0,Cool:0,Missing:0}
    rows.forEach(r=>counts[r.oni_condition]++)
    const labels=rows.map(r=>month(r.month))
    return <>
      <Card title="Oceanic Niño Index (ONI)" description="NOAA CPC / PSL · monthly ONI · 1991–2025">
        <div className="cr-controls">
          <Choice label="Time window" value={range} onChange={setRange} options={ [['all','Complete record · 35 years'],['15','Last 15 years of record'],['5','Last 5 years of record'],['2','Last 2 years of record']] }/>
          <Choice label="Compare lagged series" value={lag} onChange={setLag} options={ [['none','None'],['3','3 months'],['6','6 months'],['12','12 months']] }/>
        </div>
        <div className="cr-chart cr-chart-tall"><Line role="img" aria-label="Historical ONI and warm and cool threshold lines" data={{labels,datasets:[
          lineSeries('ONI',rows.map(r=>r.oni_c),'#147d85'),
          ...(lag==='none'?[]:[lineSeries('ONI lag '+lag+' months',rows.map(r=>r['oni_lag_'+lag+'m']),'#7662b3',true)]),
          lineSeries('Warm threshold (+0.5)',rows.map(()=>0.5),'#b87532',true),
          lineSeries('Cool threshold (−0.5)',rows.map(()=>-0.5),'#387fb8',true),
        ]}} options={lineOptions('ONI (°C)')}/></div>
      </Card>
      <div className="cr-metrics">{Object.entries(counts).map(([name,count])=><Metric key={name} label={name+' months'} value={integer(count)} detail={fmt(count/rows.length*100,1)+'% of shown months'}/>)}</div>
      <Card title="Monthly threshold conditions" description={rows.length+' months displayed · '+month(rows[0].month)+' to '+month(rows.at(-1).month)}>
        <div className="cr-conditions" aria-label="Proportion of warm, neutral, cool and missing monthly values">
          {Object.entries(counts).filter(([,n])=>n>0).map(([name,n])=><div key={name} className={'cr-condition cr-'+name.toLowerCase()} style={{flexGrow:n}} title={name+': '+n+' months'}>{n/rows.length>.12?name:''}</div>)}
        </div>
        <p className="cr-muted">Warm: ONI ≥ +0.5°C; cool: ONI ≤ −0.5°C; neutral: between thresholds. These are monthly conditions, not official El Niño or La Niña episode classifications.</p>
      </Card>
    </>
  }}</Resource>
}
function FeatureImportance({api,exp,revision}){
  if(exp.experiment_id!==ABLATION)return <Card title="Feature importance unavailable for this experiment" description="Select Weather + ENSO models to view input importance."/>
  return <FeatureContent api={api} exp={exp} revision={revision}/>
}
function FeatureContent({api,exp,revision}){
  const [model,setModel]=useState('xgboost_climate_enso')
  const [limit,setLimit]=useState('12')
  const result=useResource(api,'feature-importance',{experiment_id:exp.experiment_id,model_key:model},revision)
  const models=exp.models.filter(m=>m.model_family==='XGBoost')
  return <>
    <Card title="Model feature importance" description="Compare the relative importance of forecast model inputs.">
      <div className="cr-controls"><Choice label="XGBoost model" value={model} onChange={setModel} options={models.map(m=>[m.model_key,MODELS[m.model_key]])}/>
        <Choice label="Show features" value={limit} onChange={setLimit} options={ [['12','Top 12'],['all','All encoded features']] }/></div>
    </Card>
    <Resource result={result}>{data=>{
      const rows=limit==='all'?data.rows:data.rows.slice(0,Number(limit))
      const max=Math.max(...rows.map(r=>r.importance),0.000001)
      return <>
        <div className="cr-metrics"><Metric label="Input feature definitions" value={models.find(m=>m.model_key===model).feature_count} detail="Before district encoding"/><Metric label="Encoded features" value={data.count} detail="Stored model weights"/></div>
        <Card title="Ranked feature weights" description="Higher weights indicate greater model importance, not causal effects.">
          <div className="cr-feature-ranking">{rows.map(r=><div key={r.feature_name} className="cr-feature">
            <span>{r.feature_name}</span><div className="cr-track"><span style={{width:r.importance/max*100+'%'}}/></div><strong>{fmt(r.importance,6)}</strong>
          </div>)}</div>
        </Card>
      </>
    }}</Resource>
  </>
}
function ResearchContent({request}){
  const api=useMemo(()=>createClimateResearchApi(request),[request])
  const [revision,setRevision]=useState(0)
  const [experiment,setExperiment]=useState(ABLATION)
  const [view,setView]=useState('stress')
  const catalogue=useResource(api,'catalogue',{},revision)
  return <div className="cr-root">
    <header className="cr-header">
      <div><h2>Groundwater &amp; ENSO Analysis</h2><p>Compare district water conditions, climate patterns and groundwater forecasts.</p></div>
      <button className="cr-button" type="button" onClick={()=>setRevision(v=>v+1)}><RefreshCw size={16} aria-hidden="true"/> Refresh</button>
    </header>
    <nav className="cr-nav" aria-label="Groundwater analysis">{VIEWS.map(([v,label])=><button key={v} type="button" aria-pressed={view===v} onClick={()=>setView(v)}>{label}</button>)}</nav>
    {view==='stress'&&<DistrictStressWorkspace request={request} revision={revision}/>}
    {view==='enso'&&<EnsoHistory api={api} revision={revision}/>}
    {!['stress','enso'].includes(view)&&<Resource result={catalogue}>{data=>{
      const exp=data.experiments.find(e=>e.experiment_id===experiment)
      return <>
        <section className="cr-card">
          <Choice label="Model group" value={experiment} onChange={setExperiment} options={data.experiments.map(e=>[e.experiment_id,EXPERIMENTS[e.experiment_id]+' · '+e.district_count+' districts'])}/>
          <p className="cr-muted">One-month-ahead forecasts · 2023–2025{exp.excluded_districts.length?' · Unavailable: '+exp.excluded_districts.join(', '):''}</p>
        </section>
        {view==='comparison'&&<Comparison key={experiment} api={api} exp={exp} revision={revision}/>}
        {view==='district'&&<DistrictExplorer key={experiment} api={api} exp={exp} revision={revision}/>}
        {view==='importance'&&<FeatureImportance key={experiment} api={api} exp={exp} revision={revision}/>}
      </>
    }}</Resource>}
  </div>
}
export default function ClimateResearchWorkspace(){
  const {user,request,isAuthenticated}=useAuth()
  if(!isAuthenticated||!user||!['admin','municipality_officer'].includes(user.role_code)||typeof request!=='function')
    return <p role="status">Groundwater and ENSO analysis is available to administrators and municipality officers.</p>
  return <ResearchContent key={String(user.user_id)+':'+user.role_code} request={request}/>
}
