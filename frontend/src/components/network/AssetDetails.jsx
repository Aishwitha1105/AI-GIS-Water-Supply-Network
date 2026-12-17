
const FIELD_LABELS = Object.freeze({
  pipe_id: 'Pipeline identifier',
  node_id: 'Node identifier',
  pump_id: 'Pump identifier',
  tank_id: 'Tank identifier',
  source_id: 'Source identifier',
  connection_id: 'Connection identifier',
  zone_id: 'Supply area',
  zone_a: 'Supply area A',
  zone_b: 'Supply area B',
  start_node_id: 'Start node',
  end_node_id: 'End node',
  reservoir_id: 'Reservoir',
  supply_node_id: 'Supply node',
  pipe_class: 'Pipeline class',
  node_type: 'Node type',
  length_m: 'Length (m)',
  diameter_m: 'Diameter (m)',
  elevation_m: 'Elevation (m)',
  roughness: 'Roughness coefficient',
  initial_status: 'Initial model status',
  population: 'Model population',
  base_demand_lps: 'Base demand (L/s)',
  base_speed: 'Base speed',
  base_head_m: 'Base head (m)',
  bottom_elevation_m: 'Bottom elevation (m)',
  minimum_level_m: 'Minimum level (m)',
  maximum_level_m: 'Maximum level (m)',
  initial_level_m: 'Initial level (m)',
  usable_capacity_m3: 'Usable capacity (m³)',
})

const ASSET_LABELS = Object.freeze({
  pipes: 'Pipeline',
  nodes: 'Network node',
  pumps: 'Pumping station',
  tanks: 'Storage tank',
  sources: 'Water source',
  interzone_connections: 'Inter-area connection',
})

function formatValue(value) {
  if (
    value === null ||
    value === undefined
  ) {
    return 'Not available'
  }

  if (typeof value === 'number') {
    return new Intl.NumberFormat('en-IN', {
      maximumFractionDigits: 4,
    }).format(value)
  }

  if (typeof value === 'boolean') {
    return value ? 'Yes' : 'No'
  }

  if (typeof value === 'string') {
    return value
  }

  return 'Not available'
}

export default function AssetDetails({
  asset,
  geometrySource,
  onClear,
}) {
  return (
    <section
      className="network-asset-panel"
      aria-label="Asset inspection"
    >
      <div className="network-section-heading">
        <h3>Asset inspection</h3>

        {asset && (
          <button
            type="button"
            className="network-secondary-button"
            onClick={onClear}
          >
            Clear
          </button>
        )}
      </div>

      {!asset ? (
        <p className="network-message">
          Select a pipeline, node, pump,
          tank or water source to inspect
          its stored attributes.
        </p>
      ) : (
        <>
          <div className="network-selected-asset">
            <span>
              {ASSET_LABELS[asset.layer]}
            </span>

            <strong>{asset.id}</strong>
          </div>

          <dl className="network-asset-details">
            {Object.entries(asset.record)
              .filter(([key]) =>
                Object.hasOwn(FIELD_LABELS, key),
              )
              .map(([key, value]) => (
                <div key={key}>
                  <dt>{FIELD_LABELS[key]}</dt>
                  <dd>{formatValue(value)}</dd>
                </div>
              ))}
          </dl>

          {geometrySource ===
            'derived_straight_connection' && (
            <p className="network-note">
              Pump geometry is a derived
              straight-line connection between
              its associated nodes.
            </p>
          )}

          <p className="network-note">
            Stored research-model attributes.
            Not live infrastructure measurements.
          </p>
        </>
      )}
    </section>
  )
}
