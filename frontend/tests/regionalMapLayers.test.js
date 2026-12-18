
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'

import {
  REGIONAL_SOURCE_IDS,
  REGIONAL_LAYER_IDS,
  createSelectionFilter,
  addRegionalLayers,
  updateDistrictSelection,
  setRegionalLayerVisibility,
  removeRegionalLayers,
} from '../src/features/regional/regionalMapLayers.js'

import {
  boundaryCollection,
  stationRecord,
} from './fixtures/regionalFixtures.js'

function createMockMap() {
  const sources = new Map()
  const layers = new Map()

  const map = {
    sources,
    layers,

    addSource(id, source) {
      assert.equal(sources.has(id), false)
      sources.set(id, source)
    },

    addLayer(layer) {
      assert.equal(layers.has(layer.id), false)
      assert.equal(sources.has(layer.source), true)

      layers.set(
        layer.id,
        structuredClone(layer),
      )
    },

    getLayer(id) {
      return layers.get(id)
    },

    getSource(id) {
      return sources.get(id)
    },

    setFilter(id, filter) {
      layers.get(id).filter = filter
    },

    setLayoutProperty(id, key, value) {
      const layer = layers.get(id)

      layer.layout = {
        ...layer.layout,
        [key]: value,
      }
    },

    removeLayer(id) {
      layers.delete(id)
    },

    removeSource(id) {
      assert.equal(
        [...layers.values()].some(
          layer => layer.source === id,
        ),
        false,
      )

      sources.delete(id)
    },
  }

  return map
}

function setup() {
  const map = createMockMap()

  const boundaries =
    boundaryCollection().feature_collection

  const stations = [
    stationRecord(),
    {
      ...stationRecord(),
      station_code: 'TEST-STATION-02',
    },
  ]

  addRegionalLayers(
    map,
    boundaries,
    stations,
  )

  return { map, boundaries, stations }
}

describe('Regional map layers', () => {
  test('creates two geographical sources', () => {
    const { map } = setup()

    assert.equal(map.sources.size, 2)
  })

  test('creates all six geographical layers', () => {
    const { map } = setup()

    assert.equal(map.layers.size, 6)
  })

  test('preserves district geometry', () => {
    const { map, boundaries } = setup()

    assert.deepEqual(
      map.getSource(
        REGIONAL_SOURCE_IDS.districts,
      ).data,
      boundaries,
    )
  })

  test('groups stations at identical coordinates', () => {
    const { map } = setup()

    const data = map.getSource(
      REGIONAL_SOURCE_IDS.stations,
    ).data

    assert.equal(data.features.length, 1)

    assert.equal(
      data.features[0].properties.station_count,
      2,
    )
  })

  test('starts without selected district', () => {
    const { map } = setup()

    assert.deepEqual(
      map.getLayer(
        REGIONAL_LAYER_IDS.selectedFill,
      ).filter,
      ['==', 1, 0],
    )
  })

  test('creates exact district selection filter', () => {
    assert.deepEqual(
      createSelectionFilter('Hyderabad'),
      [
        '==',
        ['get', 'district_name'],
        'Hyderabad',
      ],
    )
  })

  test('updates both selected district layers', () => {
    const { map } = setup()

    updateDistrictSelection(map, 'Hyderabad')

    for (const id of [
      REGIONAL_LAYER_IDS.selectedFill,
      REGIONAL_LAYER_IDS.selectedOutline,
    ]) {
      assert.deepEqual(
        map.getLayer(id).filter,
        createSelectionFilter('Hyderabad'),
      )
    }
  })

  test('clears selected district highlighting', () => {
    const { map } = setup()

    updateDistrictSelection(map, 'Hyderabad')
    updateDistrictSelection(map, null)

    assert.deepEqual(
      map.getLayer(
        REGIONAL_LAYER_IDS.selectedFill,
      ).filter,
      ['==', 1, 0],
    )
  })

  test('hides district layers independently', () => {
    const { map } = setup()

    setRegionalLayerVisibility(
      map,
      'districts',
      false,
    )

    for (const id of [
      REGIONAL_LAYER_IDS.districtFill,
      REGIONAL_LAYER_IDS.districtOutline,
      REGIONAL_LAYER_IDS.selectedFill,
      REGIONAL_LAYER_IDS.selectedOutline,
    ]) {
      assert.equal(
        map.getLayer(id).layout.visibility,
        'none',
      )
    }

    assert.notEqual(
      map.getLayer(
        REGIONAL_LAYER_IDS.stations,
      ).layout?.visibility,
      'none',
    )
  })

  test('hides and restores station layers', () => {
    const { map } = setup()

    for (const visible of [false, true]) {
      setRegionalLayerVisibility(
        map,
        'stations',
        visible,
      )

      for (const id of [
        REGIONAL_LAYER_IDS.stations,
        REGIONAL_LAYER_IDS.stationCount,
      ]) {
        assert.equal(
          map.getLayer(id).layout.visibility,
          visible ? 'visible' : 'none',
        )
      }
    }
  })

  test('rejects unknown geographical layer group', () => {
    const { map } = setup()

    assert.throws(() =>
      setRegionalLayerVisibility(
        map,
        'unknown',
        true,
      ),
    )
  })

  test('removes layers before their sources', () => {
    const { map } = setup()

    removeRegionalLayers(map)

    assert.equal(map.layers.size, 0)
    assert.equal(map.sources.size, 0)
  })

  test('allows repeated layer cleanup safely', () => {
    const { map } = setup()

    removeRegionalLayers(map)
    removeRegionalLayers(map)

    assert.equal(map.layers.size, 0)
    assert.equal(map.sources.size, 0)
  })

  test('handles selection before layers exist', () => {
    const map = createMockMap()

    assert.doesNotThrow(() =>
      updateDistrictSelection(
        map,
        'Hyderabad',
      ),
    )
  })

  test('handles visibility before layers exist', () => {
    const map = createMockMap()

    assert.doesNotThrow(() =>
      setRegionalLayerVisibility(
        map,
        'stations',
        false,
      ),
    )
  })
})
