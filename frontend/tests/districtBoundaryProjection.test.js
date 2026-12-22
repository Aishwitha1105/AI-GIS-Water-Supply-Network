import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildDistrictPaths, DISTRICT_MAP_WIDTH, DISTRICT_MAP_HEIGHT,
} from '../src/features/dashboard/districtBoundaryProjection.js'

const ring=(x,y,w,h)=>[[x,y],[x+w,y],[x+w,y+h],[x,y+h],[x,y]]
const feature=(name,type,coordinates)=>({
  type:'Feature',
  properties:{district_name:name,category:'higher_stress'},
  geometry:{type,coordinates},
})
const vertices=path=>[...path.matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g)]
  .map(match=>[Number(match[1]),Number(match[2])])

test('uses shared geometry projection, north-up and inside the view box',()=>{
  const paths=buildDistrictPaths([
    feature('A','Polygon',[ring(77,17,1,1)]),
    feature('B','Polygon',[ring(78,17,1,1)]),
  ])
  assert.equal(paths.length,2)
  const [a,b]=paths.map(shape=>vertices(shape.path))
  assert.deepEqual(a[1],b[0])
  assert.deepEqual(a[2],b[3])
  assert.ok(a[2][1]<a[1][1])
  assert.ok(a[1][0]>a[0][0])
  for(const [x,y] of [...a,...b]){
    assert.ok(x>=0 && x<=DISTRICT_MAP_WIDTH)
    assert.ok(y>=0 && y<=DISTRICT_MAP_HEIGHT)
  }
  assert.equal(paths[0].properties.district_name,'A')
  assert.equal(paths[0].properties.category,'higher_stress')
})

test('keeps holes and disconnected polygon parts as closed subpaths',()=>{
  const paths=buildDistrictPaths([
    feature('C','MultiPolygon',[
      [ring(77,17,1,1),ring(77.2,17.2,.2,.2)],
      [ring(78.2,18.2,.5,.5)],
    ]),
  ])
  assert.equal(paths.length,1)
  assert.equal(paths[0].path.match(/M/g).length,3)
  assert.equal(paths[0].path.match(/Z/g).length,3)
  assert.ok(!/NaN|Infinity/.test(paths[0].path))
})

test('empty or degenerate coverage does not produce artificial boundaries',()=>{
  assert.deepEqual(buildDistrictPaths([]),[])
  assert.deepEqual(buildDistrictPaths([feature('D','Polygon',[ring(77,17,0,1)])]),[])
})
