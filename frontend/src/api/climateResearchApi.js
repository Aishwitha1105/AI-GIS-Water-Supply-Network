import { ApiError } from '../utils/apiError.js'

export const ABLATION = 'climate_ablation_32'
export const ENSO = 'enso_comparison_33'
export const MODEL_LABELS = Object.freeze({
  seasonal_naive: 'Seasonal naive',
  persistence: 'Persistence',
  xgboost_historical: 'Historical XGBoost',
  xgboost_enso: 'ENSO XGBoost',
  xgboost_climate: 'Climate XGBoost',
  xgboost_climate_enso: 'Climate + ENSO XGBoost',
})
const BASE = ['seasonal_naive','persistence','xgboost_historical','xgboost_enso']
const FEATURES = Object.freeze({xgboost_historical:11,xgboost_enso:14,xgboost_climate:25,xgboost_climate_enso:28})
const SPECS = Object.freeze({
  [ABLATION]: {count:32,models:[...BASE,'xgboost_climate','xgboost_climate_enso']},
  [ENSO]: {count:33,models:BASE},
})
const EXCLUDED='Bhadradri Kothagudem'
const CONDITIONS=['Warm','Cool','Neutral','Missing']
const SEASONS=['DJF','JFM','FMA','MAM','AMJ','MJJ','JJA','JAS','ASO','SON','OND','NDJ']
const SPLITS=['validation','test']
const QUERIES=Object.freeze({
  catalogue:[], enso:[], comparison:['experiment_id'],
  districts:['experiment_id','split','model_key'],
  series:['experiment_id','split','district_name'],
  'feature-importance':['experiment_id','model_key'],
})
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v))
const exact=(v,keys)=>object(v)&&Reflect.ownKeys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))
const unique=(v)=>new Set(v).size===v.length
const same=(a,b)=>Array.isArray(a)&&a.length===b.length&&unique(a)&&a.every(v=>b.includes(v))
const district=v=>typeof v==='string'&&v.length<=150&&/^[A-Za-z]+(?:[ -][A-Za-z]+)*$/.test(v)
const months=(year,n)=>Array.from({length:n},(_,i)=>new Date(Date.UTC(year,i,1)).toISOString().slice(0,10))
const calendar=split=>split==='validation'?months(2023,12):months(2024,24)
const nullableNumber=v=>v===null||Number.isFinite(v)
const condition=v=>v===null?'Missing':v>=0.5?'Warm':v<=-0.5?'Cool':'Neutral'
function ensure(ok){
  if(!ok)throw new ApiError('Unexpected climate research response.',{code:'INVALID_API_RESPONSE'})
}
function bad(){
  throw new ApiError('Invalid climate research selection.',{code:'INVALID_CLIMATE_RESEARCH_QUERY'})
}
export function validateResearchQuery(action,query={}){
  if(!Object.hasOwn(QUERIES,action)||!exact(query,QUERIES[action])||
    !Object.values(query).every(v=>typeof v==='string'))bad()
  if(Object.hasOwn(query,'experiment_id')&&!Object.hasOwn(SPECS,query.experiment_id))bad()
  if(Object.hasOwn(query,'model_key')&&!SPECS[query.experiment_id].models.includes(query.model_key))bad()
  if(Object.hasOwn(query,'split')&&!SPLITS.includes(query.split))bad()
  if(Object.hasOwn(query,'district_name')&&(!district(query.district_name)||(query.experiment_id===ABLATION&&query.district_name===EXCLUDED)))bad()
  if(action==='feature-importance'&&(query.experiment_id!==ABLATION||!Object.hasOwn(FEATURES,query.model_key)))bad()
  return {...query}
}
function metadata(v,historical){
  const extra=historical?'live_monitoring':'forecast_horizon_months'
  ensure(exact(v,['snapshot_id','data_mode','is_synthetic','live_forecast','real_world_validation','production_approved','physical_control_enabled','human_review_required',extra])&&
    v.snapshot_id==='climate_research_v1'&&v.data_mode===(historical?'HISTORICAL_OBSERVATIONS':'RETROSPECTIVE_FORECAST_EVALUATION')&&
    ['is_synthetic','live_forecast','real_world_validation','production_approved','physical_control_enabled'].every(k=>v[k]===false)&&
    v.human_review_required===true&&(historical?v[extra]===false:v[extra]===1))
}
function checkMetric(r,n,nullableR2=false){
  ensure(r.sample_count===n&&Number.isFinite(r.mae_m)&&r.mae_m>=0&&Number.isFinite(r.rmse_m)&&r.rmse_m+1e-9>=r.mae_m&&
    ((nullableR2&&r.r2===null)||(Number.isFinite(r.r2)&&r.r2<=1+1e-9)))
}
function checkONI(r){
  ensure(['oni_c','oni_lag_3m','oni_lag_6m','oni_lag_12m'].every(k=>nullableNumber(r[k]))&&r.oni_condition===condition(r.oni_c))
}
function catalogue(data){
  ensure(exact(data,['metadata','experiments'])&&Array.isArray(data.experiments)&&
    same(data.experiments.map(e=>e?.experiment_id),[ABLATION,ENSO]))
  for(const e of data.experiments){
    const spec=SPECS[e.experiment_id]
    ensure(exact(e,['experiment_id','district_count','model_count','models','districts','excluded_districts'])&&
      e.district_count===spec.count&&e.model_count===spec.models.length&&
      Array.isArray(e.districts)&&e.districts.length===spec.count&&unique(e.districts)&&e.districts.every(district)&&
      same(e.excluded_districts,e.experiment_id===ABLATION?[EXCLUDED]:[])&&
      Array.isArray(e.models)&&same(e.models.map(m=>m?.model_key),spec.models))
    for(const m of e.models){
      const xgb=Object.hasOwn(FEATURES,m.model_key)
      ensure(exact(m,['model_key','model_family','feature_count'])&&
        m.model_family===(xgb?'XGBoost':'statistical_baseline')&&m.feature_count===(xgb?FEATURES[m.model_key]:null))
    }
  }
  const a=data.experiments.find(e=>e.experiment_id===ABLATION)
  const enso=data.experiments.find(e=>e.experiment_id===ENSO)
  ensure(same(enso.districts,[...a.districts,EXCLUDED]))
}
function enso(data){
  ensure(exact(data,['metadata','source','index','unit','threshold_conditions_not_official_episodes','count','condition_counts','rows'])&&
    data.source==='NOAA CPC / PSL'&&data.index==='Oceanic Niño Index (ONI)'&&data.unit==='°C'&&
    data.threshold_conditions_not_official_episodes===true&&data.count===420&&Array.isArray(data.rows)&&data.rows.length===420&&
    exact(data.condition_counts,CONDITIONS))
  const dates=months(1991,420),counts=Object.fromEntries(CONDITIONS.map(k=>[k,0]))
  data.rows.forEach((r,i)=>{
    ensure(exact(r,['month','season','oni_c','oni_condition','oni_lag_3m','oni_lag_6m','oni_lag_12m'])&&r.month===dates[i]&&r.season===SEASONS[i%12])
    checkONI(r);counts[r.oni_condition]++
    for(const n of [3,6,12])if(i>=n){
      const lag=r['oni_lag_'+n+'m'],expected=data.rows[i-n].oni_c
      ensure(lag===expected||(lag!==null&&expected!==null&&Math.abs(lag-expected)<=1e-7))
    }
  })
  ensure(CONDITIONS.every(k=>data.condition_counts[k]===counts[k]))
}
function comparison(data,q){
  const spec=SPECS[q.experiment_id]
  ensure(exact(data,['metadata','experiment_id','district_count','validation','test','validation_selected_model','lowest_test_mae_model'])&&data.district_count===spec.count)
  for(const split of SPLITS){
    const list=data[split]
    ensure(Array.isArray(list)&&same(list.map(r=>r?.model_key),spec.models))
    list.forEach((r,i)=>{
      ensure(exact(r,['model_key','split','sample_count','mae_m','rmse_m','r2'])&&r.split===split)
      checkMetric(r,spec.count*calendar(split).length)
      if(i)ensure(list[i-1].mae_m<=r.mae_m)
    })
  }
  ensure(data.validation_selected_model===data.validation[0].model_key&&data.lowest_test_mae_model===data.test[0].model_key)
}
function districts(data,q){
  const spec=SPECS[q.experiment_id]
  ensure(exact(data,['metadata','experiment_id','split','model_key','count','rows'])&&data.count===spec.count&&Array.isArray(data.rows)&&data.rows.length===spec.count)
  ensure(unique(data.rows.map(r=>r?.district_name)))
  for(const r of data.rows){
    ensure(exact(r,['district_name','sample_count','mae_m','rmse_m','r2'])&&district(r.district_name))
    checkMetric(r,calendar(q.split).length,true)
  }
  ensure(data.rows.some(r=>r.district_name===EXCLUDED)===(q.experiment_id===ENSO))
}
function series(data,q){
  const dates=calendar(q.split),spec=SPECS[q.experiment_id]
  ensure(exact(data,['metadata','experiment_id','split','district_name','unit','count','model_keys','oni_c_is_historical_context_not_advance_input','rows'])&&
    data.unit==='m below ground level'&&data.count===dates.length&&same(data.model_keys,spec.models)&&
    data.oni_c_is_historical_context_not_advance_input===true&&Array.isArray(data.rows)&&data.rows.length===dates.length)
  data.rows.forEach((r,i)=>{
    ensure(exact(r,['month','actual_depth_m','oni_c','oni_condition','oni_lag_3m','oni_lag_6m','oni_lag_12m','predictions'])&&
      r.month===dates[i]&&Number.isFinite(r.actual_depth_m)&&exact(r.predictions,spec.models)&&Object.values(r.predictions).every(Number.isFinite))
    checkONI(r)
  })
}
function importance(data,q){
  const count=FEATURES[q.model_key]-1+32
  ensure(exact(data,['metadata','experiment_id','model_key','method','causal_explanation','count','rows'])&&
    data.method==='XGBoost stored feature_importances_'&&data.causal_explanation===false&&data.count===count&&
    Array.isArray(data.rows)&&data.rows.length===count&&unique(data.rows.map(r=>r?.feature_name)))
  data.rows.forEach((r,i)=>{
    ensure(exact(r,['feature_name','importance'])&&typeof r.feature_name==='string'&&r.feature_name.length>0&&r.feature_name.length<=200&&
      Number.isFinite(r.importance)&&r.importance>=0&&r.importance<=1&&(!i||data.rows[i-1].importance>=r.importance))
  })
}
const VALIDATORS={catalogue,enso,comparison,districts,series,'feature-importance':importance}
export function createClimateResearchApi(request){
  if(typeof request!=='function')throw new Error('Authenticated request function required')
  return Object.freeze({
    async get(action,query={}, {signal}={}){
      const q=validateResearchQuery(action,query)
      const response=await request('/climate-research/'+action,{method:'GET',...(Object.keys(q).length?{query:q}:{}),signal})
      if(signal?.aborted)throw new ApiError('Climate research request cancelled.',{code:'REQUEST_CANCELLED'})
      ensure(response?.status===200&&object(response.data))
      const data=response.data
      metadata(data.metadata,action==='enso')
      ensure(Object.entries(q).every(([k,v])=>data[k]===v))
      VALIDATORS[action](data,q)
      return data
    }
  })
}