import ELK from "elkjs/lib/elk.bundled.js";
import { getTableHeight } from "./utils";

const DEFAULT_TABLE_WIDTH = 220;
const PADDING = 48;
const ISOLATED_GAP_X = 80;
const ISOLATED_GAP_Y = 48;

const elk = new ELK();

function rectsOverlap(a, b, gap = 16) {
  return !(
    a.x + a.width + gap <= b.x ||
    b.x + b.width + gap <= a.x ||
    a.y + a.height + gap <= b.y ||
    b.y + b.height + gap <= a.y
  );
}

function packIsolatedTables(tables, heightByKey, tableWidth, startX, startY) {
  if (tables.length === 0) return new Map();

  const cols = Math.max(1, Math.min(5, Math.ceil(Math.sqrt(tables.length))));
  const columnY = new Array(cols).fill(startY);
  const positions = new Map();

  const sorted = [...tables].sort((a, b) =>
    String(a.name || "").localeCompare(String(b.name || "")),
  );

  for (const table of sorted) {
    const key = String(table.id);
    const height = heightByKey.get(key) ?? 160;
    // Place in the shortest column for a balanced masonry grid
    let bestCol = 0;
    for (let c = 1; c < cols; c++) {
      if (columnY[c] < columnY[bestCol]) bestCol = c;
    }
    const x = Math.round(startX + bestCol * (tableWidth + ISOLATED_GAP_X));
    const y = Math.round(columnY[bestCol]);
    positions.set(key, { x, y });
    columnY[bestCol] = y + height + ISOLATED_GAP_Y;
  }

  return positions;
}

function resolveAnyOverlaps(movableTables, fixedRects, heightByKey, tableWidth, positions) {
  const placed = [...fixedRects];
  const sorted = [...movableTables].sort((a, b) => {
    const pa = positions.get(String(a.id)) ?? { x: a.x, y: a.y };
    const pb = positions.get(String(b.id)) ?? { x: b.x, y: b.y };
    if (pa.x !== pb.x) return pa.x - pb.x;
    return pa.y - pb.y;
  });

  for (const table of sorted) {
    const key = String(table.id);
    const height = heightByKey.get(key) ?? 160;
    const pos = positions.get(key) ?? { x: table.x, y: table.y };
    const rect = { x: Math.round(pos.x), y: Math.round(pos.y), width: tableWidth, height };

    let attempts = 0;
    while (attempts < 100) {
      const hit = placed.find((other) => rectsOverlap(rect, other, 24));
      if (!hit) break;
      rect.y = Math.round(hit.y + hit.height + 40);
      attempts += 1;
    }
    positions.set(key, { x: rect.x, y: rect.y });
    placed.push(rect);
  }
}

