import ELK from "elkjs/lib/elk.bundled.js";

const DEFAULT_TABLE_WIDTH = 220;
const PADDING = 64;
const COL_GAP = 125;
const ROW_GAP = 56;
const CLUSTER_GAP = 150;
const MAX_CLUSTER_SIZE = 18;
const COHESIVE_THRESHOLD = 22;

const elk = new ELK();

export function estimateTableHeight(table) {
  const fields = Array.isArray(table?.fields) ? table.fields : [];
  return 57 + fields.length * 37;
}

function rectsOverlap(a, b, gap = 24) {
  return !(
    a.x + a.width + gap <= b.x ||
    b.x + b.width + gap <= a.x ||
    a.y + a.height + gap <= b.y ||
    b.y + b.height + gap <= a.y
  );
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function packGrid(
  tableKeys,
  heightByKey,
  tableWidth,
  { colGap = 80, rowGap = 48, minCols = 2, maxCols = 5 } = {},
) {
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

function computeFieldPortOffsetY(table, fieldId) {
  const fields = Array.isArray(table?.fields) ? table.fields : [];
  if (fields.length === 0) return 57 + 18;
  const idx = fields.findIndex((f) => String(f.id) === String(fieldId));
  const safeIdx = idx >= 0 ? idx : 0;
  return 57 + safeIdx * 37 + 18;
}

function buildPortEdgesForCluster(keySet, relationships, tableByKey) {
  const out = [];
  for (const rel of relationships || []) {
    const child = String(rel.startTableId);
    const parent = String(rel.endTableId);
    if (child === parent || !keySet.has(child) || !keySet.has(parent)) continue;
    const childTable = tableByKey.get(child);
    const parentTable = tableByKey.get(parent);
    if (!childTable || !parentTable) continue;
    out.push({
      parent,
      child,
      parentOffsetY: computeFieldPortOffsetY(parentTable, rel.endFieldId),
      childOffsetY: computeFieldPortOffsetY(childTable, rel.startFieldId),
      weight: 1,
    });
  }
  return out;
}

/**
 * Joint table + port-level edge cost: penalizes exact port crossings,
 * same-column stacked jumps, multi-column span hops, and vertical port distance.
 */
function layoutCostForBuckets(buckets, portEdges, heightByKey, rowGap = ROW_GAP) {
  const colOf = new Map();
  const rowOf = new Map();
  const yTopOf = new Map();

  const colHeights = buckets.map(
    (b) => b.reduce((s, k) => s + (heightByKey.get(k) ?? 160) + rowGap, 0) - rowGap,
  );
  const maxH = Math.max(...colHeights, 0);

  for (let c = 0; c < buckets.length; c++) {
    let y = (maxH - colHeights[c]) / 2;
    for (let r = 0; r < buckets[c].length; r++) {
      const k = buckets[c][r];
      const h = heightByKey.get(k) ?? 160;
      colOf.set(k, c);
      rowOf.set(k, r);
      yTopOf.set(k, y);
      y += h + rowGap;
    }
  }

  let score = 0;
  const pairEdges = [];

  for (const e of portEdges) {
    const cp = colOf.get(e.parent);
    const cc = colOf.get(e.child);
    if (cp === undefined || cc === undefined) continue;
    const yP = yTopOf.get(e.parent) + e.parentOffsetY;
    const yC = yTopOf.get(e.child) + e.childOffsetY;
    const span = Math.abs(cp - cc);

    score += Math.abs(yP - yC) * 0.8 * e.weight;
    if (span === 0) {
      const rowDiff = Math.abs(rowOf.get(e.parent) - rowOf.get(e.child));
      score += 260 + (rowDiff > 1 ? 380 : 0);
    } else if (span >= 2) {
      score += 220 * (span - 1);
    } else {
      const leftY = cp < cc ? yP : yC;
      const rightY = cp < cc ? yC : yP;
      pairEdges.push({
        lc: Math.min(cp, cc),
        ly: leftY,
        ry: rightY,
      });
    }
  }

  let crossings = 0;
  for (let i = 0; i < pairEdges.length; i++) {
    const a = pairEdges[i];
    for (let j = i + 1; j < pairEdges.length; j++) {
      const b = pairEdges[j];
      if (a.lc !== b.lc) continue;
      if ((a.ly - b.ly) * (a.ry - b.ry) < 0) crossings += 1;
    }
  }

  return score + crossings * 480;
}

/**
 * Vertically relax tables inside each column to snap connected FK/PK ports onto
 * exact straight horizontal lines (0-bend edges) while preserving minimum gaps.
 */
function alignColumnsForStraightEdges(buckets, portEdges, heightByKey, rowGap = ROW_GAP, initialYByKey = null) {
  const minRowGap = Math.max(24, Math.round(rowGap * 0.55));
  const yTopOf = new Map();
  const baselineY = new Map();
  const colOf = new Map();

  const colHeights = buckets.map(
    (b) => b.reduce((s, k) => s + (heightByKey.get(k) ?? 160) + rowGap, 0) - rowGap,
  );
  const maxH = Math.max(...colHeights, 0);

  for (let c = 0; c < buckets.length; c++) {
    let y = (maxH - colHeights[c]) / 2;
    for (const k of buckets[c]) {
      const startY = initialYByKey?.has(k) ? initialYByKey.get(k) : y;
      yTopOf.set(k, startY);
      baselineY.set(k, startY);
      colOf.set(k, c);
      y += (heightByKey.get(k) ?? 160) + rowGap;
    }
  }

  // Adjacency for adjacent-column edges
  const adjPorts = new Map();
  for (const b of buckets) {
    for (const k of b) adjPorts.set(k, []);
  }
  for (const e of portEdges) {
    const cp = colOf.get(e.parent);
    const cc = colOf.get(e.child);
    if (cp === undefined || cc === undefined || Math.abs(cp - cc) !== 1) continue;
    adjPorts.get(e.parent).push({ selfOff: e.parentOffsetY, other: e.child, otherOff: e.childOffsetY });
    adjPorts.get(e.child).push({ selfOff: e.childOffsetY, other: e.parent, otherOff: e.parentOffsetY });
  }

  const enforceColumnGaps = (col) => {
    for (let i = 1; i < col.length; i++) {
      const prev = col[i - 1];
      const curr = col[i];
      const minTop = yTopOf.get(prev) + (heightByKey.get(prev) ?? 160) + minRowGap;
      if (yTopOf.get(curr) < minTop) {
        yTopOf.set(curr, minTop);
      }
    }
  };

  for (let pass = 0; pass < 3; pass++) {
    const colOrder =
      pass % 2 === 0
        ? buckets.map((_, idx) => idx)
        : buckets.map((_, idx) => buckets.length - 1 - idx);

    for (const c of colOrder) {
      const col = buckets[c];
      for (let i = 0; i < col.length; i++) {
        const k = col[i];
        const links = adjPorts.get(k) || [];
        if (links.length === 0) continue;

        const minY =
          i === 0
            ? -Infinity
            : yTopOf.get(col[i - 1]) + (heightByKey.get(col[i - 1]) ?? 160) + minRowGap;

        const rawCands = [baselineY.get(k), yTopOf.get(k)];
        const exactCands = [];
        for (const ln of links) {
          const otherPortY = yTopOf.get(ln.other) + ln.otherOff;
          const cy = Math.round(otherPortY - ln.selfOff);
          exactCands.push(cy);
          rawCands.push(cy);
        }
        if (exactCands.length >= 2) {
          rawCands.push(Math.round(median(exactCands)));
        }

        let bestY = Math.max(minY === -Infinity ? rawCands[0] : minY, yTopOf.get(k));
        let bestScore = Infinity;

        for (const rawY of rawCands) {
          const candY = minY === -Infinity ? rawY : Math.max(minY, rawY);
          // Avoid slamming wildly into lower sibling if moving down would cascade too far
          let score = 0.12 * Math.abs(candY - baselineY.get(k));
          for (const ln of links) {
            const selfPortY = candY + ln.selfOff;
            const otherPortY = yTopOf.get(ln.other) + ln.otherOff;
            const diff = Math.abs(selfPortY - otherPortY);
            score += diff;
            if (diff <= 1) score -= 320;
          }
          if (i < col.length - 1) {
            const nextMin = candY + (heightByKey.get(k) ?? 160) + minRowGap;
            const push = Math.max(0, nextMin - yTopOf.get(col[i + 1]));
            score += push * 0.35;
          }
          if (score < bestScore) {
            bestScore = score;
            bestY = candY;
          }
        }
        yTopOf.set(k, bestY);
        enforceColumnGaps(col);
      }
    }
  }

  // Normalize minY = 0 so cluster height matches packClusters2D accurately
  let minAllY = Infinity;
  let maxAllY = -Infinity;
  for (const col of buckets) {
    enforceColumnGaps(col);
    for (const k of col) {
      const top = yTopOf.get(k);
      const bottom = top + (heightByKey.get(k) ?? 160);
      if (top < minAllY) minAllY = top;
      if (bottom > maxAllY) maxAllY = bottom;
    }
  }
  const shift = Number.isFinite(minAllY) ? -minAllY : 0;
  for (const [k, y] of yTopOf.entries()) {
    yTopOf.set(k, Math.round(y + shift));
  }
  return {
    yTopOf,
    height: Math.max(0, Math.round(maxAllY - minAllY)),
  };
}

/**
 * Snap continuous 2D coordinates (from ELK stress) into crisp aligned columns,
 * co-optimize table columns + row order using exact port crossings, and align
 * connected FK/PK ports vertically for straight 0-bend edges.
 */
function snapAndRefineColumns(
  tableKeys,
  elkCoords,
  internalEdges,
  portEdges,
  heightByKey,
  tableWidth,
  { colGap = COL_GAP, rowGap = ROW_GAP } = {},
) {
  const positions = new Map();
  const n = tableKeys.length;
  if (n === 0) return { positions, width: 0, height: 0 };
  if (n === 1) {
    const k = tableKeys[0];
    positions.set(k, { x: 0, y: 0 });
    return { positions, width: tableWidth, height: heightByKey.get(k) ?? 160 };
  }

  const keySet = new Set(tableKeys);
  const undirectedAdj = new Map(tableKeys.map((k) => [k, new Map()]));
  const outChildren = new Map(tableKeys.map((k) => [k, new Set()]));
  const inCount = new Map(tableKeys.map((k) => [k, 0]));

  for (const e of internalEdges) {
    if (!keySet.has(e.parent) || !keySet.has(e.child) || e.parent === e.child) continue;
    const w = e.weight ?? 1;
    undirectedAdj.get(e.parent).set(e.child, (undirectedAdj.get(e.parent).get(e.child) ?? 0) + w);
    undirectedAdj.get(e.child).set(e.parent, (undirectedAdj.get(e.child).get(e.parent) ?? 0) + w);
    if (!outChildren.get(e.parent).has(e.child)) {
      outChildren.get(e.parent).add(e.child);
      inCount.set(e.child, inCount.get(e.child) + 1);
    }
  }

  // Cycle-safe longest-path topological depth (Kahn relaxation with cycle breaker)
  const depth = new Map(tableKeys.map((k) => [k, 0]));
  const remIn = new Map(inCount);
  const remaining = new Set(tableKeys);
  const queue = tableKeys.filter((k) => remIn.get(k) === 0);

  while (remaining.size > 0) {
    if (queue.length === 0) {
      // Break cycle by picking remaining node with smallest remaining in-degree
      let pick = null;
      let minDeg = Infinity;
      for (const k of remaining) {
        const d = remIn.get(k);
        if (d < minDeg) {
          minDeg = d;
          pick = k;
        }
      }
      queue.push(pick);
    }
    const u = queue.shift();
    if (!remaining.has(u)) continue;
    remaining.delete(u);
    const du = depth.get(u);
    for (const v of outChildren.get(u)) {
      if (!remaining.has(v)) continue;
      if (du + 1 > depth.get(v)) depth.set(v, du + 1);
      const nextIn = remIn.get(v) - 1;
      remIn.set(v, nextIn);
      if (nextIn <= 0) queue.push(v);
    }
  }

  let maxDepth = 0;
  for (const d of depth.values()) {
    if (d > maxDepth) maxDepth = d;
  }

  // Ensure natural Left → Right parent-to-child orientation (ELK stress is reflection-invariant)
  let flow = 0;
  for (const e of internalEdges) {
    if (!keySet.has(e.parent) || !keySet.has(e.child) || e.parent === e.child) continue;
    const px = elkCoords.get(e.parent)?.x ?? 0;
    const cx = elkCoords.get(e.child)?.x ?? 0;
    flow += (cx - px) * (e.weight ?? 1);
  }
  const orientedCoords = new Map();
  const flipX = flow < 0 ? -1 : 1;
  for (const k of tableKeys) {
    const c = elkCoords.get(k) ?? { x: 0, y: 0 };
    orientedCoords.set(k, { x: c.x * flipX, y: c.y });
  }

  // Choose balanced column count (5 tables -> 3 cols, 15 tables -> 4 cols)
  const cols =
    n <= 3 ? n : Math.max(2, Math.min(4, Math.ceil(Math.sqrt(n * 1.35))));

  // Blend topological depth (parents left, children right) with ELK stress X
  let minElkX = Infinity;
  let maxElkX = -Infinity;
  for (const k of tableKeys) {
    const cx = orientedCoords.get(k)?.x ?? 0;
    minElkX = Math.min(minElkX, cx);
    maxElkX = Math.max(maxElkX, cx);
  }
  const spanX = Math.max(1, maxElkX - minElkX);

  const sortedByX = [...tableKeys].sort((a, b) => {
    const aNormElk = ((orientedCoords.get(a)?.x ?? 0) - minElkX) / spanX;
    const bNormElk = ((orientedCoords.get(b)?.x ?? 0) - minElkX) / spanX;
    const aNormDepth = maxDepth > 0 ? (depth.get(a) ?? 0) / maxDepth : 0;
    const bNormDepth = maxDepth > 0 ? (depth.get(b) ?? 0) / maxDepth : 0;
    const ax = 0.55 * aNormDepth + 0.45 * aNormElk;
    const bx = 0.55 * bNormDepth + 0.45 * bNormElk;
    if (Math.abs(ax - bx) > 1e-6) return ax - bx;
    return (orientedCoords.get(a)?.y ?? 0) - (orientedCoords.get(b)?.y ?? 0);
  });

  // Partition sorted tables into `cols` height-balanced vertical columns
  const totalHeight = sortedByX.reduce(
    (sum, k) => sum + (heightByKey.get(k) ?? 160) + rowGap,
    0,
  );
  const targetColHeight = totalHeight / cols;

  const rawBuckets = Array.from({ length: cols }, () => []);
  let currentCol = 0;
  let currentColHeight = 0;

  for (let i = 0; i < sortedByX.length; i++) {
    const k = sortedByX[i];
    const h = (heightByKey.get(k) ?? 160) + rowGap;
    const remainingNodes = sortedByX.length - i;
    const remainingCols = cols - currentCol;
    if (
      currentCol < cols - 1 &&
      rawBuckets[currentCol].length > 0 &&
      (currentColHeight + h * 0.55 > targetColHeight || remainingNodes <= remainingCols - 1)
    ) {
      currentCol += 1;
      currentColHeight = 0;
    }
    rawBuckets[currentCol].push(k);
    currentColHeight += h;
  }

  const buckets = rawBuckets.filter((b) => b.length > 0);
  for (const bucket of buckets) {
    bucket.sort(
      (a, b) => (orientedCoords.get(a)?.y ?? 0) - (orientedCoords.get(b)?.y ?? 0),
    );
  }

  // 4 passes of weighted barycenter sweeps across columns
  for (let pass = 0; pass < 4; pass++) {
    const forward = pass % 2 === 0;
    const start = forward ? 1 : buckets.length - 2;
    const end = forward ? buckets.length : -1;
    const step = forward ? 1 : -1;

    for (let c = start; c !== end; c += step) {
      const refCol = buckets[c - step];
      const refPos = new Map(refCol.map((k, idx) => [k, idx]));
      const curIndex = new Map(buckets[c].map((k, idx) => [k, idx]));

      buckets[c].sort((a, b) => {
        const bary = (k) => {
          const nbs = undirectedAdj.get(k);
          let wSum = 0;
          let pSum = 0;
          if (nbs) {
            for (const [nb, w] of nbs.entries()) {
              if (refPos.has(nb)) {
                pSum += refPos.get(nb) * w;
                wSum += w;
              }
            }
          }
          if (wSum === 0) return curIndex.get(k) ?? 0;
          return pSum / wSum;
        };
        return bary(a) - bary(b);
      });
    }
  }

  // Greedy adjacent-swap 2-opt refinement minimizing exact port crossings + span cost
  let bestCost = layoutCostForBuckets(buckets, portEdges, heightByKey, rowGap);
  for (let iter = 0; iter < 5; iter++) {
    let improved = false;
    for (let c = 0; c < buckets.length; c++) {
      const bucket = buckets[c];
      for (let i = 0; i < bucket.length - 1; i++) {
        [bucket[i], bucket[i + 1]] = [bucket[i + 1], bucket[i]];
        const candidateCost = layoutCostForBuckets(buckets, portEdges, heightByKey, rowGap);
        if (candidateCost + 1 < bestCost) {
          bestCost = candidateCost;
          improved = true;
        } else {
          [bucket[i], bucket[i + 1]] = [bucket[i + 1], bucket[i]];
        }
      }
    }
    if (!improved) break;
  }

  // Column-shift co-optimization for small/medium clusters (<= 22 tables)
  if (n <= 22 && buckets.length >= 2) {
    for (let pass = 0; pass < 3; pass++) {
      let movedAny = false;
      for (const k of tableKeys) {
        const srcCol = buckets.findIndex((b) => b.includes(k));
        if (srcCol === -1 || buckets[srcCol].length < 2) continue;
        const srcIdx = buckets[srcCol].indexOf(k);
        let bestMove = null;
        let moveBestCost = bestCost;

        for (const dir of [-1, 1]) {
          const dstCol = srcCol + dir;
          if (dstCol < 0 || dstCol >= buckets.length) continue;
          // Temporarily remove k from srcCol
          buckets[srcCol].splice(srcIdx, 1);
          for (let insertAt = 0; insertAt <= buckets[dstCol].length; insertAt++) {
            buckets[dstCol].splice(insertAt, 0, k);
            const cost = layoutCostForBuckets(buckets, portEdges, heightByKey, rowGap);
            if (cost + 1 < moveBestCost) {
              moveBestCost = cost;
              bestMove = { dstCol, insertAt };
            }
            buckets[dstCol].splice(insertAt, 1);
          }
          // Restore k into srcCol
          buckets[srcCol].splice(srcIdx, 0, k);
        }

        if (bestMove) {
          buckets[srcCol].splice(srcIdx, 1);
          buckets[bestMove.dstCol].splice(bestMove.insertAt, 0, k);
          bestCost = moveBestCost;
          movedAny = true;
        }
      }
      if (!movedAny) break;
    }
  }

  // Relax vertical positions inside each column to snap connected ports into straight 0-bend lines
  const aligned = alignColumnsForStraightEdges(buckets, portEdges, heightByKey, rowGap);

  for (let c = 0; c < buckets.length; c++) {
    const x = Math.round(c * (tableWidth + colGap));
    for (const k of buckets[c]) {
      positions.set(k, { x, y: aligned.yTopOf.get(k) ?? 0 });
    }
  }

  const width =
    buckets.length * tableWidth + Math.max(0, buckets.length - 1) * colGap;
  return {
    positions,
    width,
    height: aligned.height,
    buckets,
    portEdges,
  };
}

/**
 * Purely topological super-hub detection (zero hardcoded table or column names).
 */
function detectSuperHubs(tableKeys, edges) {
  const inDegree = new Map();
  const touched = new Set();
  for (const k of tableKeys) inDegree.set(k, 0);
  for (const e of edges) {
    touched.add(e.parent);
    touched.add(e.child);
    if (inDegree.has(e.parent)) {
      inDegree.set(e.parent, inDegree.get(e.parent) + (e.weight ?? 1));
    }
  }

  const connectedCount = touched.size;
  if (connectedCount <= COHESIVE_THRESHOLD) {
    return { hubs: new Set(), businessEdges: edges };
  }

  const nonZeroDegrees = [...inDegree.values()].filter((d) => d > 0);
  const med = Math.max(1, median(nonZeroDegrees));
  const threshold = Math.max(12, Math.floor(connectedCount * 0.18), Math.ceil(med * 2.5));

  const hubs = new Set();
  for (const [k, deg] of inDegree.entries()) {
    if (deg >= threshold) hubs.add(k);
  }

  const businessEdges = edges.filter(
    (e) => !hubs.has(e.parent) && !hubs.has(e.child),
  );
  return { hubs, businessEdges };
}

/**
 * Purely topological cluster splitting using BFS chunks over the FK graph.
 */
function splitOversizedCluster(keys, businessEdges) {
  if (keys.length <= MAX_CLUSTER_SIZE) return [keys];

  const keySet = new Set(keys);
  const adj = new Map(keys.map((k) => [k, new Map()]));
  for (const e of businessEdges) {
    if (keySet.has(e.parent) && keySet.has(e.child)) {
      adj.get(e.parent).set(e.child, (adj.get(e.parent).get(e.child) ?? 0) + (e.weight ?? 1));
      adj.get(e.child).set(e.parent, (adj.get(e.child).get(e.parent) ?? 0) + (e.weight ?? 1));
    }
  }

  const visited = new Set();
  const chunks = [];
  const sortedSeeds = [...keys].sort(
    (a, b) => (adj.get(b)?.size ?? 0) - (adj.get(a)?.size ?? 0),
  );

  for (const seed of sortedSeeds) {
    if (visited.has(seed)) continue;
    const chunk = [];
    const frontier = [seed];
    visited.add(seed);

    while (frontier.length > 0 && chunk.length < 15) {
      // Pick frontier node with strongest connection to current chunk
      let bestIdx = 0;
      let bestConn = -1;
      for (let i = 0; i < frontier.length; i++) {
        const cand = frontier[i];
        let conn = 0;
        for (const member of chunk) {
          conn += adj.get(cand)?.get(member) ?? 0;
        }
        if (conn > bestConn) {
          bestConn = conn;
          bestIdx = i;
        }
      }
      const [u] = frontier.splice(bestIdx, 1);
      chunk.push(u);

      for (const v of adj.get(u)?.keys() ?? []) {
        if (!visited.has(v)) {
          visited.add(v);
          frontier.push(v);
        }
      }
    }
    // Release any unpopped frontier nodes so subsequent chunks process them
    for (const unpopped of frontier) {
      visited.delete(unpopped);
    }
    chunks.push(chunk);
  }

  // Merge tiny remainder chunks (<= 2 nodes) into their most strongly connected neighbor chunk
  const largeChunks = chunks.filter((c) => c.length > 2);
  const tinyChunks = chunks.filter((c) => c.length <= 2);
  for (const tiny of tinyChunks) {
    if (largeChunks.length === 0) {
      largeChunks.push(tiny);
      continue;
    }
    let bestChunk = largeChunks[0];
    let bestWeight = -1;
    for (const ch of largeChunks) {
      if (ch.length + tiny.length > MAX_CLUSTER_SIZE) continue;
      let w = 0;
      for (const t of tiny) {
        for (const m of ch) {
          w += adj.get(t)?.get(m) ?? 0;
        }
      }
      if (w > bestWeight || (w === bestWeight && ch.length < bestChunk.length)) {
        bestWeight = w;
        bestChunk = ch;
      }
    }
    if (bestChunk.length + tiny.length <= MAX_CLUSTER_SIZE) {
      bestChunk.push(...tiny);
    } else {
      largeChunks.push(tiny);
    }
  }

  return largeChunks;
}

/**
 * Purely graph-based community detection (edge multiplicity + shared-neighbor Jaccard similarity).
 * No table names or column names are inspected for connected tables.
 */
function buildTopologyClusters(nonHubKeys, businessEdges, tableByKey) {
  const nonHubSet = new Set(nonHubKeys);
  const hasEdge = new Set();
  const nbrSets = new Map(nonHubKeys.map((k) => [k, new Set()]));
  const adj = new Map(nonHubKeys.map((k) => [k, new Map()]));

  const addWeight = (a, b, w) => {
    if (a === b || !adj.has(a) || !adj.has(b)) return;
    adj.get(a).set(b, (adj.get(a).get(b) ?? 0) + w);
    adj.get(b).set(a, (adj.get(b).get(a) ?? 0) + w);
  };

  for (const e of businessEdges) {
    if (!nonHubSet.has(e.child) || !nonHubSet.has(e.parent)) continue;
    hasEdge.add(e.child);
    hasEdge.add(e.parent);
    nbrSets.get(e.child).add(e.parent);
    nbrSets.get(e.parent).add(e.child);
    addWeight(e.child, e.parent, 3.0 * (e.weight ?? 1));
  }

  const connectedKeys = nonHubKeys.filter((k) => hasEdge.has(k));
  const isolatedKeys = nonHubKeys.filter((k) => !hasEdge.has(k));

  // Cohesive mode for small & medium schemas: keep entire connected graph in one clean 2D block
  if (connectedKeys.length > 0 && connectedKeys.length <= COHESIVE_THRESHOLD) {
    const isolatedClusters = [];
    if (isolatedKeys.length > 0) {
      isolatedKeys.sort((a, b) =>
        String(tableByKey.get(a)?.name || "").localeCompare(
          String(tableByKey.get(b)?.name || ""),
        ),
      );
      isolatedClusters.push({ keys: isolatedKeys, kind: "isolated" });
    }
    return {
      domainClusters: [{ keys: connectedKeys, kind: "domain" }],
      isolatedClusters,
    };
  }

  // Add topological Jaccard shared-neighbor affinity so sibling tables sharing parents cluster together
  for (let i = 0; i < connectedKeys.length; i++) {
    const a = connectedKeys[i];
    const na = nbrSets.get(a);
    if (na.size === 0) continue;
    for (let j = i + 1; j < connectedKeys.length; j++) {
      const b = connectedKeys[j];
      const nb = nbrSets.get(b);
      if (nb.size === 0) continue;
      let shared = 0;
      for (const x of na) {
        if (nb.has(x)) shared += 1;
      }
      if (shared > 0) {
        const union = na.size + nb.size - shared;
        const jaccard = shared / union;
        if (jaccard >= 0.34) {
          addWeight(a, b, jaccard * 2.5);
        }
      }
    }
  }

  // Weighted Label Propagation (purely topological)
  const labels = new Map(connectedKeys.map((k) => [k, k]));
  const ordered = [...connectedKeys].sort(
    (a, b) => (nbrSets.get(b)?.size ?? 0) - (nbrSets.get(a)?.size ?? 0) || a.localeCompare(b),
  );

  for (let iter = 0; iter < 15; iter++) {
    let changed = false;
    for (const k of ordered) {
      const neighbors = adj.get(k);
      if (!neighbors || neighbors.size === 0) continue;
      const weights = new Map();
      for (const [nb, w] of neighbors.entries()) {
        const lbl = labels.get(nb);
        if (!lbl) continue;
        weights.set(lbl, (weights.get(lbl) ?? 0) + w);
      }
      let bestLabel = labels.get(k);
      let bestWeight = weights.get(bestLabel) ?? 0;
      for (const [lbl, w] of weights.entries()) {
        if (w > bestWeight + 1e-6 || (Math.abs(w - bestWeight) <= 1e-6 && lbl < bestLabel)) {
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
  for (const k of ordered) {
    const lbl = labels.get(k);
    if (!rawClusters.has(lbl)) rawClusters.set(lbl, []);
    rawClusters.get(lbl).push(k);
  }

  const domainClusters = [];
  for (const group of rawClusters.values()) {
    for (const sub of splitOversizedCluster(group, businessEdges)) {
      domainClusters.push({ keys: sub, kind: "domain" });
    }
  }

  // Pack 0-degree isolated tables in clean alphabetical batches of <= 12
  const isolatedClusters = [];
  if (isolatedKeys.length > 0) {
    isolatedKeys.sort((a, b) =>
      String(tableByKey.get(a)?.name || "").localeCompare(
        String(tableByKey.get(b)?.name || ""),
      ),
    );
    for (let i = 0; i < isolatedKeys.length; i += 12) {
      isolatedClusters.push({
        keys: isolatedKeys.slice(i, i + 12),
        kind: "isolated",
      });
    }
  }

  return { domainClusters, isolatedClusters };
}

/**
 * Order domain clusters greedily by inter-cluster FK connectivity so tightly
 * coupled blocks end up adjacent on the 2D skyline map.
 */
function orderClustersByConnectivity(clusters, allEdges) {
  if (clusters.length <= 2) return clusters;

  const clusterOfNode = new Map();
  for (const c of clusters) {
    for (const k of c.keys) clusterOfNode.set(k, c.id);
  }

  const crossWeight = new Map(clusters.map((c) => [c.id, new Map()]));
  const totalCross = new Map(clusters.map((c) => [c.id, 0]));

  for (const e of allEdges) {
    const ca = clusterOfNode.get(e.parent);
    const cb = clusterOfNode.get(e.child);
    if (!ca || !cb || ca === cb) continue;
    const w = e.weight ?? 1;
    crossWeight.get(ca).set(cb, (crossWeight.get(ca).get(cb) ?? 0) + w);
    crossWeight.get(cb).set(ca, (crossWeight.get(cb).get(ca) ?? 0) + w);
    totalCross.set(ca, totalCross.get(ca) + w);
    totalCross.set(cb, totalCross.get(cb) + w);
  }

  const primary = clusters.filter((c) => c.kind !== "isolated");
  const isolated = clusters.filter((c) => c.kind === "isolated");

  const remaining = [...primary];
  const placed = [];

  // Start with the most interconnected primary cluster (or hub cluster)
  remaining.sort(
    (a, b) =>
      (totalCross.get(b.id) ?? 0) - (totalCross.get(a.id) ?? 0) ||
      b.keys.length - a.keys.length,
  );
  if (remaining.length > 0) placed.push(remaining.shift());

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestScore = -1;
    for (let i = 0; i < remaining.length; i++) {
      const cand = remaining[i];
      let affinity = 0;
      for (const p of placed) {
        affinity += crossWeight.get(cand.id)?.get(p.id) ?? 0;
      }
      if (
        affinity > bestScore ||
        (affinity === bestScore && cand.keys.length > remaining[bestIdx].keys.length)
      ) {
        bestScore = affinity;
        bestIdx = i;
      }
    }
    placed.push(remaining.splice(bestIdx, 1)[0]);
  }

  return [...placed, ...isolated];
}

function packClusters2D(laidOutClusters, clusterGap = CLUSTER_GAP) {
  if (laidOutClusters.length === 0) return { width: 0, height: 0, offsets: new Map() };

  const totalArea = laidOutClusters.reduce(
    (sum, c) => sum + (c.width + clusterGap) * (c.height + clusterGap),
    0,
  );
  const maxClusterWidth = Math.max(...laidOutClusters.map((c) => c.width), 0);
  const targetWidth = Math.max(
    maxClusterWidth + clusterGap,
    Math.sqrt(totalArea * 1.65),
  );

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
      const spanEnd = startX + cw;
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
    return { x: bestX, y: Number.isFinite(bestY) ? bestY : maxY + clusterGap };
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
      if (seg.x < sx) next.push({ x: seg.x, width: sx - seg.x, y: seg.y });
      if (segEnd > ex) next.push({ x: ex, width: segEnd - ex, y: seg.y });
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
    const slotW = Math.ceil(cluster.width + clusterGap);
    const slot = findSlot(slotW);
    offsets.set(cluster.id, { x: Math.round(slot.x), y: Math.round(slot.y) });
    updateSkyline(slot.x, slotW, slot.y + cluster.height + clusterGap);
    maxX = Math.max(maxX, slot.x + cluster.width);
    maxY = Math.max(maxY, slot.y + cluster.height);
  }

  return {
    offsets,
    width: Math.max(0, maxX - PADDING),
    height: Math.max(0, maxY - PADDING),
  };
}

function resolveFixedOverlaps(movableKeys, fixedRects, heightByKey, tableWidth, positions, minGap = 24) {
  if (fixedRects.length === 0) return;
  const placed = [...fixedRects];
  for (const k of movableKeys) {
    const pos = positions.get(k);
    if (!pos) continue;
    const h = heightByKey.get(k) ?? 160;
    const rect = { x: pos.x, y: pos.y, width: tableWidth, height: h };
    let guard = 0;
    while (guard < 100) {
      const hit = placed.find((r) => rectsOverlap(rect, r, minGap));
      if (!hit) break;
      rect.y = Math.round(hit.y + hit.height + Math.max(24, minGap + 12));
      guard += 1;
    }
    positions.set(k, { x: rect.x, y: rect.y });
    placed.push(rect);
  }
}

/**
 * Reorder non-frozen fields inside each unlocked table to align FK ports with
 * their connected remote fields and minimize vertical wire crossings.
 * Keeps `freezeTop` fields pinned at the top and `freezeBottom` at the bottom.
 */
export function reorderTableFields({
  tables = [],
  positions = new Map(),
  relationships = [],
  freezeTop = ["id"],
  freezeBottom = ["created_at", "updated_at"],
} = {}) {
  const topOrder = (freezeTop || []).map((s) => String(s).trim().toLowerCase()).filter(Boolean);
  const topRank = new Map(topOrder.map((name, i) => [name, i]));
  const bottomOrder = (freezeBottom || []).map((s) => String(s).trim().toLowerCase()).filter(Boolean);
  const bottomRank = new Map(bottomOrder.map((name, i) => [name, i]));

  const workingFields = new Map();
  const tablePosY = new Map();
  const tableByKey = new Map();
  const numericRefTables = new Set();

  for (const t of tables) {
    const key = String(t.id);
    tableByKey.set(key, t);
    workingFields.set(key, [...(t.fields || [])]);
    tablePosY.set(key, positions.get(key)?.y ?? t.y ?? 0);
  }

  // Build field-level adjacency using relationship pairs
  const fieldAdj = new Map(); // `${tKey}:${fieldId}` -> [{ otherTKey, otherFieldId }]
  const addLink = (tk1, fid1, tk2, fid2) => {
    if (typeof fid1 === "number" || typeof fid2 === "number") {
      numericRefTables.add(tk1);
      numericRefTables.add(tk2);
      return;
    }
    const a = `${tk1}:${String(fid1)}`;
    const b = `${tk2}:${String(fid2)}`;
    if (!fieldAdj.has(a)) fieldAdj.set(a, []);
    if (!fieldAdj.has(b)) fieldAdj.set(b, []);
    fieldAdj.get(a).push({ otherTKey: tk2, otherFieldId: String(fid2) });
    fieldAdj.get(b).push({ otherTKey: tk1, otherFieldId: String(fid1) });
  };

  for (const rel of relationships) {
    const sk = String(rel.startTableId);
    const ek = String(rel.endTableId);
    if (!tableByKey.has(sk) || !tableByKey.has(ek)) continue;
    const pairs =
      Array.isArray(rel.fields) && rel.fields.length > 0
        ? rel.fields
        : [{ startFieldId: rel.startFieldId, endFieldId: rel.endFieldId }];
    for (const pair of pairs) {
      if (pair.startFieldId != null && pair.endFieldId != null) {
        addLink(sk, pair.startFieldId, ek, pair.endFieldId);
      }
    }
  }

  const fieldY = (tKey, fid) => {
    const list = workingFields.get(tKey) || [];
    const idx = list.findIndex((f) => String(f.id) === String(fid));
    const safeIdx = idx >= 0 ? idx : 0;
    return (tablePosY.get(tKey) ?? 0) + 57 + safeIdx * 37 + 18;
  };

  // 2 iterative passes so connected tables mutually align their ports
  for (let pass = 0; pass < 2; pass++) {
    for (const t of tables) {
      const tKey = String(t.id);
      if (t.hidden || t.locked || numericRefTables.has(tKey)) continue;
      const fields = workingFields.get(tKey) || [];
      if (fields.length <= 2) continue;

      const topFields = [];
      const bottomFields = [];
      const middleFields = [];

      for (const f of fields) {
        const lower = String(f.name || "").trim().toLowerCase();
        if (topRank.has(lower)) {
          topFields.push(f);
        } else if (bottomRank.has(lower)) {
          bottomFields.push(f);
        } else {
          middleFields.push(f);
        }
      }

      topFields.sort(
        (a, b) =>
          topRank.get(String(a.name).trim().toLowerCase()) -
          topRank.get(String(b.name).trim().toLowerCase()),
      );
      bottomFields.sort(
        (a, b) =>
          bottomRank.get(String(a.name).trim().toLowerCase()) -
          bottomRank.get(String(b.name).trim().toLowerCase()),
      );

      const linkedMiddle = [];
      const unlinkedMiddle = [];
      for (const f of middleFields) {
        const links = fieldAdj.get(`${tKey}:${String(f.id)}`);
        if (links && links.length > 0) {
          let sumY = 0;
          let count = 0;
          for (const ln of links) {
            sumY += fieldY(ln.otherTKey, ln.otherFieldId);
            count += 1;
          }
          linkedMiddle.push({ field: f, targetY: count > 0 ? sumY / count : 0 });
        } else {
          unlinkedMiddle.push(f);
        }
      }

      linkedMiddle.sort((a, b) => a.targetY - b.targetY);

      const nextFields = [
        ...topFields,
        ...linkedMiddle.map((item) => item.field),
        ...unlinkedMiddle,
        ...bottomFields,
      ];
      workingFields.set(tKey, nextFields);
    }
  }

  const reorderedFieldsById = {};
  for (const t of tables) {
    const tKey = String(t.id);
    if (t.hidden || t.locked || numericRefTables.has(tKey)) continue;
    const orig = t.fields || [];
    const next = workingFields.get(tKey) || orig;
    const changed = next.some((f, idx) => f.id !== orig[idx]?.id);
    if (changed) {
      reorderedFieldsById[tKey] = next;
    }
  }
  return reorderedFieldsById;
}

export async function computeLayoutCore({
  tables = [],
  relationships = [],
  heightsById = null,
  tableWidth = DEFAULT_TABLE_WIDTH,
  mode = "SMART_2D",
  spacingPercent = 100,
  respectLocked = true,
  avoidLabelCollisions = true,
  reorderFields = false,
  freezeTop = ["id"],
  freezeBottom = ["created_at", "updated_at"],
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

  report(8, "Analyzing FK graph topology...");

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

  // Deduplicated edges carrying exact FK multiplicity weight
  const edgeMap = new Map();
  for (const rel of relationships) {
    const child = String(rel.startTableId);
    const parent = String(rel.endTableId);
    if (child === parent) continue;
    if (!movableSet.has(child) || !movableSet.has(parent)) continue;
    const pk = `${parent}->${child}`;
    if (!edgeMap.has(pk)) {
      edgeMap.set(pk, { id: `e_${edgeMap.size}`, parent, child, weight: 1 });
    } else {
      edgeMap.get(pk).weight += 1;
    }
  }
  const allEdges = [...edgeMap.values()];

  const { hubs, businessEdges } = detectSuperHubs(movableKeys, allEdges);
  const nonHubKeys = movableKeys.filter((k) => !hubs.has(k));

  const positions = new Map();
  let stats = { clusterCount: 1, hubCount: hubs.size, width: 0, height: 0 };

  const clampedSpacing = Number.isFinite(Number(spacingPercent))
    ? Math.min(500, Math.max(5, Number(spacingPercent)))
    : 100;
  // Current baseline spacing corresponds to 60%; default 100% is ~1.67x more spacious
  const spacingScale = clampedSpacing / 60;

  // Widen corridors dynamically when label-collision avoidance is enabled, then scale by spacingPercent
  let baseColGap = COL_GAP;
  let baseRowGap = ROW_GAP;
  if (avoidLabelCollisions && relationships.length > 0) {
    const maxLen = Math.min(
      28,
      Math.max(14, ...relationships.map((r) => String(r.name || "").length)),
    );
    baseColGap = Math.min(340, Math.max(248, Math.round(maxLen * 7.2 + 116)));
    baseRowGap = 96;
  }
  const effectiveColGap = Math.max(24, Math.round(baseColGap * spacingScale));
  const effectiveRowGap = Math.max(16, Math.round(baseRowGap * spacingScale));
  const effectiveClusterGap = Math.max(36, Math.round(CLUSTER_GAP * spacingScale));
  const effectiveHubColGap = Math.max(24, Math.round(96 * spacingScale));
  const effectiveIsoColGap = Math.max(20, Math.round(72 * spacingScale));
  const effectiveGridRowGap = Math.max(16, Math.round(48 * spacingScale));

  if (mode === "RIGHT" || mode === "DOWN") {
    report(30, "Running hierarchical ELK layout...");
    const elkDirection = mode === "DOWN" ? "DOWN" : "RIGHT";
    const connectedNonHub = nonHubKeys.filter((k) =>
      businessEdges.some((e) => e.child === k || e.parent === k),
    );
    const isolatedNonHub = nonHubKeys.filter(
      (k) => !businessEdges.some((e) => e.child === k || e.parent === k),
    );

    const hubGrid =
      hubs.size > 0
        ? packGrid([...hubs], heightByKey, tableWidth, {
            colGap: effectiveHubColGap,
            rowGap: effectiveGridRowGap,
            minCols: Math.min(4, hubs.size),
            maxCols: 5,
          })
        : null;
    const hubOffset = hubGrid ? hubGrid.height + effectiveClusterGap : 0;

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
          "elk.spacing.componentComponent": String(Math.max(40, Math.round(110 * spacingScale))),
          "elk.spacing.nodeNode": String(effectiveRowGap),
          "elk.layered.spacing.nodeNodeBetweenLayers": String(effectiveColGap),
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
      for (const c of res.children ?? []) {
        const x = Math.round((c.x ?? 0) + ox);
        const y = Math.round((c.y ?? 0) + oy + hubOffset);
        positions.set(c.id, { x, y });
        maxBottomY = Math.max(maxBottomY, y + (heightByKey.get(c.id) ?? 160));
      }
    }

    if (hubGrid) {
      for (const [k, pos] of hubGrid.positions.entries()) {
        positions.set(k, { x: PADDING + pos.x, y: PADDING + pos.y });
      }
      if (connectedNonHub.length === 0) {
        maxBottomY = Math.max(maxBottomY, PADDING + hubGrid.height);
      }
    }

    if (isolatedNonHub.length > 0) {
      const isoGrid = packGrid(isolatedNonHub, heightByKey, tableWidth, {
        colGap: effectiveIsoColGap,
        rowGap: effectiveGridRowGap,
        minCols: 3,
        maxCols: 6,
      });
      const baseY = maxBottomY + Math.max(40, Math.round(120 * spacingScale));
      for (const [k, pos] of isoGrid.positions.entries()) {
        positions.set(k, { x: PADDING + pos.x, y: baseY + pos.y });
      }
    }
  } else {
    // SMART_2D — Schema-agnostic pure-topology wide 2D clustered layout
    report(22, "Detecting graph communities...");
    const { domainClusters, isolatedClusters } = buildTopologyClusters(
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
        const internalEdges = businessEdges.filter(
          (e) => keySet.has(e.parent) && keySet.has(e.child),
        );
        const elkEdges = internalEdges.map((e, idx) => ({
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
              "elk.stress.desiredEdgeLength": String(Math.max(160, Math.round(320 * Math.min(2.5, spacingScale)))),
              "elk.spacing.nodeNode": String(Math.max(32, Math.round(80 * Math.min(2.5, spacingScale)))),
            },
            children: cluster.keys.map((k) => ({
              id: k,
              width: tableWidth,
              height: heightByKey.get(k) ?? 160,
            })),
            edges: elkEdges,
          });
          for (const ch of elkRes.children ?? []) {
            elkCoords.set(ch.id, { x: ch.x ?? 0, y: ch.y ?? 0 });
          }
        } catch {
          cluster.keys.forEach((k, idx) =>
            elkCoords.set(k, { x: idx % 3, y: Math.floor(idx / 3) }),
          );
        }

        const portEdges = buildPortEdgesForCluster(keySet, relationships, tableByKey);
        const refined = snapAndRefineColumns(
          cluster.keys,
          elkCoords,
          internalEdges,
          portEdges,
          heightByKey,
          tableWidth,
          { colGap: effectiveColGap, rowGap: effectiveRowGap },
        );
        laidOutClusters.push({ ...cluster, ...refined });
      } else {
        const grid = packGrid(cluster.keys, heightByKey, tableWidth, {
          colGap: cluster.kind === "hubs" ? effectiveHubColGap : effectiveIsoColGap,
          rowGap: effectiveGridRowGap,
          minCols: cluster.keys.length === 1 ? 1 : 2,
          maxCols: cluster.kind === "isolated" ? 4 : 3,
        });
        laidOutClusters.push({ ...cluster, ...grid });
      }
    }

    report(88, "Packing 2D workspace map...");
    const orderedClusters = orderClustersByConnectivity(laidOutClusters, allEdges);
    const packed = packClusters2D(orderedClusters, effectiveClusterGap);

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
  resolveFixedOverlaps(
    movableKeys,
    fixedRects,
    heightByKey,
    tableWidth,
    positions,
    Math.min(24, effectiveRowGap),
  );

  let reorderedFieldsById = {};
  if (reorderFields) {
    report(97, "Optimizing field order...");
    reorderedFieldsById = reorderTableFields({
      tables,
      positions,
      relationships,
      freezeTop,
      freezeBottom,
    });
    // Re-align tables vertically with the updated FK field offsets for extra straight 0-bend lines
    if (Object.keys(reorderedFieldsById).length > 0 && mode === "SMART_2D") {
      const updatedTableByKey = new Map();
      for (const t of tables) {
        const key = String(t.id);
        const nextFields = reorderedFieldsById[key];
        updatedTableByKey.set(key, nextFields ? { ...t, fields: nextFields } : t);
      }
      // Group movable tables by X column within each connected vertical band (avoid shifting locked tables)
      const lockedSet = new Set(fixedTables.map((t) => String(t.id)));
      const colGroups = new Map();
      for (const k of movableKeys) {
        const pos = positions.get(k);
        if (!pos) continue;
        const bucketX = Math.round(pos.x / 20) * 20;
        if (!colGroups.has(bucketX)) colGroups.set(bucketX, []);
        colGroups.get(bucketX).push(k);
      }
      const sortedXs = [...colGroups.keys()].sort((a, b) => a - b);
      const colBuckets = sortedXs.map((bx) =>
        colGroups.get(bx).sort((a, b) => (positions.get(a)?.y ?? 0) - (positions.get(b)?.y ?? 0)),
      );
      const reAlignKeys = new Set(movableKeys.filter((k) => !lockedSet.has(k)));
      const updatedPortEdges = buildPortEdgesForCluster(
        reAlignKeys,
        relationships,
        updatedTableByKey,
      );
      // Only re-align single-cluster cohesive schemas so multi-cluster 2D skyline spacing stays intact
      if (stats.clusterCount === 1 && colBuckets.length >= 2) {
        const initY = new Map(movableKeys.map((k) => [k, positions.get(k)?.y ?? 0]));
        const reAligned = alignColumnsForStraightEdges(
          colBuckets,
          updatedPortEdges,
          heightByKey,
          effectiveRowGap,
          initY,
        );
        for (const k of movableKeys) {
          const cur = positions.get(k);
          if (cur && reAligned.yTopOf.has(k)) {
            positions.set(k, { x: cur.x, y: PADDING + reAligned.yTopOf.get(k) });
          }
        }
      }
    }
  }

  const positionsObj = {};
  for (const [k, pos] of positions.entries()) {
    positionsObj[k] = pos;
  }

  report(100, "Done");
  return {
    positions: positionsObj,
    reorderedFields: reorderedFieldsById,
    stats: {
      ...stats,
      reorderedTables: Object.keys(reorderedFieldsById).length,
    },
  };
}
