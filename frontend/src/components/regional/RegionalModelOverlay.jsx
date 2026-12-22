import { useEffect, useMemo, useState } from 'react'
import { useAuth } from '../../hooks/useAuth.js'
import { useNetworkMap } from '../../hooks/useNetworkMap.js'
import { useNetworkVisualEvidence } from '../../hooks/useNetworkVisualEvidence.js'
import { buildRiskOverlay, PRIORITY_STYLES } from '../../features/network/networkVisualEvidence.js'
import {
  MODEL_NETWORK_ID, MODEL_LAYERS, projectRegionalModel, addModelLayers,
  removeModelLayers, pickModelAsset,
} from '../../features/regional/regionalModelOverlay.js'
import './RegionalModelOverlay.css'

const INITIAL = Object.fromEntries(MODEL_LAYERS.map(layer=>[layer.id,true]))

export default function RegionalModelOverlay({ mapRef, districtFeature, districtName }) {
  const { request,user }=useAuth()
  const canRisk=user?.role_code==='admin'
  const [visible,setVisible]=useState(INITIAL)
  const [showRisk,setShowRisk]=useState(canRisk)
  const [revision,setRevision]=useState(0)
  const [selected,setSelected]=useState('')
  const [drawError,setDrawError]=useState(null)
  const mapState=useNetworkMap(MODEL_NETWORK_ID)
  const evidence=useNetworkVisualEvidence(request,MODEL_NETWORK_ID,
    canRisk&&showRisk?'risk':'assets','',revision)
  const layers=mapState.status==='success'?mapState.map.layers:null
  const snapshot=canRisk&&showRisk&&evidence.status==='success'?evidence.data:null
  const prepared=useMemo(()=>{
    if(!layers||!districtFeature)return null
    try {
      const risk=snapshot?.date?buildRiskOverlay(layers.pipes.records,snapshot.rows):null
      const result=projectRegionalModel(layers,districtFeature.geometry,risk?.styles??null)
      return {...result,risk}
    } catch {return {error:true}}
  },[layers,districtFeature,snapshot])
  // Recreate our own layers only; leave district and water-station layers intact.
  useEffect(()=>{
    const map=mapRef.current
    if(!map||!prepared?.collection)return undefined
    let active=true
    function handleClick(event){
      const key=pickModelAsset(map,event.point)
      if(key)setSelected(key)
    }
    try {
      addModelLayers(map,prepared.collection,visible)
      map.on('click',handleClick)
    } catch {
      try { removeModelLayers(map) } catch { /* map may have been disposed */ }
      // Report outside synchronous effect execution.
      queueMicrotask(()=>{if(active)setDrawError(prepared)})
    }
    return ()=>{
      active=false
      try {
        map.off('click',handleClick)
        removeModelLayers(map)
      } catch { /* the parent may already have disposed its map */ }
    }
  },[mapRef,prepared,visible])
  const features=prepared?.collection?.features??[]
  const activeAsset=features.find(f=>f.properties.assetKey===selected&&visible[f.properties.layer])
  const priority=activeAsset?.properties.layer==='pipes'?
    prepared?.risk?.byId.get(activeAsset.properties.assetId):null
  function zoom(){
    if(!prepared?.bounds)return
    const map=mapRef.current
    map?.fitBounds(prepared.bounds,{padding:48,maxZoom:16,duration:500})
  }
  return <div className="rg-model-controls">
    <div className="rg-model-title">
      <div><strong>Illustrative water network</strong>
        <p>{districtName} · scaled model placement, not surveyed asset locations</p></div>
      <button type="button" className="rg-button" disabled={!prepared?.bounds} onClick={zoom}>Zoom to model</button>
    </div>
    {mapState.status==='error'?<div role="alert">Network geometry unavailable. <button type="button" className="rg-button" onClick={mapState.retry}>Retry</button></div>:
      !layers?<p role="status">Loading modeled infrastructure…</p>:prepared?.error?
      <p role="alert">Unable to place the model within this district boundary.</p>:drawError===prepared?
      <p role="alert">The map could not draw this overlay. Turn the layer off and on to retry.</p>:null}
    {prepared?.collection&&<>
      <fieldset className="rg-model-layers">
        <legend>Infrastructure layers</legend>
        {MODEL_LAYERS.map(layer=><label key={layer.id}>
          <input type="checkbox" checked={visible[layer.id]} onChange={event=>setVisible(x=>({...x,[layer.id]:event.target.checked}))}/>
          <i style={{background:layer.color}} aria-hidden="true"/>{layer.label}
        </label>)}
      </fieldset>
      <div className="rg-model-title">
        <small>{features.filter(f=>visible[f.properties.layer]).length} / {features.length} modeled assets and links visible</small>
        {canRisk&&<label><input type="checkbox" checked={showRisk} onChange={event=>setShowRisk(event.target.checked)}/> Pipeline assessment colours</label>}
      </div>
      {canRisk&&showRisk&&<>
        {prepared.risk?<><div className="rg-model-legend">{Object.entries(PRIORITY_STYLES).map(([key,style])=>
          <span key={key}><i style={{background:style.color}} aria-hidden="true"/>{style.label}: {prepared.risk.counts[key]}</span>)}</div>
          <small>Assessment: {snapshot.date}</small></>:
          <div role="status">{evidence.status==='loading'?'Loading pipeline assessments…':'Pipeline assessment unavailable; base infrastructure colours shown.'}
            {evidence.status==='error'&&<button type="button" className="rg-button" onClick={()=>setRevision(v=>v+1)}>Retry assessment</button>}</div>}
      </>}
      <label className="rg-model-select">Inspect asset
        <select value={activeAsset?.properties.assetKey??''} onChange={event=>setSelected(event.target.value)}>
          <option value="">Select on map or choose an asset</option>
          {features.filter(f=>visible[f.properties.layer]).map(f=><option key={f.properties.assetKey} value={f.properties.assetKey}>{f.properties.assetId} — {MODEL_LAYERS.find(l=>l.id===f.properties.layer).label}</option>)}
        </select>
      </label>
      {activeAsset&&<div className="rg-model-detail">
        <strong>{activeAsset.properties.assetId}</strong>
        <span>{MODEL_LAYERS.find(l=>l.id===activeAsset.properties.layer).label}{activeAsset.properties.area?' · Area '+activeAsset.properties.area:''}</span>
        {activeAsset.properties.priority&&<span><i style={{background:activeAsset.properties.color}} aria-hidden="true"/>{activeAsset.properties.priority}</span>}
        {priority?.recommended_action&&<p>{priority.recommended_action}</p>}
      </div>}
    </>}
  </div>
}
