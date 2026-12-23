import ELK from "elkjs/lib/elk.bundled.js";

const DEFAULT_TABLE_WIDTH = 220;
const PADDING = 64;
const COL_GAP = 120;
const ROW_GAP = 56;
const CLUSTER_GAP = 150;
const MAX_CLUSTER_SIZE = 18;
const AUDIT_COL_PATTERN =
  /^(created|updated|deleted|modified|approved|assigned|verified|closed|archived|author)_(by|user_id|id)$/i;

const elk = new ELK();

export function estimateTableHeight(table) {
  const fields = Array.isArray(table?.fields) ? table.fields : [];
  return 57 + fields.length * 37;
}

function tablePrefix(name) {
  const parts = String(name || "")
    .toLowerCase()
    .split("_")
    .filter(Boolean);
  if (parts.length < 2) return "";
  return parts[0].length >= 2 ? parts[0] : "";
}

function rectsOverlap(a, b, gap = 24) {
  return !(
    a.x + a.width + gap <= b.x ||
    b.x + b.width + gap <= a.x ||
    a.y + a.height + gap <= b.y ||
    b.y + b.height + gap <= a.y
  );
}

function packGrid(tableKeys, heightByKey, tableWidth, { colGap = 80, rowGap = 48, minCols = 2, maxCols = 5 } = {}) {
  const positions = new Map();
  if (tableKeys.length === 0) return { positions, width: 0, height: 0 };

  const cols = Math.max(
    minCols,
    Math.min(maxCols, Math.ceil(Math.sqrt(tableKeys.length * 1.4))),
  );
  const actualCols = Math.min(cols, tableKeys.length);
  const colY = new Array(actualCols).fill(0);

  for (const key of tableKeys) {
    const h = heightByKey.get(key) ?? 160;
    let bestCol = 0;
    for (let c = 1; c < actualCols; c++) {
      if (colY[c] < colY[bestCol]) bestCol = c;
    }
    positions.set(key, {
      x: Math.round(bestCol * (tableWidth + colGap)),
      y: Math.round(colY[bestCol]),
    });
    colY[bestCol] += h + rowGap;
  }

  const width = actualCols * tableWidth + Math.max(0, actualCols - 1) * colGap;
  const height = Math.max(...colY) - rowGap;
  return { positions, width, height: Math.max(0, height) };
}

/**
 * Snap continuous 2D coordinates (from ELK stress) into clean DrawSQL-style
 * aligned vertical columns with zero overlaps and balanced vertical centering.
 */
function snapToBalancedColumns(tableKeys, elkCoords, heightByKey, tableWidth) {
  const positions = new Map();
  const n = tableKeys.length;
  if (n === 0) return { positions, width: 0, height: 0 };
  if (n === 1) {
    const k = tableKeys[0];
    positions.set(k, { x: 0, y: 0 });
    return { positions, width: tableWidth, height: heightByKey.get(k) ?? 160 };
  }

  const cols = Math.max(2, Math.min(4, Math.ceil(Math.sqrt(n * 1.35))));
  const sortedByX = [...tableKeys].sort((a, b) => {
    const ca = elkCoords.get(a) ?? { x: 0, y: 0 };
    const cb = elkCoords.get(b) ?? { x: 0, y: 0 };
    return ca.x - cb.x || ca.y - cb.y;
  });

  // Partition sorted tables into `cols` contiguous slices balancing height
  const totalHeight = sortedByX.reduce(
    (sum, k) => sum + (heightByKey.get(k) ?? 160) + ROW_GAP,
    0,
  );
  const targetColHeight = totalHeight / cols;

  const buckets = Array.from({ length: cols }, () => []);
  let currentCol = 0;
  let currentColHeight = 0;

  for (let i = 0; i < sortedByX.length; i++) {
    const k = sortedByX[i];
    const h = (heightByKey.get(k) ?? 160) + ROW_GAP;
    const remainingNodes = sortedByX.length - i;
    const remainingCols = cols - currentCol;
    if (
      currentCol < cols - 1 &&
      buckets[currentCol].length > 0 &&
      (currentColHeight + h * 0.55 > targetColHeight || remainingNodes <= remainingCols - 1)
    ) {
      currentCol += 1;
      currentColHeight = 0;
    }
    buckets[currentCol].push(k);
    currentColHeight += h;
  }

  const nonEmptyBuckets = buckets.filter((b) => b.length > 0);
  const colHeights = nonEmptyBuckets.map((bucket) => {
    // Inside each column, sort vertically by ELK y coordinate
    bucket.sort((a, b) => {
      const ca = elkCoords.get(a) ?? { x: 0, y: 0 };
      const cb = elkCoords.get(b) ?? { x: 0, y: 0 };
      return ca.y - cb.y;
    });
    return (
      bucket.reduce((sum, k) => sum + (heightByKey.get(k) ?? 160) + ROW_GAP, 0) -
      ROW_GAP
    );
  });

  const maxColHeight = Math.max(...colHeights, 0);
  for (let c = 0; c < nonEmptyBuckets.length; c++) {
    const bucket = nonEmptyBuckets[c];
    const x = Math.round(c * (tableWidth + COL_GAP));
    let y = Math.round((maxColHeight - colHeights[c]) / 2);
    for (const k of bucket) {
      positions.set(k, { x, y });
      y += Math.round((heightByKey.get(k) ?? 160) + ROW_GAP);
    }
  }

  const width =
    nonEmptyBuckets.length * tableWidth +
    Math.max(0, nonEmptyBuckets.length - 1) * COL_GAP;
  return { positions, width, height: Math.max(0, Math.round(maxColHeight)) };
}

