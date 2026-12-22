import test from 'node:test'
import assert from 'node:assert/strict'
import {
  PRIORITY_STYLES, readRiskSnapshot, buildRiskOverlay,
  transferOptions, findTransferConnection,
} from '../src/features/network/networkVisualEvidence.js'
const id='custom_network_v1', date='2025-12-31'
const row=(pipe_id,maintenance_category='SERVICE_CRITICAL')=>({pipe_id,maintenance_category,network_id:id,assessment_date:date})
const apiFor=(rows,patch={})=>({
  async listAssessments(query,{signal}){
    assert.equal(query.network_id,id)
    assert.ok(signal instanceof AbortSignal)
    return {network_id:id,latest_assessment_date:date,assessments:[{assessment_date:date,pipe_count:rows.length}]}
  },
  async getRisks(query,{signal}){
    assert.equal(query.network_id,id)
    assert.equal(query.assessment_date,date)
    assert.ok(signal instanceof AbortSignal)
    const page=rows.slice(query.offset,query.offset+query.limit)
    return {network_id:id,assessment_date:date,offset:query.offset,total:rows.length,
      rows:page,has_more:query.offset+page.length<rows.length,...patch}
  },
})
const signal=new AbortController().signal
test('loads the latest complete assessment, including multiple pages',async()=>{
  const rows=Array.from({length:257},(_,i)=>row('P'+i,'ROUTINE_MONITORING'))
  const snapshot=await readRiskSnapshot(apiFor(rows),id,'',signal)
  assert.equal(snapshot.date,date)
  assert.deepEqual(snapshot.rows,rows)
})
test('rejects wrong network, inconsistent snapshots and duplicate IDs',async()=>{
  const rows=[row('A'),row('B')]
  await assert.rejects(readRiskSnapshot(apiFor(rows,{network_id:'other'}),id,'',signal))
  await assert.rejects(readRiskSnapshot(apiFor(rows,{assessment_date:'2024-12-31'}),id,'',signal))
  await assert.rejects(readRiskSnapshot(apiFor(rows,{total:3}),id,'',signal))
  await assert.rejects(readRiskSnapshot(apiFor([row('A'),row('A')]),id,'',signal))
  await assert.rejects(readRiskSnapshot(apiFor([row('A','UNKNOWN')]),id,'',signal))
})
test('represents no assessment explicitly without loading a fake snapshot',async()=>{
  const result=await readRiskSnapshot({
    listAssessments:async()=>({network_id:id,latest_assessment_date:null,assessments:[]}),
    getRisks:()=>{throw Error('should not call')},
  },id,'',signal)
  assert.deepEqual(result,{dates:[],date:null,rows:[]})
})
test('maps categories by exact pipeline ID and separates missing records',()=>{
  const pipes=['A','B','C','D','E'].map(pipe_id=>({pipe_id}))
  const rows=[row('A','ROUTINE_MONITORING'),row('B','ENGINEERING_REVIEW_REQUIRED'),
    row('C','STRUCTURAL_DEPENDENCY'),row('D'),row('OTHER')]
  const overlay=buildRiskOverlay(pipes,rows)
  assert.equal(overlay.mappedRows.length,4)
  assert.equal(overlay.unmatched,1)
  assert.deepEqual(overlay.counts,{ROUTINE_MONITORING:1,ENGINEERING_REVIEW_REQUIRED:1,
    STRUCTURAL_DEPENDENCY:1,SERVICE_CRITICAL:1,UNASSESSED:1})
  assert.equal(overlay.styles.get('D').color,PRIORITY_STYLES.SERVICE_CRITICAL.color)
  assert.ok(overlay.styles.get('D').order>overlay.styles.get('A').order)
  assert.equal(overlay.styles.get('E').category,'UNASSESSED')
  assert.throws(()=>buildRiskOverlay(pipes,[row('A'),row('A')]))
})
test('highlights only an exact stored connection with matching endpoint areas',()=>{
  const records=[{connection_id:'IZ_B_E',zone_a:'B',zone_b:'E'},
    {connection_id:'IZ_A_C',zone_a:'A',zone_b:'C'}]
  const data={strategies:[{case_id:'verified',selected_connection_id:'IZ_B_E',
    selected_donor:'E',selected_receiver:'B',verified_donor_transfer:true,net_transfer_m3:300,
    shortage_reduction_m3:280,verification_status:'ACCEPTED'},
    {case_id:'no transfer',selected_connection_id:null}],
    candidates:[{scenario_id:'shortage',connection_id:'IZ_A_C',donor:'A',receiver:'C',
      verified_transfer:false,transferable_volume_m3:null,screening_state:'CLOSED_TIE_REVIEW'}]}
  const [verified,candidate]=transferOptions(data)
  assert.ok(verified.verified)
  assert.equal(verified.volume,300)
  assert.equal(candidate.volume,null)
  assert.equal(candidate.verified,false)
  assert.equal(findTransferConnection(records,verified),records[0])
  assert.equal(findTransferConnection(records,candidate),records[1])
  assert.equal(findTransferConnection(records,{...verified,receiver:'A'}),null)
  assert.equal(findTransferConnection(records,{...verified,connectionId:'nonexistent'}),null)
})
