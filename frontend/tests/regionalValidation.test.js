
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'

import {
  validateDistrictName,
  validateDistrictList,
  validateBoundaries,
  validateStations,
  validateAvailability,
  validateDistrictOverview,
  isValidPosition,
} from '../src/features/regional/regionalValidation.js'

import {
  districtList,
  boundaryCollection,
  stationList,
  districtAvailability,
  districtOverview,
} from './fixtures/regionalFixtures.js'

function rejectsResponse(callback) {
  assert.throws(callback, {
    code: 'INVALID_API_RESPONSE',
  })
}

describe('Regional district names', () => {
  for (const name of [
    'Hyderabad',
    'Bhadradri Kothagudem',
    'Ranga Reddy',
    'Kumuram Bheem Asifabad',
  ]) {
    test(`accepts ${name}`, () => {
      assert.equal(validateDistrictName(name), name)
    })
  }

  for (const value of [
    null,
    undefined,
    123,
    [],
    {},
    '',
    ' Hyderabad',
    'Hyderabad ',
    'Hyderabad  City',
    '../Hyderabad',
    '<script>',
    "Hyderabad' OR 1=1",
    'A'.repeat(101),
  ]) {
    test(`rejects invalid name ${JSON.stringify(value)}`, () => {
      assert.throws(
        () => validateDistrictName(value),
        { code: 'INVALID_DISTRICT_NAME' },
      )
    })
  }
})

describe('Regional catalogue validation', () => {
  test('accepts valid district catalogue', () => {
    const data = districtList()
    assert.equal(validateDistrictList(data), data)
  })

  test('rejects invalid metadata', () => {
    const data = districtList()
    data.metadata.srid = 0

    rejectsResponse(() => validateDistrictList(data))
  })

  test('rejects live monitoring claims', () => {
    const data = districtList()
    data.metadata.live_monitoring = true

    rejectsResponse(() => validateDistrictList(data))
  })

  test('rejects inconsistent district count', () => {
    const data = districtList()
    data.count = 99

    rejectsResponse(() => validateDistrictList(data))
  })

  test('rejects duplicate district names', () => {
    const data = districtList()
    data.districts[1].district_name = 'Hyderabad'

    rejectsResponse(() => validateDistrictList(data))
  })

  test('rejects inconsistent boundary count', () => {
    const data = districtList()
    data.boundary_count = 2

    rejectsResponse(() => validateDistrictList(data))
  })

  test('rejects fabricated missing-boundary coordinates', () => {
    const data = districtList()
    data.districts[1].latitude = 0

    rejectsResponse(() => validateDistrictList(data))
  })

  test('rejects non-boolean availability flags', () => {
    const data = districtList()
    data.districts[0].has_climate_data = 'true'

    rejectsResponse(() => validateDistrictList(data))
  })
})

describe('Geographical coordinates', () => {
  for (const position of [
    [78.4, 17.4],
    [0, 0],
    [-180, -90],
    [180, 90],
  ]) {
    test(`accepts ${JSON.stringify(position)}`, () => {
      assert.equal(isValidPosition(position), true)
    })
  }

  for (const position of [
    null,
    [],
    [78],
    [78, 17, 5],
    [181, 17],
    [78, 91],
    [-181, 17],
    [78, -91],
    [Infinity, 17],
    [78, NaN],
    ['78', 17],
  ]) {
    test(`rejects invalid position ${JSON.stringify(position)}`, () => {
      assert.equal(isValidPosition(position), false)
    })
  }
})

describe('Regional boundaries', () => {
  test('accepts valid multipolygon collection', () => {
    const data = boundaryCollection()
    assert.equal(validateBoundaries(data), data)
  })

  test('rejects unsupported geometry', () => {
    const data = boundaryCollection()

    data.feature_collection.features[0].geometry = {
      type: 'Point',
      coordinates: [78, 17],
    }

    rejectsResponse(() => validateBoundaries(data))
  })

  test('rejects an unclosed polygon ring', () => {
    const data = boundaryCollection()

    data.feature_collection.features[0]
      .geometry.coordinates[0][0][3] = [79, 18]

    rejectsResponse(() => validateBoundaries(data))
  })

  test('rejects invalid polygon coordinates', () => {
    const data = boundaryCollection()

    data.feature_collection.features[0]
      .geometry.coordinates[0][0][1] = [999, 17]

    rejectsResponse(() => validateBoundaries(data))
  })

  test('rejects missing attribution', () => {
    const data = boundaryCollection()

    data.feature_collection.features[0]
      .properties.source = ''

    rejectsResponse(() => validateBoundaries(data))
  })

  test('rejects duplicate boundary identifiers', () => {
    const data = boundaryCollection()

    data.feature_collection.features.push(
      structuredClone(
        data.feature_collection.features[0],
      ),
    )

    data.count = 2

    rejectsResponse(() => validateBoundaries(data))
  })

  test('rejects contradictory missing district', () => {
    const data = boundaryCollection()

    data.missing_districts.push('Hyderabad')

    rejectsResponse(() => validateBoundaries(data))
  })
})

