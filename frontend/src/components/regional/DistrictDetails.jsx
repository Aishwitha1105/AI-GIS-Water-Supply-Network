
import DataAvailability from './DataAvailability.jsx'

function formatValue(value, unit = '') {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value)
  ) {
    return 'Unavailable'
  }

  return `${value.toLocaleString('en-IN', {
    maximumFractionDigits: 2,
  })}${unit ? ` ${unit}` : ''}`
}

function Metric({ label, value, unit }) {
  return (
    <article className="rg-metric">
      <span>{label}</span>
      <strong>{formatValue(value, unit)}</strong>
    </article>
  )
}

export default function DistrictDetails({
  overview,
}) {
  const {
    district,
    latest_groundwater_observation: groundwater,
    latest_climate_observation: climate,
    stations,
    datasets,
  } = overview

  return (
    <div className="rg-details">
      <section className="rg-panel">
        <div className="rg-section-heading">
          <div>
            <h3>{district.district_name}</h3>
            <p>District resource information</p>
          </div>
        </div>

        {!district.has_boundary && (
          <div className="rg-warning" role="status">
            Geographical boundary unavailable.
            Historical resource information is
            displayed where records exist.
          </div>
        )}

        <div className="rg-metrics">
          <Metric
            label="District area"
            value={district.district_area_sq_km}
            unit="km²"
          />

          <Metric
            label="Water resource stations"
            value={overview.station_count}
          />

          <article className="rg-metric">
  <span>Boundary reference year</span>
  <strong>
    {district.boundary_reference_year ?? 'Unavailable'}
  </strong>
</article>npm run lint

npm run build
        </div>
      </section>

      <section className="rg-panel">
        <h3>Groundwater observations</h3>

        {groundwater ? (
          <>
            <p className="rg-note">
              Latest available observation:
              {' '}{groundwater.month}
            </p>

            <div className="rg-metrics">
              <Metric
                label="Mean groundwater depth"
                value={groundwater.mean_groundwater_depth_m}
                unit="m"
              />

              <Metric
                label="Median groundwater depth"
                value={groundwater.median_groundwater_depth_m}
                unit="m"
              />

              <Metric
                label="Minimum depth"
                value={groundwater.min_groundwater_depth_m}
                unit="m"
              />

              <Metric
                label="Maximum depth"
                value={groundwater.max_groundwater_depth_m}
                unit="m"
              />

              <Metric
                label="Observation wells"
                value={groundwater.well_count}
              />

              <Metric
                label="Observation records"
                value={groundwater.observation_count}
              />
            </div>

            <p className="rg-note">
              Source: {groundwater.source}
            </p>
          </>
        ) : (
          <p>No groundwater observation available.</p>
        )}

        <p className="rg-note">
          Groundwater depth is not a direct measurement
          of available water volume.
        </p>
      </section>

      <section className="rg-panel">
        <h3>Climate observations</h3>

        {climate ? (
          <>
            <p className="rg-note">
              Latest available observation:
              {' '}{climate.month}
            </p>

            <div className="rg-metrics">
              <Metric
                label="Mean temperature"
                value={climate.temperature_mean_c}
                unit="°C"
              />

              <Metric
                label="Maximum temperature"
                value={climate.temperature_max_c}
                unit="°C"
              />

              <Metric
                label="Minimum temperature"
                value={climate.temperature_min_c}
                unit="°C"
              />

              <Metric
                label="Total precipitation"
                value={climate.precipitation_total_mm}
                unit="mm"
              />

              <Metric
                label="Relative humidity"
                value={climate.relative_humidity_pct}
                unit="%"
              />

              <Metric
                label="Observation coverage"
                value={climate.coverage_pct}
                unit="%"
              />
            </div>

            <p className="rg-note">
              Source: {climate.source}
            </p>
          </>
        ) : (
          <p>No climate observation available.</p>
        )}
      </section>

      <section className="rg-panel">
        <h3>Surface water stations</h3>

        {stations.length === 0 ? (
          <p>
            No surface water station records are
            available for this district in the
            current dataset.
          </p>
        ) : (
          <div className="rg-station-list">
            {stations.map(station => (
              <article key={station.station_code}>
                <strong>{station.station_name}</strong>

                <p>
                  {station.station_type}
                  {' · '}
                  {station.station_code}
                </p>

                <p>
                  {station.has_valid_coordinates
                    ? `${formatValue(station.latitude)}° N, ${formatValue(station.longitude)}° E`
                    : 'Coordinates unavailable'}
                </p>
              </article>
            ))}
          </div>
        )}
      </section>

      <DataAvailability datasets={datasets} />
    </div>
  )
}
