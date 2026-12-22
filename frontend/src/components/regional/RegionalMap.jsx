import { useEffect, useRef, useState } from 'react'

import { TomTomConfig } from '@tomtom-org/maps-sdk/core'
import { TomTomMap } from '@tomtom-org/maps-sdk/map'
import { NavigationControl } from 'maplibre-gl'
import RegionalModelOverlay from './RegionalModelOverlay.jsx'
import { pickModelAsset } from '../../features/regional/regionalModelOverlay.js'

import {
  REGIONAL_MAP_CONFIG,
} from '../../features/regional/regionalConfig.js'

import {
  getGeographicalBounds,
  findDistrictFeature,
} from '../../features/regional/regionalGeometry.js'

import {
  REGIONAL_LAYER_IDS,
  addRegionalLayers,
  updateDistrictSelection,
  setRegionalLayerVisibility,
} from '../../features/regional/regionalMapLayers.js'

export default function RegionalMap({
  boundaries,
  stations,
  selectedDistrict,
  onSelectDistrict,
}) {
  const containerRef = useRef(null)
  const mapRef = useRef(null)

  const [status, setStatus] = useState('loading')
  const [attempt, setAttempt] = useState(0)
  const [showDistricts, setShowDistricts] = useState(true)
  const [showStations, setShowStations] = useState(true)
  const [showModel, setShowModel] = useState(false)
  const districtFeature = selectedDistrict ? findDistrictFeature(boundaries, selectedDistrict) : null
  const [selectedStations, setSelectedStations] = useState([])

  useEffect(() => {
    const apiKey =
      import.meta.env.VITE_TOMTOM_API_KEY?.trim()

    let active = true
    let sdkMap
    let map
    let unsubscribe
    let timeout
    let resizeObserver

    function fail() {
      if (active) {
        setStatus('error')
      }
    }

    function initialize() {
      if (!active || !map) return

      try {
        addRegionalLayers(
          map,
          boundaries,
          stations,
        )

        const bounds = getGeographicalBounds(
          boundaries.features,
        )

        if (bounds) {
          map.fitBounds(bounds, {
            padding: 35,
            maxZoom: 9,
            duration: 0,
          })
        }

        clearTimeout(timeout)
        setStatus('ready')
      } catch {
        fail()
      }
    }

    // Defer initialization so the first StrictMode
    // setup can be cancelled before creating a map.
    const startup = setTimeout(() => {
      if (!active) return

      if (!apiKey || !containerRef.current) {
        fail()
        return
      }

      try {
        TomTomConfig.instance.put({
          apiKey,
          language: 'en-GB',
          sendUserAgentHeader: false,
        })

        sdkMap = new TomTomMap({
          mapLibre: {
            container: containerRef.current,
            ...REGIONAL_MAP_CONFIG,
            center: [...REGIONAL_MAP_CONFIG.center],
            pitch: 0,
            bearing: 0,
          },
        })

        map = sdkMap.mapLibreMap
        mapRef.current = map

        unsubscribe = sdkMap.addErrorHandler(fail)

        map.addControl(
          new NavigationControl(),
          'top-right',
        )

        timeout = setTimeout(fail, 30000)

        if (sdkMap.mapReady && map.isStyleLoaded()) {
          initialize()
        } else {
          map.once('load', initialize)
        }

        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(() => {
            if (active) map.resize()
          })

          resizeObserver.observe(containerRef.current)
        }
      } catch {
        fail()
      }
    }, 0)

    return () => {
      active = false

      clearTimeout(startup)
      clearTimeout(timeout)

      resizeObserver?.disconnect()

      if (map) {
        map.off('load', initialize)
        map.remove()
      }

      unsubscribe?.()
      mapRef.current = null
    }
  }, [boundaries, stations, attempt])


