export const PRIORITY_STYLES=Object.freeze({
  ROUTINE_MONITORING:{label:'Routine monitoring',color:'#26836a',width:1.7,order:0},
  ENGINEERING_REVIEW_REQUIRED:{label:'Engineering review',color:'#c98b20',width:3.2,order:2},
  STRUCTURAL_DEPENDENCY:{label:'Structural dependency',color:'#7958b5',width:4,order:3},
  SERVICE_CRITICAL:{label:'Service-critical',color:'#d13d47',width:5.3,order:4},
  UNASSESSED:{label:'Not assessed',color:'#9aa8b3',width:1.8,order:1},
})
export const isPriority=category=>Object.hasOwn(PRIORITY_STYLES,category)&&category!=='UNASSESSED'
const bad=()=>{throw new Error('Inconsistent visualization evidence.')}
const isDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&
  Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value
const count=value=>Number.isSafeInteger(value)&&value>=0

// Retrieve a single assessment snapshot. Never combine dates or count missing
// assessments as routine monitoring.
export async function readRiskSnapshot(api,networkId,date,signal){
  const catalogue=await api.listAssessments({network_id:networkId},{signal})
  if(catalogue.network_id!==networkId||!Array.isArray(catalogue.assessments)||
    catalogue.assessments.length>200)bad()
  const dates=new Set()
  for(const row of catalogue.assessments){
    if(!isDate(row.assessment_date)||!count(row.pipe_count)||dates.has(row.assessment_date))bad()
    dates.add(row.assessment_date)
  }
  const latest=[...dates].sort().at(-1)??null
  if(catalogue.latest_assessment_date!==latest)bad()
  const chosen=date||latest
  if(!chosen)return {dates:catalogue.assessments,date:null,rows:[]}
  if(!dates.has(chosen))bad()
  const expected=catalogue.assessments.find(row=>row.assessment_date===chosen).pipe_count
  if(expected>10000)bad()
  const rows=[], identifiers=new Set()
  let offset=0
  do{
    const page=await api.getRisks({network_id:networkId,assessment_date:chosen,limit:250,offset},{signal})
    if(page.network_id!==networkId||page.assessment_date!==chosen||page.total!==expected||
      page.offset!==offset||!Array.isArray(page.rows)||page.rows.length>250||
      (!page.rows.length&&offset<expected))bad()
    for(const row of page.rows){
      if(typeof row.pipe_id!=='string'||!row.pipe_id||identifiers.has(row.pipe_id)||
        !isPriority(row.maintenance_category)||
        (row.assessment_date!==undefined&&row.assessment_date!==chosen)||
        (row.network_id!==undefined&&row.network_id!==networkId))bad()
      identifiers.add(row.pipe_id)
      rows.push(row)
    }
    offset+=page.rows.length
    if(offset>expected||page.has_more!==(offset<expected))bad()
  }while(offset<expected)
  return {dates:catalogue.assessments,date:chosen,rows}
}

export function buildRiskOverlay(pipes,rows){
  const byId=new Map()
  for(const row of rows){
    if(byId.has(row.pipe_id)||!isPriority(row.maintenance_category))bad()
    byId.set(row.pipe_id,row)
  }
  const counts=Object.fromEntries(Object.keys(PRIORITY_STYLES).map(key=>[key,0]))
  const styles=new Map()
  const spatialIds=new Set()
  const mappedRows=[]
  for(const pipe of pipes){
    const id=pipe.pipe_id
    if(spatialIds.has(id))bad()
    spatialIds.add(id)
    const row=byId.get(id)
    const category=row?.maintenance_category??'UNASSESSED'
    counts[category]++
    styles.set(id,{...PRIORITY_STYLES[category],category})
    if(row)mappedRows.push(row)
  }
  return {byId,styles,counts,mappedRows,unmatched:rows.filter(row=>!spatialIds.has(row.pipe_id)).length}
}

export function transferOptions(data){
  const strategies=data.strategies.filter(row=>row.selected_connection_id&&row.selected_donor&&row.selected_receiver)
    .map(row=>({
      key:JSON.stringify(['strategy',row.case_id]), label:'Strategy · '+row.case_id,
      connectionId:row.selected_connection_id,donor:row.selected_donor,receiver:row.selected_receiver,
      verified:row.verified_donor_transfer===true,volume:row.net_transfer_m3,shortageReduction:row.shortage_reduction_m3,
      state:row.verification_status??row.decision,kind:'strategy',
    }))
  const candidates=data.candidates.map(row=>({
    key:JSON.stringify(['candidate',row.scenario_id,row.connection_id,row.donor,row.receiver]),
    label:row.scenario_id+' · '+row.donor+' → '+row.receiver,
    connectionId:row.connection_id,donor:row.donor,receiver:row.receiver,
    verified:row.verified_transfer===true,volume:row.transferable_volume_m3,shortageReduction:null,
    state:row.screening_state,kind:'candidate',
  }))
  return [...strategies,...candidates].sort((a,b)=>Number(b.verified)-Number(a.verified))
}

// A transfer case may only highlight the exact existing connection and
// matching endpoint zones. This is not an inferred full pipe-by-pipe route.
export function findTransferConnection(records,option){
  if(!option||option.donor===option.receiver)return null
  const matches=records.filter(row=>row.connection_id===option.connectionId&&
    ((row.zone_a===option.donor&&row.zone_b===option.receiver)||
     (row.zone_b===option.donor&&row.zone_a===option.receiver)))
  return matches.length===1?matches[0]:null
}
