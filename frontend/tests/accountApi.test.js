import test from 'node:test'
import assert from 'node:assert/strict'
import { createAccountApi } from '../src/api/accountApi.js'

const user = { user_id:'9223372036854775807',first_name:'Account',last_name:null,email:'fixture@example.invalid',
  role_code:'citizen',active:true,created_at:'2026-12-19T12:00:00.000Z' }
const names = { first_name:'Updated',last_name:null }
const passwords = { current_password:'Old password!9',new_password:' New password!8 ' }
const updated = { user:{...user,...names},changed:true,reauthentication_required:false }
const mock = (data, status=200) => createAccountApi(async()=>({data,status}),user)
const badResponse = fn => assert.rejects(fn,error=>error.code==='INVALID_API_RESPONSE')
const badInput = fn => assert.rejects(fn,error=>error.code==='INVALID_ACCOUNT_REQUEST')

test('reads only the signed-in account without an identity selector',async()=>{
  const controller=new AbortController()
  const api=createAccountApi(async(path,options)=>{
    assert.equal(path,'/account/profile')
    assert.deepEqual(options,{method:'GET',signal:controller.signal})
    return {status:200,data:{user}}
  },user)
  assert.deepEqual(await api.getProfile({signal:controller.signal}),user)
})
test('supports the four roles and preserves bigint identifiers',async()=>{
  for(const role_code of ['admin','municipality_officer','field_engineer','citizen']){
    const identity={...user,role_code}
    const api=createAccountApi(async()=>({status:200,data:{user:identity}}),identity)
    assert.equal((await api.getProfile()).user_id,user.user_id)
  }
})
test('rejects another account, altered role/email, inactive identity and leaked credentials',async()=>{
  for(const patch of [{user_id:'2'},{role_code:'admin'},{email:'other@example.invalid'},{active:false},{password_hash:'private'},{token_version:1}]){
    await badResponse(()=>mock({user:{...user,...patch}}).getProfile())
  }
})
test('rejects missing fields, invalid calendar dates and wrong HTTP status',async()=>{
  const {last_name,...missing}=user
  assert.equal(last_name,null)
  await badResponse(()=>mock({user:missing}).getProfile())
  await badResponse(()=>mock({user:{...user,created_at:'2026-02-30T00:00:00.000Z'}}).getProfile())
  await badResponse(()=>mock({user},201).getProfile())
})
test('updates only normalized editable names through PATCH',async()=>{
  const api=createAccountApi(async(path,options)=>{
    assert.equal(path,'/account/profile')
    assert.deepEqual(options,{method:'PATCH',body:names,signal:undefined})
    return {status:200,data:updated}
  },user)
  assert.deepEqual(await api.updateProfile({first_name:' Updated ',last_name:' '}),updated)
})
test('rejects private, empty and unexpected input fields before requesting',async()=>{
  let called=false
  const api=createAccountApi(async()=>{called=true},user)
  for(const fields of [{...names,role_code:'admin'},{...names,email:'other@example.invalid'},
    {...names,user_id:'2'},{...names,first_name:''},{first_name:'Name'},{...names,last_name:'bad\nname'}]){
    await badInput(()=>api.updateProfile(fields))
  }
  assert.equal(called,false)
})
test('reconciles update flags and handles unchanged names',async()=>{
  await badResponse(()=>mock({...updated,changed:'true'}).updateProfile(names))
  await badResponse(()=>mock({...updated,changed:false,reauthentication_required:true}).updateProfile(names))
  const noChange={user,changed:false,reauthentication_required:false}
  assert.deepEqual(await mock(noChange).updateProfile({first_name:'Account',last_name:null}),noChange)
})
test('sends password values unchanged, with no confirmation field or identity override',async()=>{
  const result={changed:true,reauthentication_required:true}
  const api=createAccountApi(async(path,options)=>{
    assert.equal(path,'/account/password')
    assert.deepEqual(options,{method:'PATCH',body:passwords,signal:undefined})
    return {status:200,data:result}
  },user)
  assert.deepEqual(await api.changePassword(passwords),result)
})
test('rejects equal passwords, invalid byte bounds, spoofed fields and control characters',async()=>{
  let called=false
  const api=createAccountApi(async()=>{called=true},user)
  for(const fields of [{...passwords,new_password:passwords.current_password},
    {...passwords,new_password:'é'.repeat(37)},{...passwords,current_password:'bad\nvalue'},
    {...passwords,user_id:'2'},{...passwords,confirm_password:passwords.new_password}]){
    await badInput(()=>api.changePassword(fields))
  }
  assert.equal(called,false)
})
test('requires explicit session revocation success and no private response fields',async()=>{
  for(const data of [{changed:true,reauthentication_required:false},{changed:false,reauthentication_required:true},
    {changed:true,reauthentication_required:true,access_token:'private'}]){
    await badResponse(()=>mock(data).changePassword(passwords))
  }
})
test('honors cancellation and preserves current-password and authentication errors',async()=>{
  const controller=new AbortController();controller.abort()
  await assert.rejects(()=>mock({user}).getProfile({signal:controller.signal}),e=>e.code==='REQUEST_CANCELLED')
  const denied=Object.assign(new Error('Incorrect password'),{status:403,code:'CURRENT_PASSWORD_INCORRECT'})
  const api=createAccountApi(async()=>{throw denied},user)
  await assert.rejects(()=>api.changePassword(passwords),e=>e===denied)
})