import {
  useId,
  useRef,
  useState,
} from 'react'
import './NetworkVisualControls.css'

import {
  getAssetIdentifier,
} from '../../features/network/networkValidation.js'

import {
  DISPLAY_LAYERS,
} from '../../features/network/networkConfig.js'

const WIDTH = 900
const HEIGHT = 600
const PADDING = 45

const DRAW_ORDER = [
  'pipes',
  'interzone_connections',
  'pumps',
  'nodes',
  'tanks',
  'sources',
]

const COLORS = Object.fromEntries(
  DISPLAY_LAYERS.map(layer => [
    layer.id,
    layer.color,
  ]),
)

const INITIAL_VIEW = {
  zoom: 1,
  x: 0,
  y: 0,
}

function getProjection(layers) {
  const positions = []

  for (const name of DRAW_ORDER) {
    for (const record of layers[name].records) {
      const geometry = record.geometry

      if (geometry.type === 'Point') {
        positions.push(geometry.coordinates)
      } else {
        for (const point of geometry.coordinates) {
          positions.push(point)
        }
      }
    }
  }

  if (positions.length === 0) {
    return null
  }

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  for (const [x, y] of positions) {
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }

  const extentX = Math.max(maxX - minX, 1)
  const extentY = Math.max(maxY - minY, 1)

  const scale = Math.min(
    (WIDTH - PADDING * 2) / extentX,
    (HEIGHT - PADDING * 2) / extentY,
  )

  const offsetX =
    (WIDTH - extentX * scale) / 2

  const offsetY =
    (HEIGHT - extentY * scale) / 2

  return ([x, y]) => [
    offsetX + (x - minX) * scale,
    HEIGHT - offsetY - (y - minY) * scale,
  ]
}

