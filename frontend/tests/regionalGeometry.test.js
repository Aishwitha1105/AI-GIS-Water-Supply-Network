
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'

import {
  getGeographicalBounds,
  findDistrictFeature,
  createStationFeatureCollection,
  groupStationsByLocation,
  createGroupedStationFeatures,
} from '../src/features/regional/regionalGeometry.js'

import {
  boundaryCollection,
  stationRecord,
} from './fixtures/regionalFixtures.js'

describe('Regional geographical bounds', () => {
  test('calculates bounds from actual feature coordinates', () => {
    const collection =
      boundaryCollection().feature_collection

    assert.deepEqual(
      getGeographicalBounds(collection.features),
      [
        [78.3, 17.3],
        [78.5, 17.5],
      ],
    )
  })

  test('returns null for empty geographical coverage', () => {
    assert.equal(
      getGeographicalBounds([]),
      null,
    )
  })

  test('supports point geometry', () => {
    assert.deepEqual(
      getGeographicalBounds([
        {
          geometry: {
            type: 'Point',
            coordinates: [78, 17],
          },
        },
      ]),
      [
        [78, 17],
        [78, 17],
      ],
    )
  })

  test('rejects invalid geographical coordinates', () => {
    assert.throws(() =>
      getGeographicalBounds([
        {
          geometry: {
            type: 'Point',
            coordinates: [999, 17],
          },
        },
      ]),
    )
  })

  test('does not mutate geographical features', () => {
    const collection =
      boundaryCollection().feature_collection

    const original = structuredClone(collection)

    getGeographicalBounds(collection.features)

    assert.deepEqual(collection, original)
  })
})

describe('District geographical selection', () => {
  test('finds district by canonical name', () => {
    const collection =
      boundaryCollection().feature_collection

    const feature = findDistrictFeature(
      collection,
      'Hyderabad',
    )

    assert.equal(
      feature.properties.district_name,
      'Hyderabad',
    )
  })

  test('preserves unavailable district geometry', () => {
    const collection =
      boundaryCollection().feature_collection

    assert.equal(
      findDistrictFeature(
        collection,
        'Bhadradri Kothagudem',
      ),
      null,
    )
  })

  test('handles unavailable feature collection', () => {
    assert.equal(
      findDistrictFeature(null, 'Hyderabad'),
      null,
    )
  })
})

describe('Regional station features', () => {
  test('creates valid geographical station features', () => {
    const station = stationRecord()

    const collection =
      createStationFeatureCollection([station])

    assert.equal(collection.type, 'FeatureCollection')
    assert.equal(collection.features.length, 1)

    assert.deepEqual(
      collection.features[0].geometry.coordinates,
      station.geometry.coordinates,
    )
  })

  test('excludes unavailable station coordinates', () => {
    const station = stationRecord()

    station.has_valid_coordinates = false
    station.geometry = null

    assert.equal(
      createStationFeatureCollection([station])
        .features.length,
      0,
    )
  })

  test('does not mutate station coordinates', () => {
    const station = stationRecord()
    const original = structuredClone(station)

    const collection =
      createStationFeatureCollection([station])

    collection.features[0].geometry.coordinates[0] = 0

    assert.deepEqual(station, original)
  })

  test('groups stations with identical coordinates', () => {
    const first = stationRecord()

    const second = {
      ...stationRecord(),
      station_code: 'TEST-STATION-02',
    }

    const groups = groupStationsByLocation([
      first,
      second,
    ])

    assert.equal(groups.length, 1)
    assert.equal(groups[0].stations.length, 2)

    assert.deepEqual(
      groups[0].coordinates,
      first.geometry.coordinates,
    )
  })

  test('preserves stations at distinct locations', () => {
    const first = stationRecord()

    const second = {
      ...stationRecord(),
      station_code: 'TEST-STATION-02',
      longitude: 79,
      geometry: {
        type: 'Point',
        coordinates: [79, 19.1],
      },
    }

    assert.equal(
      groupStationsByLocation([first, second]).length,
      2,
    )
  })

  test('preserves station identifiers in grouped features', () => {
    const first = stationRecord()

    const second = {
      ...stationRecord(),
      station_code: 'TEST-STATION-02',
    }

    const collection = createGroupedStationFeatures([
      first,
      second,
    ])

    assert.equal(collection.features.length, 1)

    const properties =
      collection.features[0].properties

    assert.equal(properties.station_count, 2)

    assert.deepEqual(
      JSON.parse(properties.station_codes),
      [
        'TEST-STATION-01',
        'TEST-STATION-02',
      ],
    )
  })

  test('handles an empty station collection', () => {
    assert.deepEqual(
      createGroupedStationFeatures([]),
      {
        type: 'FeatureCollection',
        features: [],
      },
    )
  })
})