function detectSuperHubs(tableKeys, edges, relationships, tableByKey) {
  const inDegree = new Map();
  for (const k of tableKeys) inDegree.set(k, 0);
  for (const e of edges) {
    if (inDegree.has(e.parent)) {
      inDegree.set(e.parent, inDegree.get(e.parent) + 1);
    }
  }

  const connectedCount = tableKeys.filter((k) =>
    edges.some((e) => e.child === k || e.parent === k),
  ).length;
  const threshold = Math.max(12, Math.floor(connectedCount * 0.18));

  const hubs = new Set();
  for (const [k, deg] of inDegree.entries()) {
    if (deg >= threshold) hubs.add(k);
  }

  // Filter business vs audit edges
  const businessEdges = [];
  for (const e of edges) {
    if (hubs.has(e.parent) || hubs.has(e.child)) continue;
    businessEdges.push(e);
  }

  // Identify edges referencing super-hubs via audit columns just for metadata
  const hubRefCounts = new Map();
  for (const rel of relationships) {
    const p = String(rel.endTableId);
    const c = String(rel.startTableId);
    if (!hubs.has(p) || c === p) continue;
    const childTable = tableByKey.get(c);
    const field = childTable?.fields?.find(
      (f) => String(f.id) === String(rel.startFieldId),
    );
    const isAudit = field && AUDIT_COL_PATTERN.test(String(field.name || ""));
    const weight = isAudit ? 0.3 : 1.0;
    hubRefCounts.set(c, (hubRefCounts.get(c) ?? 0) + weight);
  }

  return { hubs, businessEdges, hubRefCounts };
}