export async function computeAutoLayout({
  tables = [],
  relationships = [],
  tableWidth = DEFAULT_TABLE_WIDTH,
  showComments = false,
  direction = "RIGHT",
  respectLocked = true,
} = {}) {
  const visibleTables = tables.filter((t) => !t.hidden);
  const movableTables = respectLocked
    ? visibleTables.filter((t) => !t.locked)
    : visibleTables;
  const fixedTables = respectLocked
    ? visibleTables.filter((t) => t.locked)
    : [];

  const positionsById = new Map();
  if (movableTables.length === 0) {
    return { positionsById, laidOutTables: tables };
  }

  const heightByKey = new Map();
  for (const table of visibleTables) {
    heightByKey.set(
      String(table.id),
      Math.max(96, Math.round(getTableHeight(table, tableWidth, showComments, relationships))),
    );
  }

  const movableKeySet = new Set(movableTables.map((t) => String(t.id)));
  const visibleKeySet = new Set(visibleTables.map((t) => String(t.id)));

  // Determine degree across all visible tables (excluding self-loops)
  const degree = new Map();
  for (const key of movableKeySet) degree.set(key, 0);

  const validEdges = [];
  const seenEdgeKeys = new Set();
  for (const rel of relationships) {
    const startKey = String(rel.startTableId);
    const endKey = String(rel.endTableId);
    if (startKey === endKey) continue;
    if (!visibleKeySet.has(startKey) || !visibleKeySet.has(endKey)) continue;
    if (degree.has(startKey)) degree.set(startKey, degree.get(startKey) + 1);
    if (degree.has(endKey)) degree.set(endKey, degree.get(endKey) + 1);

    if (movableKeySet.has(startKey) && movableKeySet.has(endKey)) {
      // Direct edge parent (referenced) -> child (referencing)
      const pairKey = `${endKey}->${startKey}`;
      if (!seenEdgeKeys.has(pairKey)) {
        seenEdgeKeys.add(pairKey);
        validEdges.push({
          id: `e_${rel.id ?? pairKey}_${validEdges.length}`,
          sources: [endKey],
          targets: [startKey],
        });
      }
    }
  }

  const connectedTables = movableTables.filter((t) => (degree.get(String(t.id)) ?? 0) > 0);
  const isolatedTables = movableTables.filter((t) => (degree.get(String(t.id)) ?? 0) === 0);

  const rawPositions = new Map();
  let maxBottomY = PADDING;

  if (connectedTables.length > 0) {
    const connectedKeySet = new Set(connectedTables.map((t) => String(t.id)));
    const elkEdges = validEdges.filter(
      (e) => connectedKeySet.has(e.sources[0]) && connectedKeySet.has(e.targets[0]),
    );

    const elkDirection = direction === "DOWN" ? "DOWN" : "RIGHT";
    const graph = {
      id: "root",
      layoutOptions: {
        "elk.algorithm": "layered",
        "elk.direction": elkDirection,
        "elk.edgeRouting": "ORTHOGONAL",
        "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
        "elk.layered.thoroughness": "100",
        "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
        "elk.layered.layering.strategy": "NETWORK_SIMPLEX",
        "elk.layered.cycleBreaking.strategy": "GREEDY",
        "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
        "elk.separateConnectedComponents": "true",
        "elk.spacing.componentComponent": "110",
        "elk.spacing.nodeNode": "64",
        "elk.layered.spacing.nodeNodeBetweenLayers": "130",
        "elk.layered.spacing.edgeNodeBetweenLayers": "36",
        "elk.layered.spacing.edgeEdgeBetweenLayers": "20",
        "elk.padding": `[top=${PADDING},left=${PADDING},bottom=${PADDING},right=${PADDING}]`,
      },
      children: connectedTables.map((table) => ({
        id: String(table.id),
        width: tableWidth,
        height: heightByKey.get(String(table.id)) ?? 160,
      })),
      edges: elkEdges,
    };

    const layoutResult = await elk.layout(graph);
    let minX = Infinity;
    let minY = Infinity;
    for (const child of layoutResult.children ?? []) {
      minX = Math.min(minX, child.x ?? 0);
      minY = Math.min(minY, child.y ?? 0);
    }
    const offsetX = Number.isFinite(minX) ? PADDING - minX : 0;
    const offsetY = Number.isFinite(minY) ? PADDING - minY : 0;

    for (const child of layoutResult.children ?? []) {
      const x = Math.round((child.x ?? 0) + offsetX);
      const y = Math.round((child.y ?? 0) + offsetY);
      const h = heightByKey.get(child.id) ?? 160;
      rawPositions.set(child.id, { x, y });
      maxBottomY = Math.max(maxBottomY, y + h);
    }
  }

  const isolatedStartY = connectedTables.length > 0 ? maxBottomY + 110 : PADDING;
  const isolatedPositions = packIsolatedTables(
    isolatedTables,
    heightByKey,
    tableWidth,
    PADDING,
    isolatedStartY,
  );
  for (const [key, pos] of isolatedPositions.entries()) {
    rawPositions.set(key, pos);
  }

  const fixedRects = fixedTables.map((t) => ({
    x: t.x,
    y: t.y,
    width: tableWidth,
    height: heightByKey.get(String(t.id)) ?? 160,
  }));

  resolveAnyOverlaps(movableTables, fixedRects, heightByKey, tableWidth, rawPositions);

  for (const table of movableTables) {
    const pos = rawPositions.get(String(table.id));
    if (pos) {
      positionsById.set(table.id, pos);
    }
  }

  const laidOutTables = tables.map((table) => {
    const pos = rawPositions.get(String(table.id));
    if (!pos || !movableKeySet.has(String(table.id))) return table;
    return { ...table, x: pos.x, y: pos.y };
  });

  return { positionsById, laidOutTables };
}

export function getTablesBoundingBox(
  tables,
  relationships = [],
  tableWidth = DEFAULT_TABLE_WIDTH,
  showComments = false,
) {
  const visible = tables.filter((t) => !t.hidden);
  if (visible.length === 0) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const table of visible) {
    const h = getTableHeight(table, tableWidth, showComments, relationships);
    minX = Math.min(minX, table.x);
    minY = Math.min(minY, table.y);
    maxX = Math.max(maxX, table.x + tableWidth);
    maxY = Math.max(maxY, table.y + h);
  }

  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
  };
}
