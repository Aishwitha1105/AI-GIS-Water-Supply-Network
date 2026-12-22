import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MODEL_LAYERS, MODEL_SOURCE, modelLayerId, projectRegionalModel, displayAnchor,
  addModelLayers, removeModelLayers, pickModelAsset,
} from '../src/features/regional/regionalModelOverlay.js'

const polygon={type:'Polygon',coordinates:[
  [[78,17],[79,17],[79,18],[78,18],[78,17]],
  [[78.4,17.4],[78.6,17.4],[78.6,17.6],[78.4,17.6],[78.4,17.4]],
]}
const layers=()=>Object.fromEntries(MODEL_LAYERS.map(l=>[l.id,{records:[
  {[l.key]:l.id+'-1',geometry:l.type==='line'
    ?{type:'LineString',coordinates:[[0,0],[100,100]]}
    :{type:'Point',coordinates:[100,100]}}
]}]))
test('all six asset layers share a projection; local geometry is not mutated',()=>{
  const data=layers(),original=JSON.stringify(data)
  const {collection,bounds}=projectRegionalModel(data,polygon)
  assert.equal(collection.features.length,6)
  const f=id=>collection.features.find(x=>x.properties.layer===id)
  assert.deepEqual(f('pipes').geometry.coordinates[1],f('nodes').geometry.coordinates)
  assert.deepEqual(f('pumps').geometry.coordinates,f('pipes').geometry.coordinates)
  assert.ok(bounds[0][0]>=78&&bounds[1][0]<=79&&bounds[0][1]>=17&&bounds[1][1]<=18)
  for(const feature of collection.features){
    const ps=feature.geometry.type==='Point'?[feature.geometry.coordinates]:feature.geometry.coordinates
    for(const [x,y] of ps) assert.ok(!(x>78.4&&x<78.6&&y>17.4&&y<17.6))
  }
  assert.equal(JSON.stringify(data),original)
})
test('anchor selects polygon interior not a hole and supports multipolygons',()=>{
  const a=displayAnchor(polygon)
  assert.ok(a.radius>0)
  assert.ok(!(a.center[0]>78.4&&a.center[0]<78.6&&a.center[1]>17.4&&a.center[1]<17.6))
  assert.deepEqual(displayAnchor({type:'MultiPolygon',coordinates:[polygon.coordinates]}),a)
})
test('stored assessment colours are only applied to matching pipe identifiers',()=>{
  const styles=new Map([['pipes-1',{color:'#d13d47',width:5,order:4,label:'Service-critical'}]])
  const {collection}=projectRegionalModel(layers(),polygon,styles)
  const pipes=collection.features.find(f=>f.properties.layer==='pipes')
  assert.equal(pipes.properties.color,'#d13d47')
  assert.equal(pipes.properties.priority,'Service-critical')
  assert.ok(collection.features.filter(f=>f.properties.layer!=='pipes').every(f=>f.properties.priority===''))
})
test('invalid boundaries, duplicate identifiers and missing geometry fail instead of fabricating assets',()=>{
  assert.throws(()=>projectRegionalModel(layers(),null))
  const a=layers();a.pipes.records.push(a.pipes.records[0])
  assert.throws(()=>projectRegionalModel(a,polygon))
  const b=layers();b.nodes.records[0].geometry.coordinates=[NaN,0]
  assert.throws(()=>projectRegionalModel(b,polygon))
})
test('layer controls add and remove only the model source and layers; hidden assets cannot be picked',()=>{
  const mapLayers=new Map([['existing-district',{layout:{visibility:'visible'}}]])
  const sources=new Map([['districts',{}]])
  const map={
    addSource:(id,v)=>sources.set(id,v),getSource:id=>sources.get(id),removeSource:id=>sources.delete(id),
    addLayer:v=>mapLayers.set(v.id,v),getLayer:id=>mapLayers.get(id),removeLayer:id=>mapLayers.delete(id),
    getLayoutProperty:(id,k)=>mapLayers.get(id).layout[k],
    queryRenderedFeatures:(_box,{layers:ids})=>{
      assert.ok(!ids.includes(modelLayerId('nodes')))
      return [{properties:{assetKey:'pipes:pipes-1'}}]
    },
  }
  const {collection}=projectRegionalModel(layers(),polygon)
  const visible=Object.fromEntries(MODEL_LAYERS.map(l=>[l.id,l.id!=='nodes']))
  addModelLayers(map,collection,visible)
  assert.equal(pickModelAsset(map,{x:50,y:50}),'pipes:pipes-1')
  assert.ok(sources.has(MODEL_SOURCE))
  removeModelLayers(map)
  assert.deepEqual([...mapLayers.keys()],['existing-district'])
  assert.deepEqual([...sources.keys()],['districts'])
  assert.equal(pickModelAsset(map,{x:50,y:50}),null)
})
