import { useCallback,useEffect,useMemo,useRef,useState } from 'react'
import { Camera, MapPin, RefreshCw } from 'lucide-react'
import { createComplaintEvidenceApi, MAX_PHOTO_BYTES, MAX_PHOTOS } from '../../api/complaintEvidenceApi.js'
import './ComplaintEvidenceWorkspace.css'

function errorMessage(error){
  if(error?.status===401||error?.code==='TOKEN_REVOKED')return 'Your session has changed. Sign in again.'
  if(error?.status===403||error?.status===404)return 'This record is not accessible.'
  if(error?.code==='PHOTO_LIMIT')return 'This complaint already has three photos.'
  if(error?.code==='DUPLICATE_PHOTO')return 'This photo is already attached.'
  if(error?.code==='COMPLAINT_CLOSED')return 'This complaint is closed.'
  if(error?.code==='INVALID_PHOTO'||error?.code==='INVALID_EVIDENCE_REQUEST'||error?.status===413)return 'Choose a valid JPEG, PNG or WebP photograph of up to 2 MiB (16 megapixels).'
  if(error?.status===429||error?.status===503)return 'Please wait and try again.'
  return 'Could not confirm the request. Refresh before retrying.'
}
function useEvidenceQuery(request,method,argument,revision=0,enabled=true){
  const key=useMemo(()=>({request,method,argument,revision,enabled}),[request,method,argument,revision,enabled])
  const [result,setResult]=useState(null)
  useEffect(()=>{
    if(!key.enabled)return
    const ctrl=new AbortController()
    async function load(){
      try{
        const data=await createComplaintEvidenceApi(key.request)[key.method](key.argument,{signal:ctrl.signal})
        if(!ctrl.signal.aborted)setResult({key,data,status:'success'})
      }catch(error){if(!ctrl.signal.aborted)setResult({key,status:'error',error:errorMessage(error)})}
    }
    void load()
    return ()=>ctrl.abort()
  },[key])
  return !enabled?{status:'idle'}:result?.key===key?result:{status:'loading'}
}
const validCoord=(value,min,max)=>value!==''&&Number.isFinite(Number(value))&&Number(value)>=min&&Number(value)<=max
function polygons(geometry){
  return geometry.type==='Polygon'?[geometry.coordinates]:geometry.coordinates
}
function boundaryBounds(geometry){
  let west=180,east=-180,south=90,north=-90
  for(const polygon of polygons(geometry))for(const ring of polygon)for(const [lon,lat] of ring){
    west=Math.min(west,lon);east=Math.max(east,lon);south=Math.min(south,lat);north=Math.max(north,lat)
  }
  return {west,east,south,north}
}
// Locally render the stored geographic polygon without sending the reported
// coordinates to a third-party map provider. Latitude-adjusted local projection.
function DistrictMap({boundary,point,onSelect,readOnly}){
  const canvasRef=useRef(null),projectionRef=useRef(null)
  const [zoom,setZoom]=useState(1)
  const bounds=useMemo(()=>boundaryBounds(boundary.geometry),[boundary.geometry])
  useEffect(()=>{
    const canvas=canvasRef.current
    if(!canvas)return
    function draw(){
      const ctx=canvas.getContext('2d')
      if(!ctx)return
      const rect=canvas.getBoundingClientRect()
      const w=rect.width,h=rect.height
      if(w<1||h<1)return
      const dpr=Math.min(window.devicePixelRatio||1,2)
      canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr)
      ctx.setTransform(dpr,0,0,dpr,0,0)
      const centerLat=(bounds.south+bounds.north)/2,centerLon=(bounds.west+bounds.east)/2
      const correction=Math.cos(centerLat*Math.PI/180)
      const scale=Math.min(Math.max(w-36,1)/Math.max((bounds.east-bounds.west)*correction,0.000001),
        Math.max(h-36,1)/Math.max(bounds.north-bounds.south,0.000001))*zoom
      const lat=zoom>1&&point?point.latitude:centerLat
      const lon=zoom>1&&point?point.longitude:centerLon
      const project=([x,y])=>[w/2+(x-lon)*correction*scale,h/2-(y-lat)*scale]
      projectionRef.current={unproject:(x,y)=>({longitude:lon+(x-w/2)/(correction*scale),latitude:lat-(y-h/2)/scale})}
      ctx.fillStyle='#eaf3f3';ctx.fillRect(0,0,w,h)
      ctx.strokeStyle='#d6e8e8';ctx.lineWidth=1
      for(let x=0;x<w;x+=40){ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,h);ctx.stroke()}
      for(let y=0;y<h;y+=40){ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(w,y);ctx.stroke()}
      for(const polygon of polygons(boundary.geometry)){
        ctx.beginPath()
        for(const ring of polygon){
          ring.forEach((coord,index)=>{const [x,y]=project(coord);if(index===0)ctx.moveTo(x,y);else ctx.lineTo(x,y)})
          ctx.closePath()
        }
        ctx.fillStyle='#add8d3';ctx.fill('evenodd');ctx.strokeStyle='#147b83';ctx.lineWidth=2;ctx.stroke()
      }
      if(point){
        const [x,y]=project([point.longitude,point.latitude])
        ctx.beginPath();ctx.arc(x,y,7,0,Math.PI*2);ctx.fillStyle='#bc3d43';ctx.fill()
        ctx.strokeStyle='#fff';ctx.lineWidth=2;ctx.stroke()
      }
      ctx.fillStyle='#24535c';ctx.font='bold 12px sans-serif';ctx.fillText('N ↑',12,20)
    }
    draw()
    const observer=typeof ResizeObserver==='function'?new ResizeObserver(draw):null
    observer?.observe(canvas)
    window.addEventListener('resize',draw)
    return()=>{observer?.disconnect();window.removeEventListener('resize',draw);projectionRef.current=null}
  },[bounds,boundary.geometry,point,zoom])
  function select(event){
    if(readOnly||!projectionRef.current)return
    const rect=event.currentTarget.getBoundingClientRect()
    const location=projectionRef.current.unproject(event.clientX-rect.left,event.clientY-rect.top)
    if(Math.abs(location.latitude)<=90&&Math.abs(location.longitude)<=180)onSelect(location)
  }
  return <>
    <div className="ce-map-wrap">
      <canvas ref={canvasRef} className={'ce-map'+(readOnly?'':' ce-selectable-map')} aria-label={readOnly?'Reported location on district outline':'District outline. Click to select coordinates; alternatively use the coordinate fields.'} onClick={select}/>
      <div className="ce-actions">
        <button type="button" className="op-button" disabled={zoom===1} onClick={()=>setZoom(v=>Math.max(1,v/2))}>Zoom out</button>
        <button type="button" className="op-button" disabled={zoom===8} onClick={()=>setZoom(v=>Math.min(8,v*2))}>Zoom in</button>
        <button type="button" className="op-button" disabled={zoom===1} onClick={()=>setZoom(1)}>Fit district</button>
      </div>
    </div>
    <p className="ce-small">District outline only · {boundary.source??'Stored boundary'}{boundary.boundary_license?' · '+boundary.boundary_license:''}. No street basemap; boundaries are simplified for display.</p>
  </>
}
export function ComplaintLocationPicker({request,district,readOnly=false,latitude=null,longitude=null}){
  const state=useEvidenceQuery(request,'boundary',district,0,Boolean(district))
  const [lat,setLat]=useState(latitude===null?'':String(latitude))
  const [lon,setLon]=useState(longitude===null?'':String(longitude))
  const [gpsMessage,setGpsMessage]=useState('')
  const alive=useRef(true)
  useEffect(()=>{alive.current=true;return()=>{alive.current=false}},[])
  const choose=useCallback(point=>{
    setLat(point.latitude.toFixed(6));setLon(point.longitude.toFixed(6));setGpsMessage('')
  },[])
  const point=useMemo(()=>validCoord(lat,-90,90)&&validCoord(lon,-180,180)?{latitude:Number(lat),longitude:Number(lon)}:null,[lat,lon])
  function useLocation(){
    if(!navigator.geolocation){setGpsMessage('Device location is unavailable. Select a point or enter coordinates.');return}
    setGpsMessage('Requesting device location…')
    navigator.geolocation.getCurrentPosition(position=>{
      if(alive.current){
        choose({latitude:position.coords.latitude,longitude:position.coords.longitude})
        setGpsMessage('Device coordinates selected. Make sure the reported issue is in this district.')
      }
    },()=>{if(alive.current)setGpsMessage('Location unavailable or denied. Select a map point or enter coordinates instead.')},
    {enableHighAccuracy:false,timeout:10000,maximumAge:0})
  }
  if(!district)return readOnly?null:<div className="ce-section op-wide"><p>Choose a service district to display its map.</p></div>
  return <section className="ce-section op-wide">
    <h4><MapPin size={17} aria-hidden="true"/> {readOnly?'Reported location':'Issue location (optional)'}</h4>
    {!readOnly&&<p>Choose a point inside the service district, or leave coordinates blank. Do not report a private home address.</p>}
    {state.status==='loading'&&<p role="status">Loading district boundary…</p>}
    {state.status==='error'&&<p role="alert">{state.error} You can submit without coordinates.</p>}
    {state.status==='success'&&!state.data.available&&<p>No stored boundary is available for this district. Submit without a map point.</p>}
    {state.status==='success'&&state.data.available&&<DistrictMap boundary={state.data} point={point} onSelect={choose} readOnly={readOnly}/>}
    {readOnly?<p>{point?point.latitude.toFixed(6)+', '+point.longitude.toFixed(6):'No coordinates recorded.'}</p>:
      <>
        <div className="ce-grid">
          <label>Latitude<input name="latitude" type="number" min="-90" max="90" step="any" value={lat}
            onChange={e=>setLat(e.target.value)} required={lon!==''} disabled={state.status!=='success'||!state.data.available}/></label>
          <label>Longitude<input name="longitude" type="number" min="-180" max="180" step="any" value={lon}
            onChange={e=>setLon(e.target.value)} required={lat!==''} disabled={state.status!=='success'||!state.data.available}/></label>
        </div>
        <div className="ce-actions">
          <button type="button" className="op-button" onClick={useLocation} disabled={state.status!=='success'||!state.data.available}>Use device location</button>
          <button type="button" className="op-button" onClick={()=>{setLat('');setLon('');setGpsMessage('')}}>Clear point</button>
        </div>
        {gpsMessage&&<p role="status">{gpsMessage}</p>}
      </>}
  </section>
}
function readFile(file,signal){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader()
    const abort=()=>reader.abort()
    const cleanup=()=>signal.removeEventListener('abort',abort)
    reader.onload=()=>{cleanup();resolve(String(reader.result).split(',')[1]??'')}
    reader.onerror=()=>{cleanup();reject(new Error('Could not read image'))}
    reader.onabort=()=>{cleanup();reject(new Error('Image read cancelled'))}
    if(signal.aborted){reject(new Error('Cancelled'));return}
    signal.addEventListener('abort',abort,{once:true})
    reader.readAsDataURL(file)
  })
}
function PhotoCard({photo,request,index}){
  const [state,setState]=useState(null)
  const pending=useRef(null)
  useEffect(()=>()=>pending.current?.abort(),[])
  async function show(){
    if(pending.current)return
    if(state?.image){setState(null);return}
    const ctrl=new AbortController();pending.current=ctrl
    setState({loading:true})
    try{
      const data=await createComplaintEvidenceApi(request).get(photo.complaint_id,photo.attachment_id,{signal:ctrl.signal})
      if(!ctrl.signal.aborted)setState({image:'data:image/jpeg;base64,'+data.image_base64})
    }catch(error){if(!ctrl.signal.aborted)setState({error:errorMessage(error)})}
    finally{if(pending.current===ctrl)pending.current=null}
  }
  return <article className="ce-photo">
    <div className="ce-photo-head"><strong>Photo {index+1}</strong><span>{Math.ceil(photo.size_bytes/1024)} KiB</span></div>
    <p className="ce-small">{new Date(photo.uploaded_at).toLocaleString()}</p>
    {state?.image&&<img src={state.image} alt={'Complaint evidence photo '+(index+1)} loading="lazy"/>}
    {state?.error&&<p role="alert">{state.error}</p>}
    <button type="button" className="op-button" onClick={show} disabled={state?.loading}>{state?.loading?'Loading photo…':state?.image?'Hide photo':'View photo'}</button>
  </article>
}
export function ComplaintPhotos({request,complaint,role}){
  const [revision,setRevision]=useState(0)
  const [feedback,setFeedback]=useState(null)
  const [busy,setBusy]=useState(false)
  const pending=useRef(null)
  const inputRef=useRef(null)
  const state=useEvidenceQuery(request,'list',complaint.complaint_id,revision)
  useEffect(()=>()=>pending.current?.abort(),[])
  const refresh=()=>setRevision(v=>v+1)
  async function upload(event){
    event.preventDefault()
    if(pending.current)return
    const file=inputRef.current?.files?.[0]
    if(!file||!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size<1||file.size>MAX_PHOTO_BYTES){
      setFeedback({error:true,text:'Select a JPEG, PNG or WebP photo of up to 2 MiB.'});return
    }
    const ctrl=new AbortController();pending.current=ctrl;setBusy(true);setFeedback(null)
    try{
      const image=await readFile(file,ctrl.signal)
      if(ctrl.signal.aborted)return
      await createComplaintEvidenceApi(request).upload(complaint.complaint_id,image,{signal:ctrl.signal})
      if(!ctrl.signal.aborted){
        if(inputRef.current)inputRef.current.value=''
        setFeedback({error:false,text:'Photo attached successfully.'});refresh()
      }
    }catch(error){if(!ctrl.signal.aborted)setFeedback({error:true,text:errorMessage(error)})}
    finally{if(pending.current===ctrl){pending.current=null;if(!ctrl.signal.aborted)setBusy(false)}}
  }
  const photos=state.status==='success'?state.data:[]
  return <section className="ce-section">
    <div className="ce-heading"><h4><Camera size={17} aria-hidden="true"/> Complaint photos</h4>
      <button type="button" className="op-button" disabled={busy} onClick={refresh}><RefreshCw size={14} aria-hidden="true"/> Refresh</button></div>
    {feedback&&<div className={feedback.error?'op-error':'op-success'} role={feedback.error?'alert':'status'}>{feedback.text}</div>}
    {state.status==='loading'&&<p role="status">Loading photo records…</p>}
    {state.status==='error'&&<p role="alert">{state.error}</p>}
    {state.status==='success'&&<>
      {photos.length===0?<p>No photos attached.</p>:<div className="ce-photo-grid">{photos.map((photo,index)=><PhotoCard key={photo.attachment_id} photo={photo} request={request} index={index}/>)}</div>}
      {role==='citizen'&&complaint.status!=='closed'&&photos.length<MAX_PHOTOS&&
        <form className="ce-upload" onSubmit={upload}>
          <p>Attach up to three photos of the reported issue. Avoid faces, identifying details and documents.</p>
          <label>Choose photograph<input type="file" ref={inputRef} accept="image/jpeg,image/png,image/webp" required disabled={busy}/></label>
          <p className="ce-small">JPEG, PNG or WebP · Maximum 2 MiB and 16 megapixels per photo</p>
          <button className="op-button op-primary" type="submit" disabled={busy}>{busy?'Uploading…':'Attach photo'}</button>
        </form>}
    </>}
  </section>
}