function splitOversizedCluster(keys, businessEdges, tableByKey) {
  if (keys.length <= MAX_CLUSTER_SIZE) return [keys];
  const keySet = new Set(keys);

  // First try splitting by table prefix
  const byPrefix = new Map();
  for (const k of keys) {
    const p = tablePrefix(tableByKey.get(k)?.name) || "_other";
    if (!byPrefix.has(p)) byPrefix.set(p, []);
    byPrefix.get(p).push(k);
  }

  const subClusters = [];
  const leftovers = [];

  for (const [, group] of [...byPrefix.entries()].sort((a, b) => b[1].length - a[1].length)) {
    if (group.length >= 3 && group.length <= MAX_CLUSTER_SIZE) {
      subClusters.push(group);
    } else if (group.length > MAX_CLUSTER_SIZE) {
      // Split large prefix group into balanced BFS chunks
      const adj = new Map(group.map((k) => [k, []]));
      for (const e of businessEdges) {
        if (adj.has(e.child) && adj.has(e.parent)) {
          adj.get(e.child).push(e.parent);
          adj.get(e.parent).push(e.child);
        }
      }
      const visited = new Set();
      for (const start of group) {
        if (visited.has(start)) continue;
        const chunk = [];
        const q = [start];
        visited.add(start);
        while (q.length > 0 && chunk.length < 14) {
          const u = q.shift();
          chunk.push(u);
          for (const v of adj.get(u) || []) {
            if (!visited.has(v)) {
              visited.add(v);
              q.push(v);
            }
          }
        }
        subClusters.push(chunk);
      }
    } else {
      leftovers.push(...group);
    }
  }

  if (leftovers.length > 0) {
    // Chunk leftovers using connectivity BFS up to 14 tables each
    const adj = new Map(leftovers.map((k) => [k, []]));
    for (const e of businessEdges) {
      if (adj.has(e.child) && adj.has(e.parent) && keySet.has(e.child)) {
        adj.get(e.child).push(e.parent);
        adj.get(e.parent).push(e.child);
      }
    }
    const visited = new Set();
    for (const start of leftovers) {
      if (visited.has(start)) continue;
      const chunk = [];
      const q = [start];
      visited.add(start);
      while (q.length > 0 && chunk.length < 14) {
        const u = q.shift();
        chunk.push(u);
        for (const v of adj.get(u) || []) {
          if (!visited.has(v)) {
            visited.add(v);
            q.push(v);
          }
        }
      }
      if (chunk.length <= 2 && subClusters.length > 0) {
        const smallest = subClusters.reduce((best, cur) =>
          cur.length < best.length ? cur : best,
        );
        if (smallest.length + chunk.length <= MAX_CLUSTER_SIZE) {
          smallest.push(...chunk);
          continue;
        }
      }
      subClusters.push(chunk);
    }
  }

  return subClusters.filter((g) => g.length > 0);
}

