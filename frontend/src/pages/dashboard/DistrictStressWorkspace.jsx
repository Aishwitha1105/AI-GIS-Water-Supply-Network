import { useEffect, useMemo, useState } from 'react'
import { loadDistrictStress, STRESS_MONTHS, STRESS_CATEGORIES } from '../../api/districtStressApi.js'
import { buildDistrictPaths, DISTRICT_MAP_WIDTH, DISTRICT_MAP_HEIGHT } from '../../features/dashboard/districtBoundaryProjection.js'
import './DistrictStressWorkspace.css'

const COLORS={higher_stress:'#c94d48',typical:'#d7a33d',lower_stress:'#39885f',unavailable:'#9ba7af'}
const MODES={enso:'ENSO forecast',historical:'Historical-only forecast',observed:'Observed groundwater'}
const fmt=(n,d=2)=>n===null?'Unavailable':new Intl.NumberFormat('en-IN',{maximumFractionDigits:d,minimumFractionDigits:d}).format(n)
const signed=n=>n===null?'Unavailable':(n>0?'+':'')+fmt(n)
const labelMonth=m=>new Intl.DateTimeFormat('en-IN',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(m+'T00:00:00Z'))
function Choice({label,value,onChange,items}){
  return <label className="cr-choice">{label}<select value={value} onChange={e=>onChange(e.target.value)}>{items.map(([v,n])=><option key={v} value={v}>{n}</option>)}</select></label>
}
function Metric({label,value,detail}){
  return <article className="cr-metric"><span>{label}</span><strong>{value}</strong>{detail&&<small>{detail}</small>}</article>
}
function Status({category}){
  return <span className="ds-status"><i style={{background:COLORS[category]}}/>{STRESS_CATEGORIES[category]}</span>
}
function message(e){
  if(e?.status===401||e?.status===403)return 'Sign in with an authorized account to see district assessments.'
  if(e?.status===429)return 'Too many requests. Please wait and refresh.'
  if(e?.code==='INVALID_API_RESPONSE')return 'District data did not pass validation.'
  return 'Unable to load district assessments. Refresh to try again.'
}
function DistrictMap({features,selectedDistrict,onSelect}){
  const shapes=useMemo(()=>buildDistrictPaths(features),[features])
  const selected=shapes.find(s=>s.properties.district_name===selectedDistrict)
  const credits=[...new Set(features.map(f=>[f.properties.source,f.properties.boundary_license,f.properties.boundary_reference_year].filter(Boolean).join(' · ')))].filter(Boolean)
  return <>
    {shapes.length>0?<div className="ds-map ds-boundary-map">
      <svg viewBox={`0 0 ${DISTRICT_MAP_WIDTH} ${DISTRICT_MAP_HEIGHT}`}
        preserveAspectRatio="xMidYMid meet" className="ds-boundary-svg"
        role="group" aria-label="Telangana district groundwater conditions">
        {shapes.map(({properties,path})=>{
          const district=properties.district_name
          const active=district===selectedDistrict
          const category=properties.category
          return <path key={district} d={path} fill={COLORS[category]??COLORS.unavailable}
            fillRule="evenodd" className="ds-boundary-region" vectorEffect="non-scaling-stroke"
            role="button" tabIndex={0} aria-pressed={active}
            aria-label={district+': '+(STRESS_CATEGORIES[category]??'Unavailable')}
            onClick={()=>onSelect(district)}
            onKeyDown={event=>{
              if(event.key==='Enter'||event.key===' '){event.preventDefault();onSelect(district)}
            }}>
            <title>{district} · {STRESS_CATEGORIES[category]??'Unavailable'}</title>
          </path>
        })}
        {selected&&<path d={selected.path} fill="none" stroke="#143b4d" strokeWidth="2.5"
          strokeLinejoin="round" vectorEffect="non-scaling-stroke" pointerEvents="none" aria-hidden="true"/>}
      </svg>
      <div className="ds-map-selection">
        <span>{selectedDistrict}</span>
        {selected?<Status category={selected.properties.category}/>:<small>Boundary unavailable</small>}
      </div>
    </div>:<p className="cr-muted" role="status">No district boundaries available. Select a district in the table below.</p>}
    {shapes.length>0&&<p className="ds-map-hint">Select a district on the map to explore its groundwater conditions.</p>}
    <div className="ds-legend">{Object.keys(STRESS_CATEGORIES).map(k=><Status key={k} category={k}/>)}</div>
    {credits.length>0&&<p className="ds-credit">Boundaries: {credits.join('; ')}</p>}
  </>
}
function distance(a,b){
  if(![a?.latitude,a?.longitude,b?.latitude,b?.longitude].every(Number.isFinite))return null
  const rad=Math.PI/180,dlat=(b.latitude-a.latitude)*rad,dlon=(b.longitude-a.longitude)*rad
  const k=Math.sin(dlat/2)**2+Math.cos(a.latitude*rad)*Math.cos(b.latitude*rad)*Math.sin(dlon/2)**2
  return 6371*2*Math.asin(Math.sqrt(Math.min(1,k)))
}
function Result({data,mode,selected,onSelect}){
  const rows=data.districts
  const active=rows.find(d=>d.district_name===selected)??rows[0]
  const counts=Object.fromEntries(Object.keys(STRESS_CATEGORIES).map(k=>[k,rows.filter(r=>r[mode].category===k).length]))
  const features=useMemo(()=>{
    const categories=new Map(data.districts.map(d=>[d.district_name,d[mode].category]))
    return data.geometry.map(f=>({...f,properties:{...f.properties,category:categories.get(f.properties.district_name)}}))
  },[data,mode])
  const geo=new Map(data.geometry.map(f=>[f.properties.district_name,f.properties]))
  const near=rows.filter(d=>d.district_name!==active.district_name&&d[mode].category==='lower_stress')
    .map(d=>({district:d,distance_km:distance(geo.get(active.district_name),geo.get(d.district_name))}))
    .filter(d=>d.distance_km!==null).sort((a,b)=>a.distance_km-b.distance_km).slice(0,3)
  const ordered=[...rows].sort((a,b)=>(b[mode].z??-Infinity)-(a[mode].z??-Infinity)||a.district_name.localeCompare(b.district_name))
  return <>
    <div className="cr-metrics">
      {Object.entries(counts).map(([k,n])=><Metric key={k} label={STRESS_CATEGORIES[k]} value={n+' districts'}/>)}
      <Metric label="Lagged ENSO condition" value={data.oni.lagged_condition} detail={fmt(data.oni.lagged_c)+' °C · '+data.lag_months+' month lag'}/>
    </div>
    <section className="cr-card">
      <h3>Telangana groundwater conditions</h3>
      <p className="cr-muted">{labelMonth(data.month)} · {MODES[mode]} · relative to the district's 2016–2022 same-month average</p>
      <div className="ds-map-key"><DistrictMap key={data.month+':'+data.lag_months+':'+mode} features={features} selectedDistrict={active.district_name} onSelect={onSelect}/></div>
      <p className="cr-muted">Map coverage: {data.geometry.length} of {rows.length} districts. Deeper groundwater is a stress indicator, not a measured supply volume.</p>
    </section>
    <section className="cr-card">
      <div className="cr-controls"><Choice label="District" value={active.district_name} onChange={onSelect} items={rows.map(r=>[r.district_name,r.district_name])}/></div>
      <h3>{active.district_name} <Status category={active[mode].category}/></h3>
      <div className="cr-metrics">
        <Metric label="Seasonal reference" value={fmt(active.baseline.mean_m)+' m'} detail={active.baseline.count+' baseline years'}/>
        <Metric label="Observed depth" value={fmt(active.observed.depth_m)+' m'}/>
        <Metric label="Historical-only forecast" value={fmt(active.historical.depth_m)+' m'}/>
        <Metric label="ENSO forecast" value={fmt(active.enso.depth_m)+' m'}/>
        <Metric label="ENSO model difference" value={signed(active.enso_minus_historical_m)+' m'} detail="ENSO forecast − historical-only forecast"/>
        <Metric label="Selected depth departure" value={signed(active[mode].z)} detail="Standard deviations from seasonal reference"/>
      </div>
      <h3>Groundwater and ENSO association</h3>
      <p className="cr-muted">Observed 2023–2025 average standardized depth by {data.lag_months}-month-lagged ONI condition. Association, not causation.</p>
      <div className="cr-metrics">{['Warm','Neutral','Cool'].map(k=><Metric key={k} label={k} value={signed(active.association.groups[k].mean_z)} detail={active.association.groups[k].count+' months'}/>)}</div>
      <p className="cr-muted">Warm minus neutral: {signed(active.association.warm_minus_neutral_z)} standard deviations. Groups with fewer than 3 months are not reported.</p>
      {active[mode].category==='higher_stress'&&<div className="ds-near">
        <h3>Nearby lower-stress districts</h3>
        <p className="cr-muted">Areas for resource investigation only; available supply and connected transfer routes must be verified separately.</p>
        {near.length?near.map(n=><button type="button" className="ds-neighbor" key={n.district.district_name} onClick={()=>onSelect(n.district.district_name)}>
          <strong>{n.district.district_name}</strong><span>{fmt(n.distance_km,0)} km reference-point distance</span>
        </button>):<p>No lower-stress district with a known location in this selection.</p>}
      </div>}
    </section>
    <section className="cr-card">
      <h3>District assessment</h3>
      <div className="cr-table-wrap" tabIndex={0}><table className="cr-table"><thead><tr>
        <th scope="col">District</th><th scope="col">Condition</th><th scope="col">Depth (m)</th><th scope="col">Reference (m)</th><th scope="col">Departure (SD)</th>
      </tr></thead><tbody>{ordered.map(r=><tr key={r.district_name}><th scope="row"><button className="ds-link" type="button" onClick={()=>onSelect(r.district_name)} aria-pressed={r.district_name===active.district_name}>{r.district_name}</button></th><td><Status category={r[mode].category}/></td><td>{fmt(r[mode].depth_m)}</td><td>{fmt(r.baseline.mean_m)}</td><td>{signed(r[mode].z)}</td></tr>)}</tbody></table></div>
      <details><summary>How conditions are calculated</summary><p className="cr-muted">Depth minus the same-calendar-month mean, divided by its sample standard deviation. At least four baseline years and nonzero variation are needed. Higher stress: z ≥ 1; lower stress: z ≤ −1; otherwise typical. These screening thresholds are not official drought classifications.</p></details>
    </section>
  </>
}
export default function DistrictStressWorkspace({request,revision}){
  const [month,setMonth]=useState(STRESS_MONTHS.at(-1)),[lag,setLag]=useState('3'),[mode,setMode]=useState('enso'),[district,setDistrict]=useState('Hyderabad')
  const key=useMemo(()=>({request,month,lag,revision}),[request,month,lag,revision])
  const [result,setResult]=useState(null)
  useEffect(()=>{
    const ctrl=new AbortController()
    async function load(){
      try{const data=await loadDistrictStress(key.request,key.month,key.lag,{signal:ctrl.signal});if(!ctrl.signal.aborted)setResult({key,data})}
      catch(e){if(!ctrl.signal.aborted)setResult({key,error:message(e)})}
    }
    void load()
    return()=>ctrl.abort()
  },[key])
  const current=result?.key===key?result:null
  return <>
    <section className="cr-card"><h3>District water-stress assessment</h3>
      <div className="cr-controls">
        <Choice label="Assessment month" value={month} onChange={setMonth} items={[...STRESS_MONTHS].reverse().map(m=>[m,labelMonth(m)])}/>
        <Choice label="Groundwater view" value={mode} onChange={setMode} items={Object.entries(MODES)}/>
        <Choice label="ENSO lag" value={lag} onChange={setLag} items={['3','6','12'].map(m=>[m,m+' months'])}/>
      </div>
      <p className="cr-muted">Historical assessment · 33 districts · 2023–2025</p>
    </section>
    {!current?<p className="cr-status" role="status">Loading district conditions…</p>:current.error?<p className="cr-error" role="alert">{current.error}</p>:<Result data={current.data} mode={mode} selected={district} onSelect={setDistrict}/>}
  </>
}
