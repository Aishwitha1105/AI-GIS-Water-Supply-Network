import { useState } from 'react'
import { useAuth } from '../../hooks/useAuth.js'
import {
  buildRiskOverlay, transferOptions, findTransferConnection,
} from '../../features/network/networkVisualEvidence.js'
import {
  NetworkModeControls, NetworkEvidenceStatus, RiskControls, SelectedRisk,
  TransferControls,
} from '../../components/network/NetworkVisualControls.jsx'
import { useNetworkVisualEvidence } from '../../hooks/useNetworkVisualEvidence.js'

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


function NetworkExplorer({ map, networkId, role, request }) {
  const canRisk = ['admin', 'field_engineer'].includes(role)
  const canTransfer = ['admin', 'municipality_officer'].includes(role)
  const [mode, setMode] = useState(canRisk ? 'risk' : 'assets')
  const [date, setDate] = useState('')
  const [revision, setRevision] = useState(0)
  const [category, setCategory] = useState('all')
  const [transferKey, setTransferKey] = useState('')
  const evidence = useNetworkVisualEvidence(request, networkId, mode, date, revision)
  const snapshot = mode === 'risk' && evidence.status === 'success' ? evidence.data : null
  const risk = snapshot?.date ? buildRiskOverlay(map.layers.pipes.records, snapshot.rows) : null
  const transferData = mode === 'transfer' && evidence.status === 'success' ? evidence.data : null
  const transfers = transferData ? transferOptions(transferData) : []
  const activeTransfer = transfers.find(option => option.key === transferKey) ?? transfers[0]
  const connection = findTransferConnection(map.layers.interzone_connections.records, activeTransfer)
  const connectionStyles = connection ? new Map([[connection.connection_id, {
    color: activeTransfer.verified ? '#116aab' : '#bd7520',
    label: activeTransfer.verified ? 'Verified modeled transfer' : 'Unverified transfer candidate',
    width: 6, order: 10, dash: activeTransfer.verified ? undefined : '7 5',
  }]]) : null
  const [visibleLayers, setVisibleLayers] =
    useState(INITIAL_LAYERS)

  const [search, setSearch] = useState('')
  const [selection, setSelection] = useState(null)
  const [selectedZone, setSelectedZone] = useState('')

  const zoneLayers = filterNetworkLayers(map.layers, selectedZone)
  const shownPipes = risk && category !== 'all'
    ? zoneLayers.pipes.records.filter(pipe => risk.styles.get(pipe.pipe_id)?.category === category)
    : zoneLayers.pipes.records
  const filteredLayers = {
    ...zoneLayers,
    pipes: { ...zoneLayers.pipes, records: shownPipes, count: shownPipes.length },
  }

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
    setCategory('all')
  }

  function changeMode(nextMode) {
    resetFilters()
    setMode(nextMode)
  }

  function changeCategory(nextCategory) {
    setCategory(nextCategory)
    setSelection(null)
    setSearch('')
    setVisibleLayers(current => ({ ...current, pipes: true }))
  }

  function locatePipe(id) {
    resetFilters()
    const record = map.layers.pipes.records.find(pipe => pipe.pipe_id === id)
    if (record) setSelection({ layer: 'pipes', id, record })
  }

  function changeTransfer(key) {
    setTransferKey(key)
    resetFilters()
  }

  return (
    <>
      <NetworkModeControls mode={mode} onMode={changeMode}
        canRisk={canRisk} canTransfer={canTransfer}
        onRefresh={() => setRevision(value => value + 1)} />
      <NetworkEvidenceStatus state={evidence} />
      {snapshot && <RiskControls snapshot={snapshot} overlay={risk} category={category}
        onCategory={changeCategory} onDate={value => { setDate(value); resetFilters() }}
        onSelectPipe={locatePipe} />}
      {transferData && <TransferControls data={transferData} selected={activeTransfer}
        onSelect={changeTransfer} connection={connection} />}
      {connection && (!visibleLayers.interzone_connections ||
        !filteredLayers.interzone_connections.records.some(row => row.connection_id === connection.connection_id)) &&
        <p className="network-message">Selected connection is hidden by the current filters.
          <button type="button" className="network-secondary-button" onClick={resetFilters}>Show connection</button>
        </p>}
      <NetworkToolbar
        visibleLayers={visibleLayers}
        onToggleLayer={toggleLayer}
        search={search}
        onSearchChange={setSearch}
        zones={map.layers.zones.records}
        selectedZone={selectedZone}
        onZoneChange={changeZone}
        pipeRiskMode={Boolean(risk)}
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
          pipeStyles={risk?.styles ?? null}
          connectionStyles={connectionStyles}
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

      {risk && selectedAsset?.layer === 'pipes' &&
        <SelectedRisk row={risk.byId.get(selectedAsset.id)} pipeId={selectedAsset.id} date={snapshot.date} networkId={networkId}/>}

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
          Select a supply area to inspect its assets and connected infrastructure.
        </p>
      </section>
    </>
  )
}


export default function NetworkWorkspace() {
  const { user, request } = useAuth()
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
        <h2>Water Distribution Network</h2>
        <p>Explore infrastructure, inspect pipeline priorities and review inter-area connections.</p>
      </section>

      <div className="network-research-banner">
        Modeled network · local coordinates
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
              Network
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
              networkId={networkId}
              role={user?.role_code}
              request={request}
            />
          )}
        </>
      )}
    </div>
  )
}
