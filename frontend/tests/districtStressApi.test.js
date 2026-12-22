import test from 'node:test'
import assert from 'node:assert/strict'
import {loadDistrictStress,validateDistrictStress} from '../src/api/districtStressApi.js'
const model=(depth,z,category)=>({depth_m:depth,z,category})
const fixture={metadata:{data_mode:'RETROSPECTIVE_GROUNDWATER_SCREENING',forecast_horizon_months:1,available_supply_estimated:false,causal_effect_estimated:false,physical_control_enabled:false},
  month:'2025-12-01',lag_months:3,baseline_period:'2016–2022',association_period:'2023–2025',min_baseline_years:4,min_condition_months:3,
  oni:{target_c:0,lagged_c:.6,lagged_condition:'Warm'},districts:Array.from({length:33},(_,i)=>({
    district_name:'District '+String.fromCharCode(65+Math.floor(i/26))+String.fromCharCode(65+i%26),
    baseline:{count:7,mean_m:10,stddev_m:2},observed:model(8,-1,'lower_stress'),historical:model(10,0,'typical'),enso:model(12,1,'higher_stress'),
    enso_minus_historical_m:2,association:{groups:{Warm:{count:12,mean_z:1},Neutral:{count:12,mean_z:0},Cool:{count:12,mean_z:-1}},warm_minus_neutral_z:1}
  })),geometry:[]}
fixture.geometry=[{type:'Feature',properties:{district_name:fixture.districts[0].district_name,latitude:18,longitude:79},
  geometry:{type:'Polygon',coordinates:[[[78,18],[79,18],[79,19],[78,18]]]}}]
test('district stress response, exact authenticated query and all 33 districts',async()=>{
  const controller=new AbortController()
  const data=await loadDistrictStress(async(path,options)=>{
    assert.equal(path,'/climate-research/stress')
    assert.deepEqual(options,{method:'GET',query:{month:fixture.month,lag_months:'3'},signal:controller.signal})
    return {status:200,data:fixture}
  },fixture.month,'3',{signal:controller.signal})
  assert.equal(data.districts.length,33)
})
test('rejects fake supply, causal claim, incorrect score, bad map, duplicate district and inconsistent association',()=>{
  for(const edit of [
    v=>v.metadata.available_supply_estimated=true,v=>v.metadata.causal_effect_estimated=true,
    v=>v.districts[0].enso.z=2,v=>v.districts[0].enso.category='typical',v=>v.geometry[0].geometry.coordinates[0][0]=[999,18],
    v=>v.districts[1].district_name=v.districts[0].district_name,v=>v.districts[0].association.warm_minus_neutral_z=7,
    v=>v.districts[0].association.groups.Warm.count=1,v=>v.districts[0]=null
  ]){
    const data=structuredClone(fixture);edit(data)
    assert.throws(()=>validateDistrictStress(data,fixture.month,'3'),e=>e.code==='INVALID_API_RESPONSE')
  }
})
test('insufficient baseline and historical group are retained as unavailable',()=>{
  const data=structuredClone(fixture),d=data.districts[0]
  d.baseline.count=2
  for(const key of ['observed','historical','enso']){d[key].z=null;d[key].category='unavailable'}
  d.association.groups.Warm={count:1,mean_z:null}
  d.association.warm_minus_neutral_z=null
  assert.equal(validateDistrictStress(data,fixture.month,'3').districts[0].enso.z,null)
})
