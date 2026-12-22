import { ApiError } from '../utils/apiError.js'

export const STRESS_MONTHS=Object.freeze(Array.from({length:36},(_,i)=>new Date(Date.UTC(2023,i,1)).toISOString().slice(0,10)))
export const STRESS_CATEGORIES=Object.freeze({higher_stress:'Higher stress',typical:'Typical depth',lower_stress:'Lower stress',unavailable:'Insufficient data'})
const numeric=v=>v===null||Number.isFinite(v)
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)
const count=(v,max)=>Number.isSafeInteger(v)&&v>=0&&v<=max
const sameNumber=(a,b)=>a===b||(Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<1e-7)
const category=z=>z===null?'unavailable':z>=1?'higher_stress':z<=-1?'lower_stress':'typical'
const phase=v=>v===null?'Missing':v>=.5?'Warm':v<=-.5?'Cool':'Neutral'
function ensure(ok){if(!ok)throw new ApiError('Invalid district assessment data.',{code:'INVALID_API_RESPONSE'})}
function model(v,b){
  ensure(object(v)&&Number.isFinite(v.depth_m)&&numeric(v.z)&&Object.hasOwn(STRESS_CATEGORIES,v.category))
  const z=b.count>=4&&Number.isFinite(b.mean_m)&&Number.isFinite(b.stddev_m)&&b.stddev_m>1e-9?(v.depth_m-b.mean_m)/b.stddev_m:null
  ensure(sameNumber(z,v.z)&&v.category===category(v.z))
}
function ring(v){return Array.isArray(v)&&v.length>=4&&v.every(p=>Array.isArray(p)&&p.length===2&&Number.isFinite(p[0])&&Number.isFinite(p[1])&&p[0]>=-180&&p[0]<=180&&p[1]>=-90&&p[1]<=90)&&v[0][0]===v.at(-1)[0]&&v[0][1]===v.at(-1)[1]}
function polygon(v){return Array.isArray(v)&&v.length>0&&v.every(ring)}
export function validateDistrictStress(data,month,lag){
  ensure(object(data)&&object(data.metadata)&&data.metadata.data_mode==='RETROSPECTIVE_GROUNDWATER_SCREENING'&&
    data.metadata.forecast_horizon_months===1&&data.metadata.available_supply_estimated===false&&data.metadata.causal_effect_estimated===false&&data.metadata.physical_control_enabled===false&&
    data.month===month&&data.lag_months===Number(lag)&&data.baseline_period==='2016–2022'&&data.association_period==='2023–2025'&&data.min_baseline_years===4&&data.min_condition_months===3&&
    object(data.oni)&&numeric(data.oni.target_c)&&numeric(data.oni.lagged_c)&&data.oni.lagged_condition===phase(data.oni.lagged_c)&&
    Array.isArray(data.districts)&&data.districts.length===33&&new Set(data.districts.map(d=>d?.district_name)).size===33)
  for(const d of data.districts){
    ensure(object(d))
    const b=d.baseline
    ensure(typeof d.district_name==='string'&&/^[A-Za-z]+(?:[ -][A-Za-z]+)*$/.test(d.district_name)&&object(b)&&count(b.count,7)&&numeric(b.mean_m)&&numeric(b.stddev_m)&&
      (b.stddev_m===null||b.stddev_m>=0))
    for(const key of ['observed','historical','enso'])model(d[key],b)
    ensure(sameNumber(d.enso_minus_historical_m,d.enso.depth_m-d.historical.depth_m)&&object(d.association)&&object(d.association.groups))
    const groups=d.association.groups
    for(const key of ['Warm','Neutral','Cool']){
      const g=groups[key]
      ensure(object(g)&&count(g.count,36)&&(g.count<3?g.mean_z===null:Number.isFinite(g.mean_z)))
    }
    ensure(groups.Warm.count+groups.Neutral.count+groups.Cool.count<=36)
    const w=groups.Warm.mean_z,n=groups.Neutral.mean_z
    ensure(sameNumber(d.association.warm_minus_neutral_z,w===null||n===null?null:w-n))
  }
  const names=new Set(data.districts.map(d=>d.district_name))
  ensure(Array.isArray(data.geometry)&&data.geometry.length<=33&&new Set(data.geometry.map(f=>f?.properties?.district_name)).size===data.geometry.length)
  for(const f of data.geometry){
    ensure(f?.type==='Feature'&&object(f.properties)&&names.has(f.properties.district_name)&&numeric(f.properties.latitude)&&numeric(f.properties.longitude)&&
      (f.properties.latitude===null||Math.abs(f.properties.latitude)<=90)&&(f.properties.longitude===null||Math.abs(f.properties.longitude)<=180)&&
      object(f.geometry)&&(f.geometry.type==='Polygon'?polygon(f.geometry.coordinates):f.geometry.type==='MultiPolygon'&&Array.isArray(f.geometry.coordinates)&&f.geometry.coordinates.length>0&&f.geometry.coordinates.every(polygon)))
  }
  return data
}
export async function loadDistrictStress(request,month,lag,{signal}={}){
  if(typeof request!=='function'||!STRESS_MONTHS.includes(month)||!['3','6','12'].includes(lag))throw new ApiError('Invalid district selection.',{code:'INVALID_DISTRICT_STRESS_QUERY'})
  const response=await request('/climate-research/stress',{method:'GET',query:{month,lag_months:lag},signal})
  if(signal?.aborted)throw new ApiError('Request cancelled.',{code:'REQUEST_CANCELLED'})
  ensure(response?.status===200)
  return validateDistrictStress(response.data,month,lag)
}
