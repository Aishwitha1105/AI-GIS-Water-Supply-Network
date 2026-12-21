import { ApiError } from '../utils/apiError.js'

export const MAX_PHOTO_BYTES = 2 * 1024 * 1024
export const MAX_PHOTOS = 3
const MAX_BASE64 = 4 * Math.ceil(MAX_PHOTO_BYTES/3)
const exact = (v,keys) => v !== null && typeof v === 'object' && !Array.isArray(v) &&
  Object.keys(v).length===keys.length && keys.every(k=>Object.hasOwn(v,k))
const id = v => typeof v==='string' && /^[1-9]\d{0,18}$/.test(v) && BigInt(v)<=9223372036854775807n
const district = v => typeof v==='string' && v===v.trim() && v.length>0 && v.length<=120 &&
  !Array.from(v).some(c=>c.charCodeAt(0)<32 || c.charCodeAt(0)===127)
const nullableText = v => v===null || typeof v==='string'
const timestamp = v => typeof v==='string' && /^\d{4}-\d{2}-\d{2}T/.test(v) && Number.isFinite(Date.parse(v))
function ensure(ok) {
  if (!ok) throw new ApiError('Unexpected complaint evidence response.',{code:'INVALID_API_RESPONSE'})
}
function input(ok) {
  if (!ok) throw new ApiError('Invalid complaint evidence request.',{code:'INVALID_EVIDENCE_REQUEST'})
}
function base64Size(v) {
  if(typeof v!=='string'||!v.length||v.length>MAX_BASE64||v.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(v))return 0
  const n=v.length/4*3-(v.endsWith('==')?2:v.endsWith('=')?1:0)
  return n>0&&n<=MAX_PHOTO_BYTES?n:0
}
function photo(v,complaintId,attachmentId) {
  ensure(exact(v,['attachment_id','complaint_id','mime_type','size_bytes','uploaded_at']) &&
    id(v.attachment_id)&&v.complaint_id===complaintId&&(!attachmentId||v.attachment_id===attachmentId)&&
    v.mime_type==='image/jpeg'&&Number.isInteger(v.size_bytes)&&v.size_bytes>=1&&v.size_bytes<=MAX_PHOTO_BYTES&&timestamp(v.uploaded_at))
  return v
}
function geometry(g) {
  if(!exact(g,['type','coordinates'])||!['Polygon','MultiPolygon'].includes(g.type))return false
  const polys=g.type==='Polygon'?[g.coordinates]:g.coordinates
  if(!Array.isArray(polys)||!polys.length||polys.length>10000)return false
  let total=0
  for(const poly of polys){
    if(!Array.isArray(poly)||!poly.length)return false
    for(const ring of poly){
      if(!Array.isArray(ring)||ring.length<4)return false
      total+=ring.length
      if(total>150000)return false
      if(!ring.every(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&Math.abs(p[0])<=180&&Math.abs(p[1])<=90))return false
      if(ring[0][0]!==ring.at(-1)[0]||ring[0][1]!==ring.at(-1)[1])return false
    }
  }
  return true
}
export function createComplaintEvidenceApi(request) {
  if(typeof request!=='function')throw new Error('Authenticated request function required.')
  async function call(path,options,status=200){
    const res=await request('/complaint-evidence'+path,options)
    if(options.signal?.aborted)throw new ApiError('Evidence request cancelled.',{code:'REQUEST_CANCELLED'})
    ensure(res?.status===status)
    return res.data
  }
  return Object.freeze({
    async boundary(name,{signal}={}){
      input(district(name))
      const data=await call('/boundary',{method:'GET',query:{district_name:name},signal})
      ensure(exact(data,['district_name','available','geometry','source','boundary_license'])&&data.district_name===name&&
        typeof data.available==='boolean'&&nullableText(data.source)&&nullableText(data.boundary_license)&&
        (data.available?geometry(data.geometry):data.geometry===null&&data.source===null&&data.boundary_license===null))
      return data
    },
    async list(complaintId,{signal}={}){
      input(id(complaintId))
      const data=await call('/complaints/'+complaintId,{method:'GET',signal})
      ensure(exact(data,['complaint_id','attachments'])&&data.complaint_id===complaintId&&
        Array.isArray(data.attachments)&&data.attachments.length<=MAX_PHOTOS)
      data.attachments.forEach(item=>photo(item,complaintId))
      ensure(new Set(data.attachments.map(item=>item.attachment_id)).size===data.attachments.length)
      return data.attachments
    },
    async get(complaintId,attachmentId,{signal}={}){
      input(id(complaintId)&&id(attachmentId))
      const data=await call('/complaints/'+complaintId+'/'+attachmentId,{method:'GET',signal})
      ensure(exact(data,['attachment','image_base64']))
      const item=photo(data.attachment,complaintId,attachmentId)
      ensure(base64Size(data.image_base64)===item.size_bytes&&data.image_base64.startsWith('/9j/'))
      return data
    },
    async upload(complaintId,imageBase64,{signal}={}){
      input(id(complaintId)&&base64Size(imageBase64)>0)
      const data=await call('/complaints/'+complaintId,{method:'POST',body:{image_base64:imageBase64},signal},201)
      ensure(exact(data,['attachment']))
      return photo(data.attachment,complaintId)
    },
  })
}