
import {
  createGroupedStationFeatures,
} from './regionalGeometry.js'

export const REGIONAL_SOURCE_IDS = Object.freeze({
  districts: 'water-regional-districts',
  stations: 'water-regional-stations',
})

export const REGIONAL_LAYER_IDS = Object.freeze({
  districtFill: 'water-regional-district-fill',
  districtOutline: 'water-regional-district-outline',
  selectedFill: 'water-regional-selected-fill',
  selectedOutline: 'water-regional-selected-outline',
  stations: 'water-regional-station-markers',
  stationCount: 'water-regional-station-count',
})

export function createSelectionFilter(districtName) {
  if (
    typeof districtName !== 'string' ||
    districtName.length === 0
  ) {
    return ['==', 1, 0]
  }

  return [
    '==',
    ['get', 'district_name'],
    districtName,
  ]
}

export function addRegionalLayers(
  map,
  boundaries,
  stations,
) {
  map.addSource(REGIONAL_SOURCE_IDS.districts, {
    type: 'geojson',
    data: boundaries,
  })

  map.addSource(REGIONAL_SOURCE_IDS.stations, {
    type: 'geojson',
    data: createGroupedStationFeatures(stations),
  })

  // Uniform district colour represents geography,
  // not a water scarcity or risk classification.

  map.addLayer({
    id: REGIONAL_LAYER_IDS.districtFill,
    type: 'fill',
    source: REGIONAL_SOURCE_IDS.districts,
    paint: {
      'fill-color': '#60b8b1',
      'fill-opacity': 0.23,
    },
  })

  map.addLayer({
    id: REGIONAL_LAYER_IDS.districtOutline,
    type: 'line',
    source: REGIONAL_SOURCE_IDS.districts,
    paint: {
      'line-color': '#287b80',
      'line-width': 1.4,
      'line-opacity': 0.9,
    },
  })

  map.addLayer({
    id: REGIONAL_LAYER_IDS.selectedFill,
    type: 'fill',
    source: REGIONAL_SOURCE_IDS.districts,
    filter: createSelectionFilter(null),
    paint: {
      'fill-color': '#147d85',
      'fill-opacity': 0.48,
    },
  })

  map.addLayer({
    id: REGIONAL_LAYER_IDS.selectedOutline,
    type: 'line',
    source: REGIONAL_SOURCE_IDS.districts,
    filter: createSelectionFilter(null),
    paint: {
      'line-color': '#07565e',
      'line-width': 3,
    },
  })

  map.addLayer({
    id: REGIONAL_LAYER_IDS.stations,
    type: 'circle',
    source: REGIONAL_SOURCE_IDS.stations,
    paint: {
      'circle-radius': [
        'case',
        ['>', ['get', 'station_count'], 1],
        12,
        7,
      ],
      'circle-color': '#2563eb',
      'circle-stroke-color': '#ffffff',
      'circle-stroke-width': 2,
      'circle-opacity': 0.95,
    },
  })

  map.addLayer({
    id: REGIONAL_LAYER_IDS.stationCount,
    type: 'symbol',
    source: REGIONAL_SOURCE_IDS.stations,
    filter: [
      '>',
      ['get', 'station_count'],
      1,
    ],
    layout: {
      'text-field': [
        'to-string',
        ['get', 'station_count'],
      ],
      'text-size': 12,
      'text-allow-overlap': true,
      'text-ignore-placement': true,
    },
    paint: {
      'text-color': '#ffffff',
    },
  })
}

export function updateDistrictSelection(
  map,
  districtName,
) {
  const filter = createSelectionFilter(districtName)

  for (const layerId of [
    REGIONAL_LAYER_IDS.selectedFill,
    REGIONAL_LAYER_IDS.selectedOutline,
  ]) {
    if (map.getLayer(layerId)) {
      map.setFilter(layerId, filter)
    }
  }
}

export function setRegionalLayerVisibility(
  map,
  group,
  visible,
) {
  const groups = {
    districts: [
      REGIONAL_LAYER_IDS.districtFill,
      REGIONAL_LAYER_IDS.districtOutline,
      REGIONAL_LAYER_IDS.selectedFill,
      REGIONAL_LAYER_IDS.selectedOutline,
    ],
    stations: [
      REGIONAL_LAYER_IDS.stations,
      REGIONAL_LAYER_IDS.stationCount,
    ],
  }

  if (!Object.hasOwn(groups, group)) {
    throw new Error('Unknown regional layer group.')
  }

  for (const layerId of groups[group]) {
    if (map.getLayer(layerId)) {
      map.setLayoutProperty(
        layerId,
        'visibility',
        visible ? 'visible' : 'none',
      )
    }
  }
}

export function removeRegionalLayers(map) {
  const layerIds = Object.values(
    REGIONAL_LAYER_IDS,
  ).reverse()

  for (const layerId of layerIds) {
    if (map.getLayer(layerId)) {
      map.removeLayer(layerId)
    }
  }

  for (const sourceId of Object.values(
    REGIONAL_SOURCE_IDS,
  )) {
    if (map.getSource(sourceId)) {
      map.removeSource(sourceId)
    }
  }
}
