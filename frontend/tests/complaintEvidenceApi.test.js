import test from 'node:test'
import assert from 'node:assert/strict'
import { createComplaintEvidenceApi } from '../src/api/complaintEvidenceApi.js'
const cid='9223372036854775807', aid='123'
const item={attachment_id:aid,complaint_id:cid,mime_type:'image/jpeg',size_bytes:3,uploaded_at:'2026-12-19T12:00:00.000Z'}
const boundary={district_name:'Karimnagar',available:true,geometry:{type:'Polygon',coordinates:[[[79,18],[79.1,18],[79.1,18.1],[79,18]]]},source:'Stored boundary',boundary_license:'Source licence'}
const mock=(data,status=200)=>createComplaintEvidenceApi(async()=>({data,status}))
const invalid=fn=>assert.rejects(fn,e=>e.code==='INVALID_API_RESPONSE')
test('requests a district boundary using authenticated GET',async()=>{
  const api=createComplaintEvidenceApi(async(path,options)=>{
    assert.equal(path,'/complaint-evidence/boundary');assert.deepEqual(options,{method:'GET',query:{district_name:'Karimnagar'},signal:undefined})
    return {status:200,data:boundary}
  })
  assert.deepEqual(await api.boundary('Karimnagar'),boundary)
})
test('preserves unavailable boundary and rejects bad geometry or wrong district',async()=>{
  assert.equal((await mock({district_name:'Karimnagar',available:false,geometry:null,source:null,boundary_license:null}).boundary('Karimnagar')).available,false)
  await invalid(()=>mock({...boundary,district_name:'Other'}).boundary('Karimnagar'))
  await invalid(()=>mock({...boundary,geometry:{type:'Point',coordinates:[0,0]}}).boundary('Karimnagar'))
})
test('lists exact private photo metadata and preserves bigint complaint id',async()=>{
  assert.deepEqual(await mock({complaint_id:cid,attachments:[item]}).list(cid),[item])
})
test('rejects cross-complaint metadata, duplicates, extra fields and excessive sizes',async()=>{
  for(const attachments of [[{...item,complaint_id:'2'}],[item,item],[{...item,storage_key:'private'}],[{...item,size_bytes:3000000}]]){
    await invalid(()=>mock({complaint_id:cid,attachments}).list(cid))
  }
})
test('loads authorized JPEG bytes and validates both record identities',async()=>{
  assert.deepEqual(await mock({attachment:item,image_base64:'/9j/'}).get(cid,aid),{attachment:item,image_base64:'/9j/'})
  await invalid(()=>mock({attachment:{...item,attachment_id:'2'},image_base64:'/9j/'}).get(cid,aid))
  await invalid(()=>mock({attachment:item,image_base64:'YWJj'}).get(cid,aid))
  await invalid(()=>mock({attachment:{...item,size_bytes:4},image_base64:'/9j/'}).get(cid,aid))
})
test('uploads only base64 bytes, with no client-supplied identity or file path',async()=>{
  const api=createComplaintEvidenceApi(async(path,options)=>{
    assert.equal(path,'/complaint-evidence/complaints/'+cid)
    assert.deepEqual(options,{method:'POST',body:{image_base64:'YWJj'},signal:undefined})
    return {status:201,data:{attachment:item}}
  })
  assert.deepEqual(await api.upload(cid,'YWJj'),item)
})
test('rejects invalid IDs and encodings before sending the request',async()=>{
  let called=false
  const api=createComplaintEvidenceApi(async()=>{called=true})
  for(const fn of [()=>api.list('9223372036854775808'),()=>api.get(cid,'../photo'),()=>api.upload(cid,'data:image/jpeg;base64,abc'),
    ()=>api.upload(cid,'a'.repeat(3000000)),()=>api.upload(cid,{image_base64:'YWJj',user_id:'1'})])
    await assert.rejects(fn,e=>e.code==='INVALID_EVIDENCE_REQUEST')
  assert.equal(called,false)
})
test('rejects wrong response status and honors cancellation and auth errors',async()=>{
  await invalid(()=>mock({attachment:item},200).upload(cid,'YWJj'))
  const c=new AbortController();c.abort()
  await assert.rejects(()=>mock({complaint_id:cid,attachments:[]}).list(cid,{signal:c.signal}),e=>e.code==='REQUEST_CANCELLED')
  const denied=Object.assign(new Error('Access denied'),{status:403})
  await assert.rejects(()=>createComplaintEvidenceApi(async()=>{throw denied}).list(cid),e=>e===denied)
})