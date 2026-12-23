import {
  tableColorStripHeight,
  tableFieldHeight,
  tableHeaderHeight,
} from "../data/constants";

const TABLE_WIDTH = 220;
const LAYER_GAP_X = 130;
const NODE_GAP_Y = 64;
const PADDING = 48;

function estimateTableHeight(table) {
  const fieldCount = Array.isArray(table.fields) ? table.fields.length : 0;
  return fieldCount * (tableFieldHeight + 1) + tableHeaderHeight + tableColorStripHeight;
}

/**
 * Synchronous layered layout fallback used during import before async ELK refinement runs.
 */
export function arrangeTables(diagram) {
  const tables = diagram?.tables ?? [];
  if (tables.length === 0) return;

  const relationships = diagram?.relationships ?? diagram?.references ?? [];
  const tableByKey = new Map(tables.map((t) => [String(t.id), t]));
  const parents = new Map();
  const children = new Map();
  const degree = new Map();

  for (const t of tables) {
    const key = String(t.id);
    parents.set(key, new Set());
    children.set(key, new Set());
    degree.set(key, 0);
  }

  for (const rel of relationships) {
    const childKey = String(rel.startTableId);
    const parentKey = String(rel.endTableId);
    if (childKey === parentKey) continue;
    if (!tableByKey.has(childKey) || !tableByKey.has(parentKey)) continue;
    parents.get(childKey).add(parentKey);
    children.get(parentKey).add(childKey);
    degree.set(childKey, degree.get(childKey) + 1);
    degree.set(parentKey, degree.get(parentKey) + 1);
  }

  const connected = tables.filter((t) => (degree.get(String(t.id)) ?? 0) > 0);
  const isolated = tables.filter((t) => (degree.get(String(t.id)) ?? 0) === 0);

  // Assign layers with cycle-safe Kahn relaxation
  const layerOf = new Map();
  const inDegree = new Map();
  for (const t of connected) {
    const key = String(t.id);
    inDegree.set(key, parents.get(key).size);
    layerOf.set(key, 0);
  }

  const queue = [];
  for (const [key, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(key);
  }

  const visited = new Set();
  while (visited.size < connected.length) {
    if (queue.length === 0) {
      // Break cycle by picking unvisited node with smallest remaining inDegree
      let best = null;
      let bestDeg = Infinity;
      for (const t of connected) {
        const key = String(t.id);
        if (visited.has(key)) continue;
        const deg = inDegree.get(key) ?? 0;
        if (deg < bestDeg) {
          bestDeg = deg;
          best = key;
        }
      }
      if (!best) break;
      queue.push(best);
    }

    const current = queue.shift();
    if (visited.has(current)) continue;
    visited.add(current);

    const nextLayer = (layerOf.get(current) ?? 0) + 1;
    for (const childKey of children.get(current) ?? []) {
      if (visited.has(childKey)) continue;
      if (nextLayer > (layerOf.get(childKey) ?? 0)) {
        layerOf.set(childKey, nextLayer);
      }
      const rem = (inDegree.get(childKey) ?? 1) - 1;
      inDegree.set(childKey, rem);
      if (rem <= 0) queue.push(childKey);
    }
  }

  // Group into layer buckets
  const layers = new Map();
  for (const t of connected) {
    const key = String(t.id);
    const l = layerOf.get(key) ?? 0;
    if (!layers.has(l)) layers.set(l, []);
    layers.get(l).push(key);
  }

  const sortedLayerIndices = [...layers.keys()].sort((a, b) => a - b);

  // Simple barycenter sweep to reduce crossings
  for (let pass = 0; pass < 4; pass++) {
    for (let li = 1; li < sortedLayerIndices.length; li++) {
      const prevKeys = layers.get(sortedLayerIndices[li - 1]);
      const prevPos = new Map(prevKeys.map((k, idx) => [k, idx]));
      const currKeys = layers.get(sortedLayerIndices[li]);
      currKeys.sort((a, b) => {
        const avg = (k) => {
          const ps = [...(parents.get(k) ?? [])].filter((p) => prevPos.has(p));
          if (ps.length === 0) return Number.MAX_SAFE_INTEGER;
          return ps.reduce((acc, p) => acc + prevPos.get(p), 0) / ps.length;
        };
        return avg(a) - avg(b);
      });
    }
  }

  let maxBottomY = PADDING;
  for (const li of sortedLayerIndices) {
    const x = PADDING + li * (TABLE_WIDTH + LAYER_GAP_X);
    let y = PADDING;
    for (const key of layers.get(li)) {
      const table = tableByKey.get(key);
      table.x = Math.round(x);
      table.y = Math.round(y);
      y += estimateTableHeight(table) + NODE_GAP_Y;
    }
    maxBottomY = Math.max(maxBottomY, y);
  }

  // Pack isolated tables neatly below connected tables
  if (isolated.length > 0) {
    const cols = Math.max(1, Math.min(5, Math.ceil(Math.sqrt(isolated.length))));
    const startY = connected.length > 0 ? maxBottomY + 60 : PADDING;
    const colY = new Array(cols).fill(startY);
    const sortedIso = [...isolated].sort((a, b) =>
      String(a.name || "").localeCompare(String(b.name || "")),
    );
    for (const table of sortedIso) {
      let bestCol = 0;
      for (let c = 1; c < cols; c++) {
        if (colY[c] < colY[bestCol]) bestCol = c;
      }
      table.x = Math.round(PADDING + bestCol * (TABLE_WIDTH + 80));
      table.y = Math.round(colY[bestCol]);
      colY[bestCol] += estimateTableHeight(table) + 48;
    }
  }
}
