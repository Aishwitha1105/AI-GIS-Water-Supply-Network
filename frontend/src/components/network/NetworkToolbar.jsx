import {
  DISPLAY_LAYERS,
} from '../../features/network/networkConfig.js'

export default function NetworkToolbar({
  visibleLayers,
  onToggleLayer,
  search,
  onSearchChange,
  zones,
  selectedZone,
  onZoneChange,
  pipeRiskMode = false,
}) {
  return (
    <div className="network-toolbar">
      <div className="network-filter-row">
        <div className="network-search">
          <label htmlFor="network-asset-search">
            Find an asset
          </label>

          <input
            id="network-asset-search"
            type="search"
            placeholder="Enter asset identifier"
            value={search}
            onChange={event =>
              onSearchChange(event.target.value)
            }
            maxLength={128}
            autoComplete="off"
          />
        </div>

        <div className="network-zone-filter">
          <label htmlFor="network-zone-filter">
            Supply area
          </label>

          <select
            id="network-zone-filter"
            value={selectedZone}
            onChange={event =>
              onZoneChange(event.target.value)
            }
          >
            <option value="">
              All supply areas
            </option>

            {zones.map(zone => (
              <option
                key={zone.zone_id}
                value={zone.zone_id}
              >
                {zone.zone_name} ({zone.zone_id})
              </option>
            ))}
          </select>
        </div>
      </div>

      <fieldset className="network-layer-controls">
        <legend>Visible layers</legend>

        {DISPLAY_LAYERS.map(layer => (
          <label
            key={layer.id}
            className="network-layer-option"
          >
            <input
              type="checkbox"
              checked={visibleLayers[layer.id]}
              onChange={() =>
                onToggleLayer(layer.id)
              }
            />

            <span
              className="network-layer-color"
              style={{
                background: layer.id === 'pipes' && pipeRiskMode
                  ? 'linear-gradient(90deg,#26836a 25%,#c98b20 25% 50%,#7958b5 50% 75%,#d13d47 75%)'
                  : layer.color,
              }}
              aria-hidden="true"
            />

            {layer.id === 'pipes' && pipeRiskMode ? 'Pipelines (priority colors)' : layer.label}
          </label>
        ))}
      </fieldset>
    </div>
  )
}
