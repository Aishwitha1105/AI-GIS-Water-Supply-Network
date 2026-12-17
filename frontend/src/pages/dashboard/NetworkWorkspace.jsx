
import { useState } from 'react'

import {
  useNetworkOverview,
} from '../../hooks/useNetworkOverview.js'

import {
  useNetworkMap,
} from '../../hooks/useNetworkMap.js'

import {
  getAssetIdentifier,
} from '../../features/network/networkValidation.js'

import NetworkMap from '../../components/network/NetworkMap.jsx'

import NetworkToolbar from '../../components/network/NetworkToolbar.jsx'

import {
  DISPLAY_LAYERS,
} from '../../features/network/networkConfig.js'

import AssetDetails from '../../components/network/AssetDetails.jsx'

import '../../components/network/Network.css'
import {
  filterNetworkLayers,
} from '../../features/network/networkFiltering.js'

const INITIAL_LAYERS = Object.freeze(
  Object.fromEntries(
    DISPLAY_LAYERS.map(layer => [
      layer.id,
      true,
    ]),
  ),
)

const METRICS = [
  ['pipes', 'Pipelines'],
  ['nodes', 'Nodes'],
  ['zones', 'Supply areas'],
  ['tanks', 'Storage tanks'],
  ['pumps', 'Pumps'],
  ['sources', 'Sources'],
  ['interzone_connections', 'Inter-area links'],
]


function NetworkExplorer({ map }) {
  const [visibleLayers, setVisibleLayers] =
    useState(INITIAL_LAYERS)

  const [search, setSearch] = useState('')
  const [selection, setSelection] = useState(null)
  const [selectedZone, setSelectedZone] = useState('')

  const filteredLayers = filterNetworkLayers(
    map.layers,
    selectedZone,
  )

  const selectedRecord = selection
    ? filteredLayers[selection.layer].records.find(
        record =>
          getAssetIdentifier(
            selection.layer,
            record,
          ) === selection.id,
      )
    : null

  const selectedAsset =
    selection && selectedRecord
      ? {
          ...selection,
          record: selectedRecord,
        }
      : null

  const query = search.trim().toLowerCase()

  const matchingAssets = query
    ? DISPLAY_LAYERS.flatMap(layer =>
        visibleLayers[layer.id]
          ? filteredLayers[layer.id].records
              .filter(record =>
                getAssetIdentifier(
                  layer.id,
                  record,
                ).toLowerCase().includes(query),
              )
              .map(record => ({
                layer: layer.id,
                id: getAssetIdentifier(
                  layer.id,
                  record,
                ),
                record,
              }))
          : [],
      )
    : []

  const visibleAssetCount = DISPLAY_LAYERS.reduce(
    (total, layer) =>
      total + (
        visibleLayers[layer.id]
          ? filteredLayers[layer.id].count
          : 0
      ),
    0,
  )

  const totalAssetCount = DISPLAY_LAYERS.reduce(
    (total, layer) =>
      total + map.layers[layer.id].count,
    0,
  )

  function toggleLayer(layer) {
    setVisibleLayers(current => ({
      ...current,
      [layer]: !current[layer],
    }))

    if (selection?.layer === layer) {
      setSelection(null)
    }
  }

  function changeZone(zoneId) {
    setSelectedZone(zoneId)
    setSelection(null)
  }

  function resetFilters() {
    setSelectedZone('')
    setSearch('')
    setSelection(null)
    setVisibleLayers(INITIAL_LAYERS)
  }

  return (
    <>
      <NetworkToolbar
        visibleLayers={visibleLayers}
        onToggleLayer={toggleLayer}
        search={search}
        onSearchChange={setSearch}
        zones={map.layers.zones.records}
        selectedZone={selectedZone}
        onZoneChange={changeZone}
      />

      <div className="network-filter-summary">
        <p role="status">
          Showing {visibleAssetCount} of{' '}
          {totalAssetCount} spatial layer records
        </p>

        <button
          type="button"
          className="network-secondary-button"
          onClick={resetFilters}
        >
          Reset filters
        </button>
      </div>

      {visibleAssetCount === 0 && (
        <p className="network-message">
          No spatial assets match the selected
          supply area and visible layers.
        </p>
      )}

      {query && (
        <section
          className="network-search-results"
          aria-label="Asset search results"
        >
          <p role="status">
            {matchingAssets.length} matching assets
          </p>

          {matchingAssets.slice(0, 20).map(asset => (
            <button
              key={`${asset.layer}:${asset.id}`}
              type="button"
              onClick={() => setSelection(asset)}
            >
              {asset.id} {'\u00b7'} {asset.layer}
            </button>
          ))}

          {matchingAssets.length > 20 && (
            <p>
              Refine your search to see more
              specific results.
            </p>
          )}
        </section>
      )}

      <div className="network-explorer">
        <NetworkMap
          map={map}
          filteredLayers={filteredLayers}
          visibleLayers={visibleLayers}
          selectedAsset={selectedAsset}
          onSelectAsset={setSelection}
          search={search}
        />

        <AssetDetails
          asset={selectedAsset}
          geometrySource={
            selectedAsset
              ? map.layers[selectedAsset.layer]
                  .geometry_source
              : null
          }
          onClear={() => setSelection(null)}
        />
      </div>

      <section className="network-zone-panel">
        <h3>Supply areas</h3>

        <div className="network-zone-list">
          {map.layers.zones.records.map(zone => (
            <button
              key={zone.zone_id}
              type="button"
              className="network-zone-card"
              aria-pressed={
                selectedZone === zone.zone_id
              }
              onClick={() =>
                changeZone(
                  selectedZone === zone.zone_id
                    ? ''
                    : zone.zone_id,
                )
              }
            >
              <strong>{zone.zone_name}</strong>

              <span>{zone.zone_id}</span>

              <span>{zone.land_use}</span>
            </button>
          ))}
        </div>

        <p className="network-note">
          Select a supply area to inspect its assets.
          Connected infrastructure may serve
          multiple areas. Geographic boundary
          polygons are not available for this
          research network.
        </p>
      </section>
    </>
  )
}


