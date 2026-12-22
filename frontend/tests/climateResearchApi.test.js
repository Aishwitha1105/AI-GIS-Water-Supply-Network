import test from 'node:test'
import assert from 'node:assert/strict'
import { createClimateResearchApi,validateResearchQuery,ABLATION,ENSO } from '../src/api/climateResearchApi.js'

const base=['seasonal_naive','persistence','xgboost_historical','xgboost_enso']
const all=[...base,'xgboost_climate','xgboost_climate_enso']
const featureCounts={xgboost_historical:11,xgboost_enso:14,xgboost_climate:25,xgboost_climate_enso:28}
const snapshot='climate_research_v1',excluded='Bhadradri Kothagudem'
const names=['Hyderabad','Karimnagar',...Array.from({length:30},(_,i)=>'District '+String.fromCharCode(65+Math.floor(i/26))+String.fromCharCode(65+i%26))]
const dates=(year,n)=>Array.from({length:n},(_,i)=>new Date(Date.UTC(year,i,1)).toISOString().slice(0,10))
const metadata={snapshot_id:snapshot,data_mode:'RETROSPECTIVE_FORECAST_EVALUATION',is_synthetic:false,live_forecast:false,real_world_validation:false,production_approved:false,physical_control_enabled:false,human_review_required:true,forecast_horizon_months:1}
const {forecast_horizon_months:unusedHorizon,...common}=metadata
assert.equal(unusedHorizon,1)
const historical={...common,data_mode:'HISTORICAL_OBSERVATIONS',live_monitoring:false}
function experiment(id){
  const a=id===ABLATION,models=a?all:base
  return {experiment_id:id,district_count:a?32:33,model_count:models.length,districts:a?names:[...names,excluded],excluded_districts:a?[excluded]:[],
    models:models.map(key=>({model_key:key,model_family:Object.hasOwn(featureCounts,key)?'XGBoost':'statistical_baseline',feature_count:featureCounts[key]??null}))}
}
const cat={metadata,experiments:[experiment(ABLATION),experiment(ENSO)]}
const measure=(count,mae)=>({sample_count:count,mae_m:mae,rmse_m:mae+0.1,r2:0.8})
function comparison(id){
  const e=experiment(id),rank=['xgboost_enso','xgboost_historical','persistence','seasonal_naive','xgboost_climate','xgboost_climate_enso'].filter(k=>e.models.some(m=>m.model_key===k))
  const testRank=[rank[1],rank[0],...rank.slice(2)]
  return {metadata,experiment_id:id,district_count:e.district_count,
    validation:rank.map((key,i)=>({model_key:key,split:'validation',...measure(e.district_count*12,0.5+i/10)})),
    test:testRank.map((key,i)=>({model_key:key,split:'test',...measure(e.district_count*24,0.55+i/10)})),
    validation_selected_model:rank[0],lowest_test_mae_model:testRank[0]}
}
const q={experiment_id:ABLATION,split:'test',district_name:'Hyderabad'}
const oniContext={oni_c:0.6,oni_condition:'Warm',oni_lag_3m:null,oni_lag_6m:0,oni_lag_12m:-0.5}
const series={metadata,...q,unit:'m below ground level',count:24,model_keys:all,oni_c_is_historical_context_not_advance_input:true,
  rows:dates(2024,24).map((month,i)=>({month,...oniContext,actual_depth_m:10+i/10,predictions:Object.fromEntries(all.map((k,j)=>[k,10+i/10+j/10]))}))}
const dq={experiment_id:ABLATION,split:'test',model_key:'xgboost_historical'}
const districts={metadata,...dq,count:32,rows:names.map((district_name,i)=>({district_name,...measure(24,i/10)}))}
const fq={experiment_id:ABLATION,model_key:'xgboost_climate_enso'}
const feature={metadata,...fq,count:59,method:'XGBoost stored feature_importances_',causal_explanation:false,
  rows:Array.from({length:59},(_,i)=>({feature_name:'encoded '+i,importance:(59-i)/1770}))}
const values=Array.from({length:420},(_,i)=>[-0.5,0,0.5,null][i%4])
const rows=dates(1991,420).map((month,i)=>({month,season:['DJF','JFM','FMA','MAM','AMJ','MJJ','JJA','JAS','ASO','SON','OND','NDJ'][i%12],
  oni_c:values[i],oni_condition:['Cool','Neutral','Warm','Missing'][i%4],...Object.fromEntries([3,6,12].map(n=>['oni_lag_'+n+'m',values[i-n]??null]))}))
const oni={metadata:historical,source:'NOAA CPC / PSL',index:'Oceanic Niño Index (ONI)',unit:'°C',threshold_conditions_not_official_episodes:true,count:420,
  condition_counts:{Warm:105,Cool:105,Neutral:105,Missing:105},rows}
const api=(data,status=200)=>createClimateResearchApi(async()=>({status,data}))
const mutate=(data,fn)=>{const copy=structuredClone(data);fn(copy);return copy}
const invalid=(action,query,data)=>assert.rejects(()=>api(data).get(action,query),e=>e.code==='INVALID_API_RESPONSE')