export default function NetworkMap({
  map,
  filteredLayers = map.layers,
  visibleLayers,
  selectedAsset,
  onSelectAsset,
  search,
  pipeStyles = null,
  connectionStyles = null,
}) {
  const [view, setView] =
    useState(INITIAL_VIEW)

  const svgRef = useRef(null)
  const dragRef = useRef(null)
  const gridId = useId()

  const project = getProjection(map.layers)

  const query = search.trim().toLowerCase()
  const drawOrder = connectionStyles ? DRAW_ORDER.filter(layer=>layer!=='interzone_connections').concat('interzone_connections') : pipeStyles ? ['interzone_connections', ...DRAW_ORDER.filter(layer=>layer!=='interzone_connections')] : DRAW_ORDER

  function zoomBy(factor) {
    setView(current => {
      const zoom = Math.min(
        8,
        Math.max(1, current.zoom * factor),
      )

      if (zoom === 1) {
        return INITIAL_VIEW
      }

      const ratio = zoom / current.zoom

      return {
        zoom,
        x: WIDTH / 2 -
          (WIDTH / 2 - current.x) * ratio,
        y: HEIGHT / 2 -
          (HEIGHT / 2 - current.y) * ratio,
      }
    })
  }

  function pointerPosition(event) {
    const svg = svgRef.current
    const matrix = svg?.getScreenCTM()

    if (!matrix) {
      return null
    }

    const point = svg.createSVGPoint()

    point.x = event.clientX
    point.y = event.clientY

    return point.matrixTransform(
      matrix.inverse(),
    )
  }

  function startPan(event) {
    if (
      event.button !== 0 ||
      event.target.closest('[data-network-asset]')
    ) {
      return
    }

    const point = pointerPosition(event)

    if (!point) {
      return
    }

    dragRef.current = {
      pointerId: event.pointerId,
      x: point.x,
      y: point.y,
      viewX: view.x,
      viewY: view.y,
    }

    event.currentTarget.setPointerCapture(
      event.pointerId,
    )
  }

  function movePan(event) {
    const drag = dragRef.current

    if (
      !drag ||
      drag.pointerId !== event.pointerId
    ) {
      return
    }

    const point = pointerPosition(event)

    if (!point) {
      return
    }

    setView(current => ({
      ...current,
      x: drag.viewX + point.x - drag.x,
      y: drag.viewY + point.y - drag.y,
    }))
  }

  function stopPan(event) {
    if (
      dragRef.current?.pointerId ===
      event.pointerId
    ) {
      dragRef.current = null
    }
  }

  function panBy(x, y) {
    setView(current => ({
      ...current,
      x: current.x + x,
      y: current.y + y,
    }))
  }

  function renderAsset(layer, record) {
    const id = getAssetIdentifier(
      layer,
      record,
    )

    const selected =
      selectedAsset?.layer === layer &&
      selectedAsset?.id === id

    const matches =
      selected || !query ||
      id.toLowerCase().includes(query) ||
      (layer === 'interzone_connections' && connectionStyles?.has(id))
    const appearance =
      layer === 'pipes' && pipeStyles
        ? pipeStyles.get(id) ?? {
            color: '#94a3b8',
            label: 'No assessment record',
            width: 2,
          }
        : layer === 'interzone_connections' ? connectionStyles?.get(id) ?? null : null

    const color =
      appearance?.color ??
      (selected ? '#102c46' : COLORS[layer])

    function select() {
      onSelectAsset({
        layer,
        id,
        record,
      })
    }

    const common = {
      'data-network-asset': '',
      role: 'button',
      tabIndex: matches ? 0 : -1,
           'aria-label': appearance
        ? `${layer}: ${id}, ${appearance.label}`
        : `${layer}: ${id}`,
      'aria-pressed': selected,
      opacity: matches ? 1 : 0.12,
      className: 'network-map-asset',
      onClick: select,
      onKeyDown: event => {
        if (
          event.key === 'Enter' ||
          event.key === ' '
        ) {
          event.preventDefault()
          select()
        }
      },
    }

    if (record.geometry.type === 'LineString') {
      const points = record.geometry.coordinates
        .map(project)
        .map(point => point.join(','))
        .join(' ')

      return (
        <g key={`${layer}:${id}`} {...common}>
          <title>{appearance ? `${id} — ${appearance.label}` : id}</title>

          <polyline
            points={points}
            fill="none"
            stroke="transparent"
            strokeWidth="12"
            vectorEffect="non-scaling-stroke"
          />

          {(selected || (layer === 'interzone_connections' && appearance)) &&
            <polyline points={points} fill="none" stroke="#fff"
              strokeWidth={(appearance?.width ?? 3) + 4} strokeLinejoin="round"
              strokeLinecap="round" vectorEffect="non-scaling-stroke" pointerEvents="none"/>}
          <polyline
            points={points}
            fill="none"
            stroke={color}
                       strokeWidth={
              selected
                ? (appearance ? Math.max(appearance.width + 1, 5) : 4)
                : appearance
                  ? appearance.width
                  : layer === 'pipes'
                    ? 1.6
                    : 2.8
            }
            strokeDasharray={
              appearance?.dash ?? (layer === 'pumps' ? '5 3' : undefined)
            }
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
            pointerEvents="none"
          />
        </g>
      )
    }

    const [x, y] = project(
      record.geometry.coordinates,
    )

    const radius =
      layer === 'nodes'
        ? 2.6
        : 7

    return (
      <g key={`${layer}:${id}`} {...common}>
        <title>
  {appearance
    ? `${id} — ${appearance.label}`
    : id}
</title>

        <circle
          cx={x}
          cy={y}
          r={Math.max(radius, 7) / view.zoom}
          fill="transparent"
        />

        {layer === 'nodes' ? (
          <circle
            cx={x}
            cy={y}
            r={radius / view.zoom}
            fill={selected ? color : '#ffffff'}
            stroke={color}
            strokeWidth={selected ? 2.5 : 1.3}
            vectorEffect="non-scaling-stroke"
          />
        ) : layer === 'sources' ? (
          <polygon points={[[x,y-radius/view.zoom],[x+radius/view.zoom,y],[x,y+radius/view.zoom],[x-radius/view.zoom,y]].map(point=>point.join(',')).join(' ')}
            fill={color} stroke="#fff" strokeWidth="1.5" vectorEffect="non-scaling-stroke"/>
        ) : (
          <rect
            x={x - radius / view.zoom}
            y={y - radius / view.zoom}
            width={radius * 2 / view.zoom}
            height={radius * 2 / view.zoom}
            rx={2 / view.zoom}
            fill={color}
            stroke="#ffffff"
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
          />
        )}
      </g>
    )
  }

  function focusAsset() {
    if (!selectedAsset || !project) return
    const geometry = selectedAsset.record.geometry
    const points = geometry.type === 'Point' ? [geometry.coordinates] : geometry.coordinates
    const projected = points.map(project)
    if (!projected.length) return
    const xs = projected.map(point => point[0])
    const ys = projected.map(point => point[1])
    const minX = Math.min(...xs), maxX = Math.max(...xs)
    const minY = Math.min(...ys), maxY = Math.max(...ys)
    const zoom = Math.max(1, Math.min(4, (WIDTH-100)/Math.max(1,maxX-minX), (HEIGHT-100)/Math.max(1,maxY-minY)))
    setView({zoom,x:WIDTH/2-(minX+maxX)*zoom/2,y:HEIGHT/2-(minY+maxY)*zoom/2})
  }

  function orderedRecords(layer) {
    const records = filteredLayers[layer].records
    const styles = layer === 'pipes' ? pipeStyles : layer === 'interzone_connections' ? connectionStyles : null
    if (!styles) return records
    return [...records].sort((a,b)=>
      (styles.get(getAssetIdentifier(layer,a))?.order ?? 0)-
      (styles.get(getAssetIdentifier(layer,b))?.order ?? 0))
  }

  if (!project) {
    return (
      <p className="network-message">
        No spatial assets are available
        for this network.
      </p>
    )
  }

  return (
    <section
      className="network-map-panel"
      aria-label="Network topology"
    >
      <div className="network-map-heading">
        <div>
          <h3>
  {connectionStyles ? 'Inter-area transfer connection' : pipeStyles
    ? 'Pipeline assessment map'
    : 'Network topology'}
</h3>
          <p>Local Cartesian coordinates · metres</p>
        </div>

        <span>
          {Math.round(view.zoom * 100)}%
        </span>
      </div>

      <div className="network-map-canvas">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          className="network-svg"
          role="group"
          aria-label="Interactive water distribution network"
          onPointerDown={startPan}
          onPointerMove={movePan}
          onPointerUp={stopPan}
          onPointerCancel={stopPan}
          onLostPointerCapture={stopPan}
        >
          <defs>
            <pattern
              id={gridId}
              width="30"
              height="30"
              patternUnits="userSpaceOnUse"
            >
              <path
                d="M30 0H0V30"
                fill="none"
                stroke="#a5bbc5"
                strokeWidth="0.6"
                opacity="0.35"
              />
            </pattern>
          </defs>

          <rect
            width={WIDTH}
            height={HEIGHT}
            fill={`url(#${gridId})`}
          />

          <g
            transform={
              `translate(${view.x} ${view.y}) scale(${view.zoom})`
            }
          >
            {drawOrder.map(layer =>
  visibleLayers[layer]
    ? orderedRecords(layer).map(
        record =>
          renderAsset(layer, record),
      )
    : null,
)}
          </g>
        </svg>

        <div className="network-map-controls">
          <button
            type="button"
            aria-label="Zoom in"
            disabled={view.zoom >= 8}
            onClick={() => zoomBy(1.25)}
          >
            +
          </button>

          <button
            type="button"
            aria-label="Zoom out"
            disabled={view.zoom <= 1}
            onClick={() => zoomBy(0.8)}
          >
            −
          </button>

          <button
            type="button"
            onClick={() => setView(INITIAL_VIEW)}
          >
            Fit
          </button>
        </div>
      </div>

      <div className="network-map-footer">
        <div className="nv-selected-asset-focus">
          <span>{selectedAsset ? 'Selected: ' + selectedAsset.id : 'Select an asset to inspect its details.'}</span>
          {selectedAsset && <button type="button" className="network-secondary-button" onClick={focusAsset}>Focus selected asset</button>}
        </div>

        <div
          className="network-pan-controls"
          aria-label="Pan network"
        >
          <button
            type="button"
            aria-label="Pan left"
            onClick={() => panBy(-60, 0)}
          >
            ←
          </button>

          <button
            type="button"
            aria-label="Pan right"
            onClick={() => panBy(60, 0)}
          >
            →
          </button>

          <button
            type="button"
            aria-label="Pan up"
            onClick={() => panBy(0, -60)}
          >
            ↑
          </button>

          <button
            type="button"
            aria-label="Pan down"
            onClick={() => panBy(0, 60)}
          >
            ↓
          </button>
        </div>
      </div>
    </section>
  )
}
