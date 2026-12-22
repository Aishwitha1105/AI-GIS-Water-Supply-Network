export const DISTRICT_MAP_WIDTH = 760
export const DISTRICT_MAP_HEIGHT = 520

// The district API supplies validated GeoJSON (longitude, latitude).
// Use a local equirectangular projection with a shared, aspect-preserving scale.
export function buildDistrictPaths(features) {
  if (!Array.isArray(features) || !features.length) return []
  const shapes = features.map(feature => {
    const geometry = feature.geometry
    const polygons = geometry.type === 'Polygon'
      ? [geometry.coordinates]
      : geometry.type === 'MultiPolygon' ? geometry.coordinates : []
    return { properties: feature.properties, polygons }
  })
  let west=Infinity, east=-Infinity, south=Infinity, north=-Infinity
  for (const { polygons } of shapes) {
    for (const polygon of polygons) {
      for (const ring of polygon) {
        for (const [lon, lat] of ring) {
          if (!Number.isFinite(lon) || !Number.isFinite(lat)) return []
          west=Math.min(west,lon); east=Math.max(east,lon)
          south=Math.min(south,lat); north=Math.max(north,lat)
        }
      }
    }
  }
  const longitudeScale=Math.cos((south+north)*Math.PI/360)
  const spanX=(east-west)*longitudeScale, spanY=north-south
  if (!(spanX>0 && spanY>0 && Number.isFinite(spanX) && Number.isFinite(spanY))) return []
  const padding=22
  const scale=Math.min(
    (DISTRICT_MAP_WIDTH-2*padding)/spanX,
    (DISTRICT_MAP_HEIGHT-2*padding)/spanY,
  )
  const left=(DISTRICT_MAP_WIDTH-spanX*scale)/2
  const top=(DISTRICT_MAP_HEIGHT-spanY*scale)/2
  const project=([lon,lat])=>[
    (left+(lon-west)*longitudeScale*scale).toFixed(2),
    (top+(north-lat)*scale).toFixed(2),
  ].join(',')
  return shapes.map(({properties,polygons})=>({
    properties,
    path: polygons.flatMap(polygon=>polygon.map(ring=>
      ring.map((point,index)=>(index===0?'M':'L')+project(point)).join(' ')+' Z',
    )).join(' '),
  })).filter(shape=>shape.path.length>0)
}