test('requires authenticated request, uses exact path and signal without identity selector',async()=>{
  assert.throws(()=>createClimateResearchApi())
  const ctrl=new AbortController()
  const client=createClimateResearchApi(async(path,opts)=>{
    assert.equal(path,'/climate-research/series')
    assert.deepEqual(opts,{method:'GET',query:q,signal:ctrl.signal})
    return {status:200,data:series}
  })
  assert.deepEqual(await client.get('series',q,{signal:ctrl.signal}),series)
})
test('rejects unexpected query fields, wrong cohorts, unsupported models and malformed selections',()=>{
  for(const [action,query] of [['catalogue',{role:'admin'}],['comparison',{experiment_id:[ABLATION,ENSO]}],['series',{...q,district_name:excluded}],
    ['series',{...q,split:'future'}],['series',{...q,district_name:"a' OR 1=1"}],['series',null],['districts',{...dq,experiment_id:ENSO,model_key:'xgboost_climate'}],
    ['feature-importance',{...fq,experiment_id:ENSO}],['feature-importance',{...fq,model_key:'persistence'}],['__proto__',{}]])
    assert.throws(()=>validateResearchQuery(action,query),e=>e.code==='INVALID_CLIMATE_RESEARCH_QUERY')
})
test('catalogue keeps two experiment cohorts, exclusions, model families and feature counts separate',async()=>{
  assert.deepEqual(await api(cat).get('catalogue'),cat)
  for(const c of [mutate(cat,v=>v.experiments[0].districts[0]=excluded),mutate(cat,v=>v.experiments[0].models[2].feature_count=12),
    mutate(cat,v=>v.experiments[1].districts[0]='Other District'),mutate(cat,v=>v.experiments[0].excluded_districts=[]),
    mutate(cat,v=>v.experiments[0].models[2].artifact_path='private')])await invalid('catalogue',{},c)
})
test('rejects misleading live flags, wrong snapshot, horizon and extra metadata',async()=>{
  for(const c of [mutate(cat,v=>v.metadata.live_forecast=true),mutate(cat,v=>v.metadata.snapshot_id='other'),
    mutate(cat,v=>v.metadata.forecast_horizon_months=12),mutate(cat,v=>v.metadata.token='private'),mutate(cat,v=>v.metadata.is_synthetic=true)])
    await invalid('catalogue',{},c)
})
test('comparison separates validation-selected model and best test result; validates sample counts for both cohorts',async()=>{
  for(const id of [ABLATION,ENSO]){
    const data=comparison(id);assert.deepEqual(await api(data).get('comparison',{experiment_id:id}),data)
    for(const c of [mutate(data,v=>v.validation_selected_model=v.lowest_test_mae_model),
      mutate(data,v=>v.test[0].sample_count++),mutate(data,v=>v.test.reverse()),mutate(data,v=>v.test[0].rmse_m=0),
      mutate(data,v=>v.test[0].r2=1.2),mutate(data,v=>v.test[0].mae_m='0.5')])
      await invalid('comparison',{experiment_id:id},c)
  }
})
test('district metrics require full unique rows and correct model, period and district exclusion',async()=>{
  assert.deepEqual(await api(districts).get('districts',dq),districts)
  for(const c of [mutate(districts,v=>v.rows[1].district_name=v.rows[0].district_name),mutate(districts,v=>v.rows[0].district_name=excluded),
    mutate(districts,v=>v.rows[0].sample_count=12),mutate(districts,v=>v.model_key='persistence'),mutate(districts,v=>v.rows[0].user_id='1')])
    await invalid('districts',dq,c)
})
test('series validates complete chronological paired predictions, context fields and selection',async()=>{
  assert.deepEqual(await api(series).get('series',q),series)
  for(const c of [mutate(series,v=>v.rows[1].month=v.rows[0].month),mutate(series,v=>delete v.rows[0].predictions.persistence),
    mutate(series,v=>v.rows[0].predictions.persistence=null),mutate(series,v=>v.district_name='Karimnagar'),
    mutate(series,v=>v.oni_c_is_historical_context_not_advance_input=false),mutate(series,v=>v.rows[0].oni_condition='Neutral')])
    await invalid('series',q,c)
})
test('historical ONI validates all 420 months, actual threshold counts and lag alignment',async()=>{
  assert.deepEqual(await api(oni).get('enso'),oni)
  for(const c of [mutate(oni,v=>v.condition_counts.Warm++),mutate(oni,v=>v.rows[0].season='JJA'),
    mutate(oni,v=>v.rows[30].oni_lag_3m=7),mutate(oni,v=>v.rows[5].month='1991-06-02'),
    mutate(oni,v=>v.threshold_conditions_not_official_episodes=false)])
    await invalid('enso',{},c)
})
test('encoded feature weights are sorted and non-causal, with exact model and count',async()=>{
  assert.deepEqual(await api(feature).get('feature-importance',fq),feature)
  for(const c of [mutate(feature,v=>v.causal_explanation=true),mutate(feature,v=>v.rows.reverse()),mutate(feature,v=>v.rows[0].importance=1.1),
    mutate(feature,v=>v.rows[1].feature_name=v.rows[0].feature_name),mutate(feature,v=>v.rows.pop())])
    await invalid('feature-importance',fq,c)
})
test('cancellation, authorization errors and non-200 responses are preserved or rejected',async()=>{
  const ctrl=new AbortController()
  ctrl.abort()
  await assert.rejects(()=>api(cat).get('catalogue',{}, {signal:ctrl.signal}),e=>e.code==='REQUEST_CANCELLED')
  const error=new Error('Unauthorized')
  await assert.rejects(()=>createClimateResearchApi(async()=>{throw error}).get('catalogue'),e=>e===error)
  await assert.rejects(()=>api(cat,201).get('catalogue'),e=>e.code==='INVALID_API_RESPONSE')
})