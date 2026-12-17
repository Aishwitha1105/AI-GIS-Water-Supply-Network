
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  filterNetworkLayers,
} from '../src/features/network/networkFiltering.js'

function layer(records) {
  return {
    count: records.length,
    geometry_source: null,
    records,
  }
}

function fixture() {
  return {
    zones: layer([
      { zone_id: 'A' },
      { zone_id: 'B' },
    ]),

    nodes: layer([
      { node_id: 'N1', zone_id: 'A' },
      { node_id: 'N2', zone_id: 'B' },
      { node_id: 'N3', zone_id: null },
    ]),

    pipes: layer([
      { pipe_id: 'P1', zone_id: 'A' },
      { pipe_id: 'P2', zone_id: 'B' },
      { pipe_id: 'P3', zone_id: null },
    ]),

    tanks: layer([
      { tank_id: 'T1', zone_id: 'A' },
      { tank_id: 'T2', zone_id: 'B' },
    ]),

    pumps: layer([
      {
        pump_id: 'PU1',
        start_node_id: 'N1',
        end_node_id: 'N2',
      },
      {
        pump_id: 'PU2',
        start_node_id: 'N2',
        end_node_id: 'N3',
      },
    ]),

    sources: layer([
      {
        source_id: 'S1',
        reservoir_id: 'N3',
        supply_node_id: 'N1',
      },
      {
        source_id: 'S2',
        reservoir_id: 'N2',
        supply_node_id: 'N3',
      },
    ]),

    interzone_connections: layer([
      {
        connection_id: 'P3',
        zone_a: 'A',
        zone_b: 'B',
      },
    ]),
  }
}

test('all areas preserve the original layers', () => {
  const layers = fixture()

  assert.equal(
    filterNetworkLayers(layers, ''),
    layers,
  )
})

test('filters supply areas by identifier', () => {
  const result = filterNetworkLayers(
    fixture(), 'A',
  )

  assert.equal(result.zones.count, 1)
  assert.equal(result.zones.records[0].zone_id, 'A')
})

test('filters nodes by assigned zone', () => {
  const result = filterNetworkLayers(
    fixture(), 'A',
  )

  assert.deepEqual(
    result.nodes.records.map(n => n.node_id),
    ['N1'],
  )
})

test('filters pipes by assigned zone', () => {
  const result = filterNetworkLayers(
    fixture(), 'A',
  )

  assert.deepEqual(
    result.pipes.records.map(p => p.pipe_id),
    ['P1'],
  )
})

test('filters tanks by assigned zone', () => {
  const result = filterNetworkLayers(
    fixture(), 'B',
  )

  assert.deepEqual(
    result.tanks.records.map(t => t.tank_id),
    ['T2'],
  )
})

test('includes pumps connected to selected nodes', () => {
  const result = filterNetworkLayers(
    fixture(), 'A',
  )

  assert.deepEqual(
    result.pumps.records.map(p => p.pump_id),
    ['PU1'],
  )
})

test('includes pumps connected at either endpoint', () => {
  const result = filterNetworkLayers(
    fixture(), 'B',
  )

  assert.deepEqual(
    result.pumps.records.map(p => p.pump_id),
    ['PU1', 'PU2'],
  )
})

test('includes sources by supply node', () => {
  const result = filterNetworkLayers(
    fixture(), 'A',
  )

  assert.deepEqual(
    result.sources.records.map(s => s.source_id),
    ['S1'],
  )
})

test('includes sources by reservoir node', () => {
  const result = filterNetworkLayers(
    fixture(), 'B',
  )

  assert.deepEqual(
    result.sources.records.map(s => s.source_id),
    ['S2'],
  )
})

test('includes inter-area links for either zone', () => {
  const layers = fixture()

  for (const zone of ['A', 'B']) {
    const result = filterNetworkLayers(
      layers, zone,
    )

    assert.equal(
      result.interzone_connections.count,
      1,
    )
  }
})

test('unknown zone produces empty layers', () => {
  const result = filterNetworkLayers(
    fixture(), 'UNKNOWN',
  )

  for (const item of Object.values(result)) {
    assert.equal(item.count, 0)
    assert.deepEqual(item.records, [])
  }
})

test('filtered counts match returned records', () => {
  const result = filterNetworkLayers(
    fixture(), 'A',
  )

  for (const item of Object.values(result)) {
    assert.equal(
      item.count,
      item.records.length,
    )
  }
})

test('preserves geometry source metadata', () => {
  const layers = fixture()
  layers.pipes.geometry_source = 'stored_pipe'

  const result = filterNetworkLayers(
    layers, 'A',
  )

  assert.equal(
    result.pipes.geometry_source,
    'stored_pipe',
  )
})

test('does not mutate the original inventory', () => {
  const layers = fixture()
  const original = structuredClone(layers)

  filterNetworkLayers(layers, 'A')
  filterNetworkLayers(layers, 'B')

  assert.deepEqual(layers, original)
})

test('empty network layers remain empty', () => {
  const layers = Object.fromEntries(
    Object.keys(fixture()).map(key => [
      key,
      layer([]),
    ]),
  )

  const result = filterNetworkLayers(
    layers, 'A',
  )

  assert.deepEqual(result, layers)
})
