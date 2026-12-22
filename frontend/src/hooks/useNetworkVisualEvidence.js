import { useEffect, useMemo, useState } from 'react'
import { createPipelineAnalyticsApi } from '../api/pipelineAnalyticsApi.js'
import { createPlanningApi } from '../api/planningApi.js'
import { readRiskSnapshot } from '../features/network/networkVisualEvidence.js'

export function useNetworkVisualEvidence(request,networkId,mode,date,revision){
  const key=useMemo(()=>({request,networkId,mode,date,revision}),[request,networkId,mode,date,revision])
  const [result,setResult]=useState(null)
  useEffect(()=>{
    if(!key.networkId||typeof key.request!=='function'||key.mode==='assets')return undefined
    const controller=new AbortController()
    const signal=controller.signal
    async function load(){
      try{
        const data=key.mode==='risk'?
          await readRiskSnapshot(createPipelineAnalyticsApi(key.request),key.networkId,key.date,signal):
          await createPlanningApi(key.request).getHydraulic(key.networkId,{signal})
        if(!signal.aborted)setResult({key,status:'success',data})
      }catch(error){
        if(!signal.aborted)setResult({key,status:'error',error:error?.status===403?
          'Your role does not have access to this evidence.':
          'Unable to load this evidence. Refresh or switch to infrastructure view.'})
      }
    }
    void load()
    return()=>controller.abort()
  },[key])
  if(mode==='assets')return {status:'idle'}
  return result?.key===key?result:{status:'loading'}
}
