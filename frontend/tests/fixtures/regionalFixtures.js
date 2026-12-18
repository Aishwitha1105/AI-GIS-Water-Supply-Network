
export function regionalMetadata() {
  return {
    region: 'Telangana',
    country: 'India',
    coordinate_system: 'WGS 84',
    srid: 4326,
    geographic: true,
    live_monitoring: false,
    data_mode: 'HISTORICAL_REGIONAL_DATA',
  }
}

export function districtRecord(
  name = 'Hyderabad',
  hasBoundary = true,
) {
  return {
    district_name: name,
    boundary_id: hasBoundary ? `test-${name}` : null,
    latitude: hasBoundary ? 17.4 : null,
    longitude: hasBoundary ? 78.4 : null,
    boundary_reference_year: hasBoundary ? 2021 : null,
    has_boundary: hasBoundary,
    has_groundwater_data: true,
    has_climate_data: hasBoundary,
    has_groundwater_model_data: true,
  }
}

export function districtList() {
  return {
    metadata: regionalMetadata(),
    count: 2,
    boundary_count: 1,
    missing_boundary_count: 1,
    districts: [
      districtRecord(),
      districtRecord('Bhadradri Kothagudem', false),
    ],
  }
}

export function boundaryCollection() {
  return {
    metadata: regionalMetadata(),
    count: 1,
    missing_districts: ['Bhadradri Kothagudem'],
    feature_collection: {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          id: 'test-Hyderabad',
          properties: {
            boundary_id: 'test-Hyderabad',
            district_name: 'Hyderabad',
            latitude: 17.4,
            longitude: 78.4,
            source: 'Artificial test fixture',
            boundary_license: 'Test fixture only',
            boundary_reference_year: 2021,
          },
          geometry: {
            type: 'MultiPolygon',
            coordinates: [
              [
                [
                  [78.3, 17.3],
                  [78.5, 17.3],
                  [78.5, 17.5],
                  [78.3, 17.3],
                ],
              ],
            ],
          },
        },
      ],
    },
  }
}

export function stationRecord() {
  return {
    station_code: 'TEST-STATION-01',
    station_name: 'Artificial test station',
    station_type: 'Surface Water',
    latitude: 19.1,
    longitude: 78.7,
    state: 'TELANGANA',
    district: 'NIRMAL',
    reservoir: 'No',
    is_synthetic: false,
    has_valid_coordinates: true,
    geometry: {
      type: 'Point',
      coordinates: [78.7, 19.1],
    },
  }
}

export function stationList(district = null) {
  const stations =
    district === null || district === 'Nirmal'
      ? [stationRecord()]
      : []

  return {
    metadata: regionalMetadata(),
    district_name: district,
    count: stations.length,
    stations,
  }
}

export function datasets() {
  return [
    'groundwater_monthly',
    'groundwater_well_monthly',
    'groundwater_model_monthly',
    'climate_daily',
    'climate_monthly',
    'groundwater_predictions',
    'surface_water_daily',
    'surface_water_hourly',
  ].map(dataset => ({
    dataset,
    record_count: 0,
    start_date: null,
    end_date: null,
    available: false,
    data_mode:
      dataset === 'groundwater_predictions'
        ? 'RETROSPECTIVE_FORECAST_EVALUATION'
        : dataset === 'groundwater_model_monthly'
          ? 'PREPARED_HISTORICAL_DATA'
          : 'HISTORICAL_OBSERVATIONS',
  }))
}

export function districtAvailability(
  district = 'Hyderabad',
) {
  return {
    metadata: regionalMetadata(),
    district_name: district,
    has_boundary: district !== 'Bhadradri Kothagudem',
    datasets: datasets(),
  }
}

export function districtOverview(
  district = 'Hyderabad',
) {
  const hasBoundary =
    district !== 'Bhadradri Kothagudem'

  const stations = stationList(district).stations

  return {
    metadata: regionalMetadata(),
    district: districtRecord(district, hasBoundary),
    latest_groundwater_observation: null,
    latest_climate_observation: null,
    station_count: stations.length,
    stations,
    datasets: datasets(),
    limitations: {
      groundwater_depth_is_water_volume: false,
      live_observations_available: false,
      actual_pipeline_network_available: false,
      physical_control_enabled: false,
    },
  }
}

export function apiResponse(data) {
  return {
    status: 200,
    data,
  }
}
