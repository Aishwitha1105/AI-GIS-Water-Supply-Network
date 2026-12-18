
import {
  lazy,
  Suspense,
  useCallback,
  useState,
} from 'react'

import {
  useRegionalData,
} from '../../hooks/useRegionalData.js'

import {
  useDistrictOverview,
} from '../../hooks/useDistrictOverview.js'

import DistrictSelector from
  '../../components/regional/DistrictSelector.jsx'

import DistrictDetails from
  '../../components/regional/DistrictDetails.jsx'

import '../../components/regional/Regional.css'

const RegionalMap = lazy(() =>
  import('../../components/regional/RegionalMap.jsx'),
)

function RequestError({ retry }) {
  return (
    <section className="rg-panel" role="alert">
      <h3>Regional information unavailable</h3>

      <p>
        Unable to retrieve the requested information.
        Please try again.
      </p>

      {typeof retry === 'function' && (
        <button
          type="button"
          className="rg-button"
          onClick={retry}
        >
          Retry
        </button>
      )}
    </section>
  )
}

export default function RegionalWorkspace() {
  const regional = useRegionalData()

  const [selectedDistrict, setSelectedDistrict] =
    useState(null)

  const districtOverview =
    useDistrictOverview(selectedDistrict)

  const selectDistrict = useCallback(
    districtName => {
      if (districtName === null) {
        setSelectedDistrict(null)
        return
      }

      const districts =
        regional.data?.catalogue?.districts || []

      if (
        districts.some(
          district =>
            district.district_name === districtName,
        )
      ) {
        setSelectedDistrict(districtName)
      }
    },
    [regional.data],
  )

  if (regional.status === 'error') {
    return (
      <RequestError retry={regional.retry} />
    )
  }

  if (!regional.data) {
    return (
      <section className="rg-panel" role="status">
        <h3>Loading regional information</h3>
        <p>Retrieving Telangana geographical records.</p>
      </section>
    )
  }

  const {
    catalogue,
    boundaries,
    stations,
  } = regional.data

  const selectedRecord = catalogue.districts.find(
    district =>
      district.district_name === selectedDistrict,
  )

  const attribution = [
    ...new Set(
      boundaries.feature_collection.features.flatMap(
        feature => {
          const properties = feature.properties

          return [
            `${properties.source} — ${properties.boundary_license}`,
            `${properties.filter_boundary_source} — ${properties.filter_boundary_license}`,
          ]
        },
      ),
    ),
  ]

  return (
    <div className="rg-workspace">
      <header className="rg-intro">
        <h2>Telangana regional water intelligence</h2>

        <p>
          Geographical exploration of district-level
          water resources, groundwater observations
          and historical climate information.
        </p>
      </header>

      <div className="rg-metrics">
        <article className="rg-metric">
          <span>Districts</span>
          <strong>{catalogue.count}</strong>
        </article>

        <article className="rg-metric">
          <span>Mapped districts</span>
          <strong>{catalogue.boundary_count}</strong>
        </article>

        <article className="rg-metric">
          <span>Water resource stations</span>
          <strong>{stations.count}</strong>
        </article>

        <article className="rg-metric">
          <span>Missing boundaries</span>
          <strong>
            {catalogue.missing_boundary_count}
          </strong>
        </article>
      </div>

      <DistrictSelector
        districts={catalogue.districts}
        selectedDistrict={selectedDistrict}
        onSelectDistrict={selectDistrict}
      />

      {selectedRecord &&
        !selectedRecord.has_boundary && (
          <div className="rg-warning" role="status">
            {selectedDistrict} has no geographical
            boundary in the current dataset.
            Available historical information can
            still be explored below.
          </div>
        )}

      <Suspense
        fallback={
          <section className="rg-panel" role="status">
            Loading map components...
          </section>
        }
      >
        <RegionalMap
          boundaries={boundaries.feature_collection}
          stations={stations.stations}
          selectedDistrict={selectedDistrict}
          onSelectDistrict={selectDistrict}
        />
      </Suspense>

      <section className="rg-panel rg-attribution">
        <h3>Geographical data attribution</h3>

        {attribution.map(item => (
          <p key={item}>{item}</p>
        ))}
      </section>

      {!selectedDistrict ? (
        <section className="rg-panel">
          <h3>Explore a district</h3>

          <p>
            Select a district using the map or
            district selector to view available
            groundwater and climate observations.
          </p>
        </section>
      ) : districtOverview.status === 'error' ? (
        <RequestError retry={districtOverview.retry} />
      ) : districtOverview.data &&
        districtOverview.data.district.district_name
          === selectedDistrict ? (
        <DistrictDetails
          overview={districtOverview.data}
        />
      ) : (
        <section className="rg-panel" role="status">
          <h3>Loading {selectedDistrict}</h3>

          <p>Retrieving historical observations.</p>
        </section>
      )}

      <section className="rg-panel">
        <h3>Research limitations</h3>

        <p>
          This workspace contains historical regional
          information. It does not represent live
          monitoring, verified district water reserves
          or actual municipal pipeline connectivity.
          No physical infrastructure control is enabled.
        </p>
      </section>
    </div>
  )
}