function buildDomainClusters(nonHubKeys, businessEdges, tableByKey) {
  const nonHubSet = new Set(nonHubKeys);
  const adj = new Map(nonHubKeys.map((k) => [k, new Map()]));

  const addWeight = (a, b, w) => {
    if (a === b || !adj.has(a) || !adj.has(b)) return;
    adj.get(a).set(b, (adj.get(a).get(b) ?? 0) + w);
    adj.get(b).set(a, (adj.get(b).get(a) ?? 0) + w);
  };

  // Business FK affinity (strong)
  for (const e of businessEdges) {
    if (nonHubSet.has(e.child) && nonHubSet.has(e.parent)) {
      addWeight(e.child, e.parent, 4.0);
    }
  }

  // Prefix affinity for connected tables + grouping isolated tables
  const prefixGroups = new Map();
  for (const k of nonHubKeys) {
    const p = tablePrefix(tableByKey.get(k)?.name);
    if (!p) continue;
    if (!prefixGroups.has(p)) prefixGroups.set(p, []);
    prefixGroups.get(p).push(k);
  }

  const hasBusinessEdge = new Set();
  for (const e of businessEdges) {
    hasBusinessEdge.add(e.child);
    hasBusinessEdge.add(e.parent);
  }

  const connectedKeys = nonHubKeys.filter((k) => hasBusinessEdge.has(k));
  const isolatedKeys = nonHubKeys.filter((k) => !hasBusinessEdge.has(k));

  for (const [, group] of prefixGroups.entries()) {
    if (group.length < 2 || group.length > 20) continue;
    const connectedInGroup = group.filter((k) => hasBusinessEdge.has(k));
    for (let i = 0; i < connectedInGroup.length; i++) {
      for (let j = i + 1; j < connectedInGroup.length; j++) {
        addWeight(connectedInGroup[i], connectedInGroup[j], 1.5);
      }
    }
  }

  // Deterministic Weighted Label Propagation on connected tables
  const labels = new Map(connectedKeys.map((k) => [k, k]));
  const sortedConnected = [...connectedKeys].sort((a, b) =>
    String(tableByKey.get(a)?.name || "").localeCompare(
      String(tableByKey.get(b)?.name || ""),
    ),
  );

  for (let iter = 0; iter < 15; iter++) {
    let changed = false;
    for (const k of sortedConnected) {
      const neighbors = adj.get(k);
      if (!neighbors || neighbors.size === 0) continue;
      const weights = new Map();
      for (const [nb, w] of neighbors.entries()) {
        const lbl = labels.get(nb);
        if (!lbl) continue;
        weights.set(lbl, (weights.get(lbl) ?? 0) + w);
      }
      if (weights.size === 0) continue;
      let bestLabel = labels.get(k);
      let bestWeight = weights.get(bestLabel) ?? 0;
      for (const [lbl, w] of [...weights.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        if (w > bestWeight + 1e-6) {
          bestWeight = w;
          bestLabel = lbl;
        }
      }
      if (bestLabel !== labels.get(k)) {
        labels.set(k, bestLabel);
        changed = true;
      }
    }
    if (!changed) break;
  }

  const rawClusters = new Map();
  for (const k of sortedConnected) {
    const lbl = labels.get(k);
    if (!rawClusters.has(lbl)) rawClusters.set(lbl, []);
    rawClusters.get(lbl).push(k);
  }

  const domainClusters = [];
  for (const group of rawClusters.values()) {
    const split = splitOversizedCluster(group, businessEdges, tableByKey);
    for (const sub of split) {
      domainClusters.push({ keys: sub, kind: "domain" });
    }
  }

  // Group isolated tables by prefix, remaining singletons into compact misc batches
  const isoByPrefix = new Map();
  const isoSingletons = [];
  for (const k of isolatedKeys.sort((a, b) =>
    String(tableByKey.get(a)?.name || "").localeCompare(
      String(tableByKey.get(b)?.name || ""),
    ),
  )) {
    const p = tablePrefix(tableByKey.get(k)?.name);
    if (p) {
      if (!isoByPrefix.has(p)) isoByPrefix.set(p, []);
      isoByPrefix.get(p).push(k);
    } else {
      isoSingletons.push(k);
    }
  }

  const isolatedClusters = [];
  for (const [, group] of [...isoByPrefix.entries()].sort((a, b) => b[1].length - a[1].length)) {
    if (group.length >= 2) {
      for (let i = 0; i < group.length; i += 12) {
        isolatedClusters.push({ keys: group.slice(i, i + 12), kind: "isolated" });
      }
    } else {
      isoSingletons.push(group[0]);
    }
  }

  if (isoSingletons.length > 0) {
    isoSingletons.sort((a, b) =>
      String(tableByKey.get(a)?.name || "").localeCompare(
        String(tableByKey.get(b)?.name || ""),
      ),
    );
    for (let i = 0; i < isoSingletons.length; i += 12) {
      isolatedClusters.push({
        keys: isoSingletons.slice(i, i + 12),
        kind: "isolated",
      });
    }
  }

  return { domainClusters, isolatedClusters };
}

function packClusters2D(laidOutClusters) {
  if (laidOutClusters.length === 0) return { width: 0, height: 0, offsets: new Map() };

  // Target wide ~1.55:1 aspect ratio without artificial width cap
  const totalArea = laidOutClusters.reduce(
    (sum, c) => sum + (c.width + CLUSTER_GAP) * (c.height + CLUSTER_GAP),
    0,
  );
  const maxClusterWidth = Math.max(...laidOutClusters.map((c) => c.width), 0);
  const targetWidth = Math.max(maxClusterWidth, Math.sqrt(totalArea * 1.65));

  // Skyline packing: place each cluster at the lowest available horizontal slot within targetWidth
  const offsets = new Map();
  const skyline = [{ x: PADDING, width: Math.ceil(targetWidth), y: PADDING }];
  let maxX = PADDING;
  let maxY = PADDING;

  const findSlot = (cw) => {
    let bestY = Infinity;
    let bestX = PADDING;
    for (let i = 0; i < skyline.length; i++) {
      const startX = skyline[i].x;
      if (startX + cw > PADDING + targetWidth + 1) continue;
      let spanEnd = startX + cw;
      let peakY = skyline[i].y;
      let j = i;
      while (j < skyline.length && skyline[j].x < spanEnd) {
        if (skyline[j].y > peakY) peakY = skyline[j].y;
        j += 1;
      }
      if (peakY < bestY || (peakY === bestY && startX < bestX)) {
        bestY = peakY;
        bestX = startX;
      }
    }
    return { x: bestX, y: Number.isFinite(bestY) ? bestY : maxY + CLUSTER_GAP };
  };

  const updateSkyline = (sx, cw, newBottom) => {
    const ex = sx + cw;
    const next = [];
    for (const seg of skyline) {
      const segEnd = seg.x + seg.width;
      if (segEnd <= sx || seg.x >= ex) {
        next.push(seg);
        continue;
      }
      if (seg.x < sx) {
        next.push({ x: seg.x, width: sx - seg.x, y: seg.y });
      }
      if (segEnd > ex) {
        next.push({ x: ex, width: segEnd - ex, y: seg.y });
      }
    }
    next.push({ x: sx, width: cw, y: newBottom });
    next.sort((a, b) => a.x - b.x);
    skyline.length = 0;
    for (const seg of next) {
      const last = skyline[skyline.length - 1];
      if (last && last.y === seg.y && last.x + last.width === seg.x) {
        last.width += seg.width;
      } else {
        skyline.push(seg);
      }
    }
  };

  for (const cluster of laidOutClusters) {
    const slotW = Math.ceil(cluster.width + CLUSTER_GAP);
    const slot = findSlot(Math.min(slotW, Math.ceil(targetWidth)));
    offsets.set(cluster.id, { x: Math.round(slot.x), y: Math.round(slot.y) });
    updateSkyline(slot.x, Math.min(slotW, Math.ceil(targetWidth)), slot.y + cluster.height + CLUSTER_GAP);
    maxX = Math.max(maxX, slot.x + cluster.width);
    maxY = Math.max(maxY, slot.y + cluster.height);
  }

  return {
    offsets,
    width: Math.max(0, maxX - PADDING),
    height: Math.max(0, maxY - PADDING),
  };
}

function resolveFixedOverlaps(movableKeys, fixedRects, heightByKey, tableWidth, positions) {
  if (fixedRects.length === 0) return;
  const placed = [...fixedRects];
  for (const k of movableKeys) {
    const pos = positions.get(k);
    if (!pos) continue;
    const h = heightByKey.get(k) ?? 160;
    const rect = { x: pos.x, y: pos.y, width: tableWidth, height: h };
    let guard = 0;
    while (guard < 100) {
      const hit = placed.find((r) => rectsOverlap(rect, r, 24));
      if (!hit) break;
      rect.y = Math.round(hit.y + hit.height + 40);
      guard += 1;
    }
    positions.set(k, { x: rect.x, y: rect.y });
    placed.push(rect);
  }
}

export async function computeLayoutCore({
  tables = [],
  relationships = [],
  heightsById = null,
  tableWidth = DEFAULT_TABLE_WIDTH,
  mode = "SMART_2D",
  respectLocked = true,
  onProgress = null,
} = {}) {
  const report = (percent, stage) => {
    if (typeof onProgress === "function") {
      onProgress({ percent: Math.round(percent), stage });
    }
  };

  const visibleTables = tables.filter((t) => !t.hidden);
  const movableTables = respectLocked
    ? visibleTables.filter((t) => !t.locked)
    : visibleTables;
  const fixedTables = respectLocked ? visibleTables.filter((t) => t.locked) : [];

  if (movableTables.length === 0) {
    report(100, "Done");
    return {
      positions: {},
      stats: { clusterCount: 0, hubCount: 0, width: 0, height: 0 },
    };
  }

  report(8, "Analyzing schema & detecting hubs...");

  const tableByKey = new Map();
  const heightByKey = new Map();
  for (const t of visibleTables) {
    const key = String(t.id);
    tableByKey.set(key, t);
    const provided = heightsById?.[key];
    heightByKey.set(
      key,
      Math.max(
        96,
        Math.round(Number.isFinite(provided) ? provided : estimateTableHeight(t)),
      ),
    );
  }

  const movableKeys = movableTables.map((t) => String(t.id));
  const movableSet = new Set(movableKeys);

  // Deduplicated undirected/directed edges among movable tables
  const allEdges = [];
  const seenPairs = new Set();
  for (const rel of relationships) {
    const child = String(rel.startTableId);
    const parent = String(rel.endTableId);
    if (child === parent) continue;
    if (!movableSet.has(child) || !movableSet.has(parent)) continue;
    const pk = `${parent}->${child}`;
    if (!seenPairs.has(pk)) {
      seenPairs.add(pk);
      allEdges.push({ id: `e_${allEdges.length}`, parent, child });
    }
  }

  const { hubs, businessEdges } = detectSuperHubs(
    movableKeys,
    allEdges,
    relationships,
    tableByKey,
  );
  const nonHubKeys = movableKeys.filter((k) => !hubs.has(k));

  const positions = new Map();
  let stats = { clusterCount: 1, hubCount: hubs.size, width: 0, height: 0 };

  if (mode === "RIGHT" || mode === "DOWN") {
    report(30, "Running hierarchical ELK layout...");
    const elkDirection = mode === "DOWN" ? "DOWN" : "RIGHT";
    const connectedNonHub = nonHubKeys.filter((k) =>
      businessEdges.some((e) => e.child === k || e.parent === k),
    );
    const isolatedNonHub = nonHubKeys.filter(
      (k) => !businessEdges.some((e) => e.child === k || e.parent === k),
    );

    let maxBottomY = PADDING;
    if (connectedNonHub.length > 0) {
      const cSet = new Set(connectedNonHub);
      const elkEdges = businessEdges
        .filter((e) => cSet.has(e.parent) && cSet.has(e.child))
        .map((e, i) => ({ id: `le_${i}`, sources: [e.parent], targets: [e.child] }));

      const res = await elk.layout({
        id: "root",
        layoutOptions: {
          "elk.algorithm": "layered",
          "elk.direction": elkDirection,
          "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
          "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
          "elk.layered.layering.strategy": "NETWORK_SIMPLEX",
          "elk.layered.cycleBreaking.strategy": "GREEDY",
          "elk.separateConnectedComponents": "true",
          "elk.spacing.componentComponent": "110",
          "elk.spacing.nodeNode": "56",
          "elk.layered.spacing.nodeNodeBetweenLayers": "120",
          "elk.padding": `[top=${PADDING},left=${PADDING},bottom=${PADDING},right=${PADDING}]`,
        },
        children: connectedNonHub.map((k) => ({
          id: k,
          width: tableWidth,
          height: heightByKey.get(k) ?? 160,
        })),
        edges: elkEdges,
      });

      report(78, "Placing hubs & isolated tables...");
      let minX = Infinity;
      let minY = Infinity;
      for (const c of res.children ?? []) {
        minX = Math.min(minX, c.x ?? 0);
        minY = Math.min(minY, c.y ?? 0);
      }
      const ox = Number.isFinite(minX) ? PADDING - minX : 0;
      const oy = Number.isFinite(minY) ? PADDING - minY : 0;
      const hubOffset = hubs.size > 0 ? 220 : 0;
      for (const c of res.children ?? []) {
        const x = Math.round((c.x ?? 0) + ox);
        const y = Math.round((c.y ?? 0) + oy + hubOffset);
        positions.set(c.id, { x, y });
        maxBottomY = Math.max(maxBottomY, y + (heightByKey.get(c.id) ?? 160));
      }
    }

    if (hubs.size > 0) {
      const hubGrid = packGrid([...hubs], heightByKey, tableWidth, {
        colGap: 90,
        rowGap: 48,
        minCols: Math.min(4, hubs.size),
        maxCols: 5,
      });
      for (const [k, pos] of hubGrid.positions.entries()) {
        positions.set(k, { x: PADDING + pos.x, y: PADDING + pos.y });
      }
      if (connectedNonHub.length === 0) {
        maxBottomY = Math.max(maxBottomY, PADDING + hubGrid.height);
      }
    }

    if (isolatedNonHub.length > 0) {
      const isoGrid = packGrid(isolatedNonHub, heightByKey, tableWidth, {
        colGap: 72,
        rowGap: 48,
        minCols: 3,
        maxCols: 6,
      });
      const baseY = maxBottomY + 120;
      for (const [k, pos] of isoGrid.positions.entries()) {
        positions.set(k, { x: PADDING + pos.x, y: baseY + pos.y });
      }
    }
  } else {
    // SMART_2D — Wide DrawSQL-style domain-clustered layout
    report(22, "Detecting domain clusters...");
    const { domainClusters, isolatedClusters } = buildDomainClusters(
      nonHubKeys,
      businessEdges,
      tableByKey,
    );

    const allClusters = [];
    if (hubs.size > 0) {
      allClusters.push({ id: "hubs", keys: [...hubs], kind: "hubs" });
    }
    domainClusters
      .sort((a, b) => b.keys.length - a.keys.length)
      .forEach((c, idx) =>
        allClusters.push({ id: `domain_${idx}`, keys: c.keys, kind: "domain" }),
      );
    isolatedClusters.forEach((c, idx) =>
      allClusters.push({ id: `iso_${idx}`, keys: c.keys, kind: "isolated" }),
    );

    const laidOutClusters = [];
    const total = Math.max(1, allClusters.length);

    for (let ci = 0; ci < allClusters.length; ci++) {
      const cluster = allClusters[ci];
      const percent = 28 + (ci / total) * 56;
      report(percent, `Arranging group ${ci + 1} / ${allClusters.length}...`);

      if (cluster.kind === "domain" && cluster.keys.length >= 2) {
        const keySet = new Set(cluster.keys);
        const internalEdges = businessEdges
          .filter((e) => keySet.has(e.parent) && keySet.has(e.child))
          .map((e, idx) => ({
            id: `ce_${ci}_${idx}`,
            sources: [e.parent],
            targets: [e.child],
          }));

        let elkCoords = new Map();
        try {
          const elkRes = await elk.layout({
            id: cluster.id,
            layoutOptions: {
              "elk.algorithm": "stress",
              "elk.stress.desiredEdgeLength": "320",
              "elk.spacing.nodeNode": "80",
            },
            children: cluster.keys.map((k) => ({
              id: k,
              width: tableWidth,
              height: heightByKey.get(k) ?? 160,
            })),
            edges: internalEdges,
          });
          for (const ch of elkRes.children ?? []) {
            elkCoords.set(ch.id, { x: ch.x ?? 0, y: ch.y ?? 0 });
          }
        } catch {
          // Fallback order if stress encounters disconnected cluster edge case
          cluster.keys.forEach((k, idx) =>
            elkCoords.set(k, { x: idx % 3, y: Math.floor(idx / 3) }),
          );
        }

        const snapped = snapToBalancedColumns(
          cluster.keys,
          elkCoords,
          heightByKey,
          tableWidth,
        );
        laidOutClusters.push({ ...cluster, ...snapped });
      } else {
        const grid = packGrid(cluster.keys, heightByKey, tableWidth, {
          colGap: cluster.kind === "hubs" ? 96 : 72,
          rowGap: 48,
          minCols: cluster.keys.length === 1 ? 1 : 2,
          maxCols: cluster.kind === "isolated" ? 4 : 3,
        });
        laidOutClusters.push({ ...cluster, ...grid });
      }
    }

    report(88, "Packing 2D workspace map...");
    // Keep hubs + domain clusters in top widescreen zone, isolated clusters after
    const primaryClusters = laidOutClusters.filter((c) => c.kind !== "isolated");
    const isoLaidOut = laidOutClusters.filter((c) => c.kind === "isolated");
    const orderedClusters = [...primaryClusters, ...isoLaidOut];

    const packed = packClusters2D(orderedClusters);
    for (const cluster of orderedClusters) {
      const offset = packed.offsets.get(cluster.id) ?? { x: PADDING, y: PADDING };
      for (const [key, relPos] of cluster.positions.entries()) {
        positions.set(key, {
          x: Math.round(offset.x + relPos.x),
          y: Math.round(offset.y + relPos.y),
        });
      }
    }

    stats = {
      clusterCount: orderedClusters.length,
      hubCount: hubs.size,
      width: Math.round(packed.width),
      height: Math.round(packed.height),
    };
  }

  report(96, "Finalizing positions...");
  const fixedRects = fixedTables.map((t) => ({
    x: t.x,
    y: t.y,
    width: tableWidth,
    height: heightByKey.get(String(t.id)) ?? 160,
  }));
  resolveFixedOverlaps(movableKeys, fixedRects, heightByKey, tableWidth, positions);

  const positionsObj = {};
  for (const [k, pos] of positions.entries()) {
    positionsObj[k] = pos;
  }

  report(100, "Done");
  return { positions: positionsObj, stats };
}
