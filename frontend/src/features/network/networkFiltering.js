
export function filterNetworkLayers(layers, zoneId = '') {
  if (!zoneId) {
    return layers
  }

  const nodeIds = new Set(
    layers.nodes.records
      .filter(node => node.zone_id === zoneId)
      .map(node => node.node_id),
  )

  const predicates = {
    zones: record =>
      record.zone_id === zoneId,

    nodes: record =>
      record.zone_id === zoneId,

    pipes: record =>
      record.zone_id === zoneId,

    tanks: record =>
      record.zone_id === zoneId,

    pumps: record =>
      nodeIds.has(record.start_node_id) ||
      nodeIds.has(record.end_node_id),

    sources: record =>
      nodeIds.has(record.reservoir_id) ||
      nodeIds.has(record.supply_node_id),

    interzone_connections: record =>
      record.zone_a === zoneId ||
      record.zone_b === zoneId,
  }

  return Object.fromEntries(
    Object.entries(layers).map(([key, layer]) => {
      const predicate = predicates[key]

      const records = predicate
        ? layer.records.filter(predicate)
        : []

      return [
        key,
        {
          ...layer,
          count: records.length,
          records,
        },
      ]
    }),
  )
}