useEffect(() => {
  const map = mapRef.current

  if (!map || status !== 'ready') return

  map.stop()

  updateDistrictSelection(
    map,
    selectedDistrict,
  )

  if (!selectedDistrict) {
    const bounds = getGeographicalBounds(
      boundaries.features,
    )

    if (bounds) {
      map.fitBounds(bounds, {
        padding: 35,
        maxZoom: 9,
        duration: 700,
      })
    }

    return
  }

  const feature = findDistrictFeature(
    boundaries,
    selectedDistrict,
  )

  if (!feature) return

  const bounds = getGeographicalBounds([feature])

  if (bounds) {
    map.fitBounds(bounds, {
      padding: 25,
      maxZoom: 13,
      duration: 800,
    })
  }
}, [boundaries, selectedDistrict, status])


  useEffect(() => {
    const map = mapRef.current

    if (!map || status !== 'ready') return

    setRegionalLayerVisibility(
      map,
      'districts',
      showDistricts,
    )

    setRegionalLayerVisibility(
      map,
      'stations',
      showStations,
    )
  }, [showDistricts, showStations, status])

  useEffect(() => {
    const map = mapRef.current

    if (!map || status !== 'ready') return

    function handleClick(event) {
      if (pickModelAsset(map, event.point)) return
      const layers = []

      if (showStations) {
        layers.push(REGIONAL_LAYER_IDS.stations)
      }

      if (showDistricts) {
        layers.push(REGIONAL_LAYER_IDS.districtFill)
      }

      if (!layers.length) return

      const features = map.queryRenderedFeatures(
        event.point,
        { layers },
      )

      const station = features.find(
        feature =>
          feature.layer.id === REGIONAL_LAYER_IDS.stations,
      )

      if (station) {
        try {
          const codes = JSON.parse(
            station.properties.station_codes,
          )

          if (Array.isArray(codes)) {
            setSelectedStations(
              stations.filter(item =>
                codes.includes(item.station_code),
              ),
            )
          }
        } catch {
          setSelectedStations([])
        }

        return
      }

      const district = features.find(
        feature =>
          feature.layer.id === REGIONAL_LAYER_IDS.districtFill,
      )

      if (district?.properties?.district_name) {
        setSelectedStations([])
        onSelectDistrict(
          district.properties.district_name,
        )
      }
    }

    map.on('click', handleClick)

    return () => {
      map.off('click', handleClick)
    }
  }, [
    status,
    stations,
    showDistricts,
    showStations,
    onSelectDistrict,
  ])

  function fitRegion() {
    const map = mapRef.current

    if (!map || status !== 'ready') return

    const bounds = getGeographicalBounds(
      boundaries.features,
    )

    if (bounds) {
      map.fitBounds(bounds, {
        padding: 35,
        maxZoom: 9,
        duration: 600,
      })
    }
  }

  function retry() {
    setStatus('loading')
    setSelectedStations([])
    setAttempt(current => current + 1)
  }

  return (
    <section className="rg-map-panel">
      <div className="rg-section-heading">
        <div>
          <h3>Telangana geographical map</h3>
          <p>District boundaries, water resource stations and modeled infrastructure</p>
        </div>

        <button
          type="button"
          className="rg-button"
          disabled={status !== 'ready'}
          onClick={fitRegion}
        >
          Fit region
        </button>
      </div>

      <div className="rg-map-controls">
        <label>
          <input
            type="checkbox"
            checked={showDistricts}
            onChange={event =>
              setShowDistricts(event.target.checked)
            }
          />
          District boundaries
        </label>

        <label>
          <input
            type="checkbox"
            checked={showStations}
            onChange={event => {
              setShowStations(event.target.checked)
              setSelectedStations([])
            }}
          />
          Water stations
        </label>
        <label>
          <input type="checkbox" checked={showModel}
            onChange={event => setShowModel(event.target.checked)} />
          Illustrative water network
        </label>
      </div>

      {showModel && !districtFeature && (
        <p className="rg-note">Select a district with a mapped boundary to display the illustrative network.</p>
      )}
      {showModel && districtFeature && status === 'ready' && (
        <RegionalModelOverlay key={selectedDistrict} mapRef={mapRef}
          districtFeature={districtFeature} districtName={selectedDistrict} />
      )}

      <div className="rg-map-frame">
        <div
          ref={containerRef}
          className="rg-map-canvas"
          aria-label="Interactive Telangana geographical map"
        />

        {showModel && districtFeature && status === 'ready' && (
          <div className="rg-model-map-label">Illustrative network · {selectedDistrict}</div>
        )}

        {status !== 'ready' && (
          <div className="rg-map-overlay" role="status">
            {status === 'loading' ? (
              <p>Loading geographical map...</p>
            ) : (
              <>
                <p>Geographical map unavailable.</p>

                <button
                  type="button"
                  className="rg-button"
                  onClick={retry}
                >
                  Retry map
                </button>
              </>
            )}
          </div>
        )}
      </div>

      <div className="rg-map-legend">
        <span>
          <i className="rg-legend-district" />
          District boundary
        </span>

        <span>
          <i className="rg-legend-selected" />
          Selected district
        </span>

        <span>
          <i className="rg-legend-station" />
          Water station
        </span>
      </div>

      {selectedStations.length > 0 && (
        <div className="rg-station-details">
          <div className="rg-section-heading">
            <h3>Selected water stations</h3>

            <button
              type="button"
              className="rg-button"
              onClick={() => setSelectedStations([])}
            >
              Close
            </button>
          </div>

          {selectedStations.map(station => (
            <article key={station.station_code}>
              <strong>{station.station_name}</strong>
              <p>{station.station_type}</p>
              <p>District: {station.district}</p>
              <p>Station code: {station.station_code}</p>
            </article>
          ))}
        </div>
      )}

      <p className="rg-note">
        District colours indicate geographical selection. Water stations
        show historical resource locations. {showModel &&
          'Illustrative network colours describe the modeled assets, not actual district infrastructure.'}
      </p>
    </section>
  )
}
