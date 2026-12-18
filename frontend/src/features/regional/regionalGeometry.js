
import {
  isValidPosition,
} from './regionalValidation.js'

function extendBounds(bounds, position) {
  if (!isValidPosition(position)) {
    throw new Error('Invalid geographical position.')
  }

  const [longitude, latitude] = position

  bounds.west = Math.min(bounds.west, longitude)
  bounds.south = Math.min(bounds.south, latitude)
  bounds.east = Math.max(bounds.east, longitude)
  bounds.north = Math.max(bounds.north, latitude)
}

function visitGeometry(geometry, visit) {
  if (!geometry) {
    return
  }

  if (geometry.type === 'Polygon') {
    for (const ring of geometry.coordinates) {
      for (const position of ring) {
        visit(position)
      }
    }

    return
  }

  if (geometry.type === 'MultiPolygon') {
    for (const polygon of geometry.coordinates) {
      for (const ring of polygon) {
        for (const position of ring) {
          visit(position)
        }
      }
    }

    return
  }

  if (geometry.type === 'Point') {
    visit(geometry.coordinates)
    return
  }

  throw new Error('Unsupported geographical geometry.')
}

export function getGeographicalBounds(features) {
  if (!Array.isArray(features)) {
    throw new Error('Invalid geographical features.')
  }

  const bounds = {
    west: Infinity,
    south: Infinity,
    east: -Infinity,
    north: -Infinity,
  }

  let positionCount = 0

  for (const feature of features) {
    visitGeometry(feature.geometry, position => {
      extendBounds(bounds, position)
      positionCount += 1
    })
  }

  if (positionCount === 0) {
    return null
  }

  return [
    [bounds.west, bounds.south],
    [bounds.east, bounds.north],
  ]
}

export function findDistrictFeature(
  collection,
  districtName,
) {
  if (
    !collection ||
    !Array.isArray(collection.features) ||
    typeof districtName !== 'string'
  ) {
    return null
  }

  return collection.features.find(
    feature =>
      feature.properties.district_name === districtName,
  ) || null
}

export function createStationFeatureCollection(stations) {
  if (!Array.isArray(stations)) {
    throw new Error('Invalid station collection.')
  }

  const features = stations
    .filter(station =>
      station.has_valid_coordinates === true &&
      station.geometry?.type === 'Point' &&
      isValidPosition(station.geometry.coordinates),
    )
    .map(station => ({
      type: 'Feature',
      id: station.station_code,
      geometry: {
        type: 'Point',
        coordinates: [...station.geometry.coordinates],
      },
      properties: {
        station_code: station.station_code,
        station_name: station.station_name,
        station_type: station.station_type,
        district: station.district,
        is_synthetic: station.is_synthetic,
      },
    }))

  return {
    type: 'FeatureCollection',
    features,
  }
}

export function groupStationsByLocation(stations) {
  if (!Array.isArray(stations)) {
    throw new Error('Invalid station collection.')
  }

  const groups = new Map()

  for (const station of stations) {
    if (
      station.has_valid_coordinates !== true ||
      station.geometry?.type !== 'Point' ||
      !isValidPosition(station.geometry.coordinates)
    ) {
      continue
    }

    const coordinates = station.geometry.coordinates
    const key = JSON.stringify(coordinates)

    if (!groups.has(key)) {
      groups.set(key, {
        coordinates: [...coordinates],
        stations: [],
      })
    }

    groups.get(key).stations.push(station)
  }

  return [...groups.values()]
}

export function createGroupedStationFeatures(stations) {
  const groups = groupStationsByLocation(stations)

  return {
    type: 'FeatureCollection',
    features: groups.map(group => ({
      type: 'Feature',
      id: group.stations[0].station_code,
      geometry: {
        type: 'Point',
        coordinates: [...group.coordinates],
      },
      properties: {
        station_count: group.stations.length,
        station_codes: JSON.stringify(
          group.stations.map(
            station => station.station_code,
          ),
        ),
        station_name:
          group.stations.length === 1
            ? group.stations[0].station_name
            : `${group.stations.length} water stations`,
      },
    })),
  }
}