describe('Regional station validation', () => {
  test('accepts statewide station list', () => {
    const data = stationList()
    assert.equal(validateStations(data), data)
  })

  test('accepts district-specific station list', () => {
    const data = stationList('Nirmal')

    assert.equal(
      validateStations(data, 'Nirmal'),
      data,
    )
  })

  test('rejects synthetic stations in regional data', () => {
    const data = stationList()
    data.stations[0].is_synthetic = true

    rejectsResponse(() => validateStations(data))
  })

  test('rejects mismatched station coordinates', () => {
    const data = stationList()

    data.stations[0].geometry.coordinates = [70, 10]

    rejectsResponse(() => validateStations(data))
  })

  test('rejects wrong district response', () => {
    const data = stationList('Nirmal')

    rejectsResponse(
      () => validateStations(data, 'Hyderabad'),
    )
  })

  test('accepts station with unavailable coordinates', () => {
    const data = stationList()

    Object.assign(data.stations[0], {
      latitude: null,
      longitude: null,
      geometry: null,
      has_valid_coordinates: false,
    })

    assert.equal(validateStations(data), data)
  })
})

describe('Regional dataset availability', () => {
  test('accepts unavailable historical datasets', () => {
    const data = districtAvailability()

    assert.equal(
      validateAvailability(data, 'Hyderabad'),
      data,
    )
  })

  test('accepts valid historical date range', () => {
    const data = districtAvailability()

    Object.assign(data.datasets[0], {
      record_count: 10,
      available: true,
      start_date: '2020-01-01',
      end_date: '2020-10-01',
    })

    assert.equal(
      validateAvailability(data, 'Hyderabad'),
      data,
    )
  })

  test('rejects invalid calendar dates', () => {
    const data = districtAvailability()

    Object.assign(data.datasets[0], {
      record_count: 1,
      available: true,
      start_date: '2025-02-30',
      end_date: '2025-03-01',
    })

    rejectsResponse(
      () => validateAvailability(data, 'Hyderabad'),
    )
  })

  test('rejects incorrect availability flag', () => {
    const data = districtAvailability()
    data.datasets[0].available = true

    rejectsResponse(
      () => validateAvailability(data, 'Hyderabad'),
    )
  })

  test('rejects duplicate datasets', () => {
    const data = districtAvailability()

    data.datasets[1] = {
      ...data.datasets[0],
    }

    rejectsResponse(
      () => validateAvailability(data, 'Hyderabad'),
    )
  })

  test('rejects misleading forecast classification', () => {
    const data = districtAvailability()

    const forecast = data.datasets.find(
      item => item.dataset === 'groundwater_predictions',
    )

    forecast.data_mode = 'LIVE_FORECAST'

    rejectsResponse(
      () => validateAvailability(data, 'Hyderabad'),
    )
  })
})

describe('Regional district overview', () => {
  test('accepts valid district overview', () => {
    const data = districtOverview()

    assert.equal(
      validateDistrictOverview(data, 'Hyderabad'),
      data,
    )
  })

  test('accepts missing boundary and climate data', () => {
    const district = 'Bhadradri Kothagudem'
    const data = districtOverview(district)

    assert.equal(
      validateDistrictOverview(data, district),
      data,
    )
  })

  test('rejects mismatched district overview', () => {
    const data = districtOverview('Nirmal')

    rejectsResponse(
      () => validateDistrictOverview(data, 'Hyderabad'),
    )
  })

  test('rejects physical control claims', () => {
    const data = districtOverview()

    data.limitations.physical_control_enabled = true

    rejectsResponse(
      () => validateDistrictOverview(data, 'Hyderabad'),
    )
  })

  test('rejects groundwater depth as water volume', () => {
    const data = districtOverview()

    data.limitations.groundwater_depth_is_water_volume = true

    rejectsResponse(
      () => validateDistrictOverview(data, 'Hyderabad'),
    )
  })

  test('rejects malformed groundwater measurement', () => {
    const data = districtOverview()

    data.latest_groundwater_observation = {
      month: '2025-01-01',
      source: 'Artificial test fixture',
      mean_groundwater_depth_m: 'invalid',
      median_groundwater_depth_m: 10,
      min_groundwater_depth_m: 5,
      max_groundwater_depth_m: 15,
      well_count: 4,
      observation_count: 8,
    }

    rejectsResponse(
      () => validateDistrictOverview(data, 'Hyderabad'),
    )
  })
})