export default function NetworkWorkspace() {
  const [selectedId, setSelectedId] =
    useState(null)

  const overviewState =
    useNetworkOverview(selectedId)

  const {
    status,
    overview,
    networks,
    networkId,
    error,
    retry,
  } = overviewState

  const mapState = useNetworkMap(
    status === 'success'
      ? networkId
      : null,
  )

  return (
    <div className="network-workspace">
      <section className="ag-board-intro">
        <span className="ag-eyebrow">
          GIS infrastructure
        </span>

        <h2>Water Distribution Network</h2>

        <p>
          Inspect infrastructure assets and
          connections using stored spatial data.
        </p>
      </section>

      <div className="network-research-banner">
        Synthetic research network ·
        Not connected to live infrastructure
      </div>

      {(status === 'loading' ||
        status === 'idle') && (
        <p role="status" className="network-message">
          Loading network inventory...
        </p>
      )}

      {status === 'empty' && (
        <div className="network-message">
          <p>No compatible networks are available.</p>

          <button
            type="button"
            onClick={retry}
            className="network-secondary-button"
          >
            Refresh
          </button>
        </div>
      )}

      {status === 'error' && (
        <div className="network-message">
          <p role="alert">{error}</p>

          <button
            type="button"
            onClick={() => {
              setSelectedId(null)
              retry()
            }}
            className="network-secondary-button"
          >
            Try again
          </button>
        </div>
      )}

      {status === 'success' && (
        <>
          <div className="network-selector">
            <label htmlFor="network-selection">
              Research network
            </label>

            <select
              id="network-selection"
              value={networkId}
              onChange={event =>
                setSelectedId(event.target.value)
              }
            >
              {networks.map(network => (
                <option
                  key={network.network_id}
                  value={network.network_id}
                >
                  {network.network_id}
                </option>
              ))}
            </select>

            <button
              type="button"
              className="network-secondary-button"
              onClick={retry}
            >
              Refresh
            </button>
          </div>

          <div className="network-metric-grid">
            {METRICS.map(([key, label]) => (
              <article
                key={key}
                className="network-metric"
              >
                <span>{label}</span>

                <strong>
                  {overview.counts[key]}
                </strong>
              </article>
            ))}
          </div>

          {(mapState.status === 'loading' ||
            mapState.status === 'idle') && (
            <p
              role="status"
              className="network-message"
            >
              Loading spatial geometries...
            </p>
          )}

          {mapState.status === 'error' && (
            <div className="network-message">
              <p role="alert">
                {mapState.error}
              </p>

              <button
                type="button"
                className="network-secondary-button"
                onClick={mapState.retry}
              >
                Retry map
              </button>
            </div>
          )}

          {mapState.status === 'success' && (
            <NetworkExplorer
              key={networkId}
              map={mapState.map}
            />
          )}
        </>
      )}
    </div>
  )
}
