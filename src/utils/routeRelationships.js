import { tableFieldHeight, tableHeaderHeight } from "../data/constants";
import {
  getCommentHeight,
  getFieldOffsetY,
  getRelationshipFields,
  getTableHeight,
  getVisibleFieldIndex,
  getVisibleFields,
} from "./utils";

const OBSTACLE_PAD = 12;
const LANE_STEP = 18;
const CORNER_RADIUS = 10;
const CARDINALITY_OFFSET = 20;
const MAX_LABEL_CHARS = 28;
const LABEL_HEIGHT = 16;
const LABEL_CHAR_WIDTH = 6.0;
const BADGE_MIN_DIST = 22;
const MIN_PARALLEL_VERT_GAP = 18;
const MIN_PARALLEL_HORIZ_GAP = 16;

function rectOverlapsRect(a, b, pad = 0) {
  return !(
    a.x + a.width + pad <= b.x ||
    b.x + b.width + pad <= a.x ||
    a.y + a.height + pad <= b.y ||
    b.y + b.height + pad <= a.y
  );
}

function buildLabelRect(cx, cy, width, height) {
  return { x: cx - width / 2, y: cy - height / 2, width, height };
}

function truncateLabel(name) {
  const s = String(name || "").trim();
  if (!s) return "";
  return s.length > MAX_LABEL_CHARS ? `${s.slice(0, MAX_LABEL_CHARS - 1)}…` : s;
}

function segmentIntersectsLabelRect(seg, rect) {
  if (
    seg.maxX < rect.x ||
    seg.minX > rect.x + rect.width ||
    seg.maxY < rect.y ||
    seg.minY > rect.y + rect.height
  ) {
    return false;
  }
  if (seg.horiz) {
    return (
      seg.y1 > rect.y &&
      seg.y1 < rect.y + rect.height &&
      seg.maxX > rect.x &&
      seg.minX < rect.x + rect.width
    );
  }
  if (seg.vert) {
    return (
      seg.x1 > rect.x &&
      seg.x1 < rect.x + rect.width &&
      seg.maxY > rect.y &&
      seg.minY < rect.y + rect.height
    );
  }
  return true;
}

function declumpCardinalityBadges(entries) {
  // Build flat segment list so badges also dodge perpendicular wires of other relationships
  const allSegments = [];
  for (const entry of entries) {
    const pts = entry.points;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const dx = Math.abs(b.x - a.x);
      const dy = Math.abs(b.y - a.y);
      if (dx < 0.5 && dy < 0.5) continue;
      allSegments.push({
        id: entry.id,
        x1: a.x,
        y1: a.y,
        x2: b.x,
        y2: b.y,
        minX: Math.min(a.x, b.x),
        maxX: Math.max(a.x, b.x),
        minY: Math.min(a.y, b.y),
        maxY: Math.max(a.y, b.y),
        horiz: dy < 0.5,
        vert: dx < 0.5,
      });
    }
  }

  const placedBadges = [];
  const countBadgeCollisions = (p) => {
    let hits = 0;
    for (const b of placedBadges) {
      if (Math.hypot(p.x - b.x, p.y - b.y) < BADGE_MIN_DIST) hits += 1;
    }
    return hits;
  };
  const countOtherWireHits = (p, entryId) => {
    const r = { x: p.x - 14, y: p.y - 13, width: 28, height: 26 };
    let hits = 0;
    for (let i = 0; i < allSegments.length; i++) {
      const s = allSegments[i];
      if (s.id === entryId) continue;
      if (segmentIntersectsLabelRect(s, r)) hits += 1;
    }
    return hits;
  };

  const clampDist = (d, totalLen) => {
    if (totalLen <= 24) return Math.max(0, Math.min(totalLen, d));
    return Math.max(12, Math.min(totalLen - 12, d));
  };

  for (const entry of entries) {
    const baseOffset = Math.min(CARDINALITY_OFFSET, Math.max(12, entry.totalLen * 0.2));

    for (const isStart of [true, false]) {
      const key = isStart ? "startCardinality" : "endCardinality";
      const origPt = entry[key];
      let chosen = origPt;
      const origBadgeHits = countBadgeCollisions(origPt);
      const origWireHits = countOtherWireHits(origPt, entry.id);

      if (origBadgeHits > 0 || origWireHits > 0) {
        let bestPt = origPt;
        let bestPenalty = origBadgeHits * 1000 + origWireHits * 200;
        for (const shift of [16, 28, 40, 52, 64, 76, 88, 100]) {
          const dist = isStart
            ? clampDist(baseOffset + shift, entry.totalLen)
            : clampDist(entry.totalLen - baseOffset - shift, entry.totalLen);
          const cand = pointAlongPolyline(entry.points, dist);
          const bHits = countBadgeCollisions(cand);
          const wHits = countOtherWireHits(cand, entry.id);
          const penalty = bHits * 1000 + wHits * 200 + shift * 0.1;
          if (bHits === 0 && wHits === 0) {
            bestPt = cand;
            bestPenalty = 0;
            break;
          }
          if (penalty < bestPenalty) {
            bestPenalty = penalty;
            bestPt = cand;
          }
        }
        chosen = bestPt;
        entry[key] = chosen;
      }

      placedBadges.push({ x: chosen.x, y: chosen.y });
    }
  }

  return placedBadges.map((p) => ({
    x: p.x - 12,
    y: p.y - 10,
    width: 24,
    height: 20,
  }));
}

function separateParallelSegments(entries, allRects, metaById) {
  const autoEntries = entries
    .filter((e) => !e.isCustom && Array.isArray(e.points) && e.points.length >= 4)
    .sort((a, b) => a.totalLen - b.totalLen);

  const dirty = new Set();

  const buildObstacles = (meta, candPoints) => {
    let envMinX = Infinity;
    let envMaxX = -Infinity;
    let envMinY = Infinity;
    let envMaxY = -Infinity;
    for (const p of candPoints) {
      if (p.x < envMinX) envMinX = p.x;
      if (p.x > envMaxX) envMaxX = p.x;
      if (p.y < envMinY) envMinY = p.y;
      if (p.y > envMaxY) envMaxY = p.y;
    }
    envMinX -= 40;
    envMaxX += 40;
    envMinY -= 40;
    envMaxY += 40;
    return allRects.filter(
      (r) =>
        r.id !== meta.sKey &&
        r.id !== meta.eKey &&
        r.right >= envMinX &&
        r.x <= envMaxX &&
        r.bottom >= envMinY &&
        r.y <= envMaxY,
    );
  };

  // Pass 1: separate overlapping / near-overlapping interior vertical segments
  const committedVerts = [];
  const vertOffsets = [18, -18, 36, -36, 54, -54, 72, -72, 90, -90, 108, -108, 126, -126];

  for (const entry of autoEntries) {
    const meta = metaById.get(entry.id);
    if (!meta) continue;
    const pts = entry.points;

    for (let i = 1; i <= pts.length - 3; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if (Math.abs(a.x - b.x) >= 0.5 || Math.abs(a.y - b.y) <= 4) continue;

      const origX = a.x;
      const minY = Math.min(a.y, b.y);
      const maxY = Math.max(a.y, b.y);

      const getConflict = (x) =>
        committedVerts.find(
          (v) =>
            v.id !== entry.id &&
            Math.abs(v.x - x) < MIN_PARALLEL_VERT_GAP &&
            Math.min(v.maxY, maxY) - Math.max(v.minY, minY) > 4,
        );

      let chosenX = origX;
      const firstConflict = getConflict(origX);
      if (firstConflict) {
        const candSet = new Set([
          firstConflict.x + MIN_PARALLEL_VERT_GAP,
          firstConflict.x - MIN_PARALLEL_VERT_GAP,
        ]);
        for (const off of vertOffsets) candSet.add(origX + off);
        const candidates = [...candSet].sort(
          (u, v) => Math.abs(u - origX) - Math.abs(v - origX),
        );

        const isFirstInterior = i === 1;
        const isLastInterior = i === pts.length - 3;
        const startExitRight = origX >= meta.sRect.cx;
        const endExitRight = origX >= meta.eRect.cx;

        for (const candX of candidates) {
          if (isFirstInterior) {
            if (startExitRight && candX < meta.sRect.right + 36) continue;
            if (!startExitRight && candX > meta.sRect.x - 36) continue;
          }
          if (isLastInterior) {
            if (endExitRight && candX < meta.eRect.right + 36) continue;
            if (!endExitRight && candX > meta.eRect.x - 36) continue;
          }
          if (getConflict(candX)) continue;

          const candPoints = pts.map((p, idx) =>
            idx === i || idx === i + 1 ? { x: candX, y: p.y } : p,
          );
          const obstacles = buildObstacles(meta, candPoints);
          if (!polylineHitsObstacles(candPoints, obstacles, OBSTACLE_PAD - 2)) {
            chosenX = Math.round(candX);
            pts[i] = { x: chosenX, y: pts[i].y };
            pts[i + 1] = { x: chosenX, y: pts[i + 1].y };
            dirty.add(entry);
            break;
          }
        }
      }

      committedVerts.push({ id: entry.id, x: chosenX, minY, maxY });
    }
  }

  // Pass 2: separate overlapping / near-overlapping interior horizontal segments
  const committedHorizs = [];
  const horizOffsets = [16, -16, 32, -32, 48, -48, 64, -64, 80, -80, 96, -96];

  for (const entry of autoEntries) {
    const meta = metaById.get(entry.id);
    if (!meta) continue;
    const pts = entry.points;

    for (let i = 1; i <= pts.length - 3; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if (Math.abs(a.y - b.y) >= 0.5 || Math.abs(a.x - b.x) <= 4) continue;

      const origY = a.y;
      const minX = Math.min(a.x, b.x);
      const maxX = Math.max(a.x, b.x);

      const getConflict = (y) =>
        committedHorizs.find(
          (h) =>
            h.id !== entry.id &&
            Math.abs(h.y - y) < MIN_PARALLEL_HORIZ_GAP &&
            Math.min(h.maxX, maxX) - Math.max(h.minX, minX) > 4,
        );

      let chosenY = origY;
      const firstConflict = getConflict(origY);
      if (firstConflict) {
        const candSet = new Set([
          firstConflict.y + MIN_PARALLEL_HORIZ_GAP,
          firstConflict.y - MIN_PARALLEL_HORIZ_GAP,
        ]);
        for (const off of horizOffsets) candSet.add(origY + off);
        const candidates = [...candSet].sort(
          (u, v) => Math.abs(u - origY) - Math.abs(v - origY),
        );

        for (const candY of candidates) {
          if (getConflict(candY)) continue;

          const candPoints = pts.map((p, idx) =>
            idx === i || idx === i + 1 ? { x: p.x, y: candY } : p,
          );
          const obstacles = buildObstacles(meta, candPoints);
          if (!polylineHitsObstacles(candPoints, obstacles, OBSTACLE_PAD - 2)) {
            chosenY = Math.round(candY);
            pts[i] = { x: pts[i].x, y: chosenY };
            pts[i + 1] = { x: pts[i + 1].x, y: chosenY };
            dirty.add(entry);
            break;
          }
        }
      }

      committedHorizs.push({ id: entry.id, y: chosenY, minX, maxX });
    }
  }

  for (const entry of dirty) {
    const simplified = simplifyPoints(entry.points);
    const totalLen = polylineLength(simplified);
    const offset = Math.min(CARDINALITY_OFFSET, Math.max(12, totalLen * 0.2));
    entry.points = simplified;
    entry.totalLen = totalLen;
    entry.startCardinality = pointAlongPolyline(simplified, offset);
    entry.endCardinality = pointAlongPolyline(simplified, Math.max(0, totalLen - offset));
    entry.labelPoint = longestSegmentMidpoint(simplified);
    entry.path = pointsToRoundedSvgPath(simplified, CORNER_RADIUS);
  }
}

function solveLabelPositions(entries, allRects, cardinalityRects = []) {
  // Build flat wire segment list for fast wire-crossing scoring
  const allSegments = [];
  for (const entry of entries) {
    const pts = entry.points;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const dx = Math.abs(b.x - a.x);
      const dy = Math.abs(b.y - a.y);
      if (dx < 0.5 && dy < 0.5) continue;
      allSegments.push({
        id: entry.id,
        x1: a.x,
        y1: a.y,
        x2: b.x,
        y2: b.y,
        minX: Math.min(a.x, b.x),
        maxX: Math.max(a.x, b.x),
        minY: Math.min(a.y, b.y),
        maxY: Math.max(a.y, b.y),
        horiz: dy < 0.5,
        vert: dx < 0.5,
      });
    }
  }

  // Shortest edges get first pick inside tight corridors
  const sorted = [...entries].sort((a, b) => a.totalLen - b.totalLen);
  const placedLabels = [];

  for (const entry of sorted) {
    const labelText = truncateLabel(entry.name);
    if (!labelText) {
      entry.labelText = "";
      entry.labelWidth = 0;
      entry.labelHeight = 0;
      entry.labelOverflow = false;
      continue;
    }

    const labelWidth = Math.max(36, Math.round(labelText.length * LABEL_CHAR_WIDTH + 6));
    const labelHeight = LABEL_HEIGHT;
    const pts = entry.points;
    const mid = entry.labelPoint;

    const candidates = [];
    const horizSegs = [];
    const vertSegs = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (Math.abs(a.y - b.y) < 0.5 && len >= 36) {
        horizSegs.push({ a, b, len });
      } else if (Math.abs(a.x - b.x) < 0.5 && len >= 32) {
        vertSegs.push({ a, b, len });
      }
    }
    horizSegs.sort((u, v) => v.len - u.len);
    vertSegs.sort((u, v) => v.len - u.len);

    // Priority 1: cleanly above / below horizontal segments, then directly on segment
    for (const seg of horizSegs) {
      const ts = seg.len >= 120 ? [0.5, 0.32, 0.68, 0.2, 0.8] : [0.5, 0.3, 0.7];
      for (const t of ts) {
        const cx = seg.a.x + (seg.b.x - seg.a.x) * t;
        const sy = seg.a.y;
        candidates.push({ x: cx, y: sy - 13 });
        candidates.push({ x: cx, y: sy + 13 });
        candidates.push({ x: cx, y: sy });
      }
    }

    // Priority 2: beside vertical segments
    const vertOffset = labelWidth / 2 + 10;
    for (const seg of vertSegs) {
      const ts = seg.len >= 140 ? [0.5, 0.3, 0.7, 0.18, 0.82] : [0.5, 0.32, 0.68];
      for (const t of ts) {
        const sx = seg.a.x;
        const cy = seg.a.y + (seg.b.y - seg.a.y) * t;
        candidates.push({ x: sx + vertOffset, y: cy });
        candidates.push({ x: sx - vertOffset, y: cy });
      }
    }

    // Priority 3: perpendicular nudges off longest segment midpoints + overall corridor midpoint
    for (const seg of [...horizSegs, ...vertSegs].slice(0, 3)) {
      const mx = (seg.a.x + seg.b.x) / 2;
      const my = (seg.a.y + seg.b.y) / 2;
      if (Math.abs(seg.a.y - seg.b.y) < 0.5) {
        for (const dy of [-30, 30, -52, 52, -74, 74]) {
          candidates.push({ x: mx, y: my + dy });
        }
      } else {
        for (const dx of [vertOffset, -vertOffset]) {
          for (const dy of [-30, 30, -52, 52, -74, 74]) {
            candidates.push({ x: mx + dx, y: my + dy });
          }
        }
      }
    }
    const pStart = pts[0];
    const pEnd = pts[pts.length - 1];
    if (pStart && pEnd && Math.abs(pStart.x - pEnd.x) > labelWidth + 36) {
      const cx = (pStart.x + pEnd.x) / 2;
      const cyBase = (pStart.y + pEnd.y) / 2;
      for (const dy of [0, -28, 28, -50, 50, -72, 72]) {
        candidates.push({ x: cx, y: cyBase + dy });
      }
    }

    // Deduplicate candidate positions (rounded to 1px) and compute envelope for fast wire filtering
    const seen = new Set();
    const uniqCandidates = [];
    let envMinX = Infinity;
    let envMaxX = -Infinity;
    let envMinY = Infinity;
    let envMaxY = -Infinity;
    for (const c of candidates) {
      const key = `${Math.round(c.x)},${Math.round(c.y)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const rect = buildLabelRect(c.x, c.y, labelWidth, labelHeight);
      uniqCandidates.push({ x: c.x, y: c.y, rect });
      if (rect.x < envMinX) envMinX = rect.x;
      if (rect.x + rect.width > envMaxX) envMaxX = rect.x + rect.width;
      if (rect.y < envMinY) envMinY = rect.y;
      if (rect.y + rect.height > envMaxY) envMaxY = rect.y + rect.height;
    }

    const nearbyOtherSegs = allSegments.filter(
      (s) =>
        s.id !== entry.id &&
        s.maxX >= envMinX &&
        s.minX <= envMaxX &&
        s.maxY >= envMinY &&
        s.minY <= envMaxY,
    );
    const nearbyTables = allRects.filter(
      (r) =>
        r.right + 18 >= envMinX &&
        r.x - 18 <= envMaxX &&
        r.bottom + 18 >= envMinY &&
        r.y - 18 <= envMaxY,
    );
    const nearbyBadges = cardinalityRects.filter(
      (r) =>
        r.x + r.width + 8 >= envMinX &&
        r.x - 8 <= envMaxX &&
        r.y + r.height + 8 >= envMinY &&
        r.y - 8 <= envMaxY,
    );
    const nearbyLabels = placedLabels.filter(
      (r) =>
        r.x + r.width + 10 >= envMinX &&
        r.x - 10 <= envMaxX &&
        r.y + r.height + 10 >= envMinY &&
        r.y - 10 <= envMaxY,
    );

    const pickBest = (tablePad) => {
      let best = null;
      let bestCrossings = Infinity;
      let bestDist = Infinity;

      for (const cand of uniqCandidates) {
        const rect = cand.rect;
        let blocked = false;
        for (let i = 0; i < nearbyTables.length; i++) {
          if (rectOverlapsRect(rect, nearbyTables[i], tablePad)) {
            blocked = true;
            break;
          }
        }
        if (blocked) continue;
        for (let i = 0; i < nearbyLabels.length; i++) {
          if (rectOverlapsRect(rect, nearbyLabels[i], 10)) {
            blocked = true;
            break;
          }
        }
        if (blocked) continue;
        for (let i = 0; i < nearbyBadges.length; i++) {
          if (rectOverlapsRect(rect, nearbyBadges[i], 8)) {
            blocked = true;
            break;
          }
        }
        if (blocked) continue;

        let crossings = 0;
        for (let i = 0; i < nearbyOtherSegs.length; i++) {
          if (segmentIntersectsLabelRect(nearbyOtherSegs[i], rect)) {
            crossings += 1;
            if (crossings > bestCrossings) break;
          }
        }
        const dist = Math.hypot(cand.x - mid.x, cand.y - mid.y);
        if (
          crossings < bestCrossings ||
          (crossings === bestCrossings && dist < bestDist)
        ) {
          bestCrossings = crossings;
          bestDist = dist;
          best = { x: cand.x, y: cand.y, rect, overflow: false };
          // Fast exit only if 0 crossings and right near midpoint
          if (bestCrossings === 0 && bestDist <= 14) break;
        }
      }
      return best;
    };

    const chosen =
      pickBest(18) ||
      pickBest(10) || {
        x: mid.x,
        y: mid.y,
        rect: buildLabelRect(mid.x, mid.y, labelWidth, labelHeight),
        overflow: true,
      };

    if (!chosen.overflow) {
      placedLabels.push(chosen.rect);
    }

    entry.labelText = labelText;
    entry.labelWidth = labelWidth;
    entry.labelHeight = labelHeight;
    entry.labelPoint = { x: chosen.x, y: chosen.y };
    entry.labelRect = chosen.rect;
    entry.labelOverflow = chosen.overflow;
  }
}

function buildTableRect(table, relationships, tableWidth, showComments) {
  const height = getTableHeight(table, tableWidth, showComments, relationships);
  return {
    id: String(table.id),
    x: table.x,
    y: table.y,
    width: tableWidth,
    height,
    right: table.x + tableWidth,
    bottom: table.y + height,
    cx: table.x + tableWidth / 2,
    cy: table.y + height / 2,
  };
}

function getAnchorY(table, visibleFields, fieldId, relationships, tableWidth, showComments) {
  const idx = getVisibleFieldIndex(table, fieldId, relationships);
  const safeIdx = idx >= 0 ? idx : 0;
  return (
    table.y +
    getFieldOffsetY(visibleFields, safeIdx, tableWidth, showComments) +
    tableHeaderHeight +
    getCommentHeight(table.comment, tableWidth, showComments) +
    tableFieldHeight / 2
  );
}

function segmentHitsRect(x1, y1, x2, y2, rect, pad = OBSTACLE_PAD) {
  const left = rect.x - pad;
  const right = rect.right + pad;
  const top = rect.y - pad;
  const bottom = rect.bottom + pad;

  if (Math.abs(y1 - y2) < 0.5) {
    const minX = Math.min(x1, x2);
    const maxX = Math.max(x1, x2);
    return y1 > top && y1 < bottom && maxX > left && minX < right;
  }
  if (Math.abs(x1 - x2) < 0.5) {
    const minY = Math.min(y1, y2);
    const maxY = Math.max(y1, y2);
    return x1 > left && x1 < right && maxY > top && minY < bottom;
  }
  return false;
}

function polylineHitsObstacles(points, obstacles, pad = OBSTACLE_PAD) {
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5) continue;
    for (const rect of obstacles) {
      if (segmentHitsRect(a.x, a.y, b.x, b.y, rect, pad)) {
        return true;
      }
    }
  }
  return false;
}

function polylineLength(points) {
  let len = 0;
  for (let i = 0; i < points.length - 1; i++) {
    len += Math.hypot(points[i + 1].x - points[i].x, points[i + 1].y - points[i].y);
  }
  return len;
}

function dedupeAdjacentPoints(rawPoints) {
  const points = [];
  for (const p of rawPoints) {
    const last = points[points.length - 1];
    if (last && Math.hypot(last.x - p.x, last.y - p.y) < 0.5) {
      continue;
    }
    points.push({ x: p.x, y: p.y });
  }
  return points;
}

function simplifyPoints(rawPoints) {
  const points = [];
  for (const p of rawPoints) {
    const last = points[points.length - 1];
    if (last && Math.abs(last.x - p.x) < 0.5 && Math.abs(last.y - p.y) < 0.5) {
      continue;
    }
    points.push({ x: p.x, y: p.y });
    while (points.length >= 3) {
      const a = points[points.length - 3];
      const b = points[points.length - 2];
      const c = points[points.length - 1];
      const sameX = Math.abs(a.x - b.x) < 0.5 && Math.abs(b.x - c.x) < 0.5;
      const sameY = Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - c.y) < 0.5;
      if (sameX || sameY) {
        points.splice(points.length - 2, 1);
      } else {
        break;
      }
    }
  }
  return points;
}

export function pointsToRoundedSvgPath(
  rawPoints,
  radius = CORNER_RADIUS,
  { preserveCollinear = false } = {},
) {
  const points = preserveCollinear
    ? dedupeAdjacentPoints(rawPoints)
    : simplifyPoints(rawPoints);
  if (points.length < 2) return "";
  if (points.length === 2) {
    return `M ${points[0].x} ${points[0].y} L ${points[1].x} ${points[1].y}`;
  }

  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const next = points[i + 1];

    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const len1 = Math.hypot(dx1, dy1);
    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;
    const len2 = Math.hypot(dx2, dy2);

    const cross =
      len1 > 0 && len2 > 0 ? Math.abs(dx1 * dy2 - dy1 * dx2) / (len1 * len2) : 0;
    const r = Math.min(radius, len1 / 2, len2 / 2);
    if (r < 1 || cross < 0.02) {
      d += ` L ${curr.x} ${curr.y}`;
      continue;
    }

    const startX = curr.x - (dx1 / len1) * r;
    const startY = curr.y - (dy1 / len1) * r;
    const endX = curr.x + (dx2 / len2) * r;
    const endY = curr.y + (dy2 / len2) * r;

    d += ` L ${startX} ${startY} Q ${curr.x} ${curr.y} ${endX} ${endY}`;
  }
  const last = points[points.length - 1];
  d += ` L ${last.x} ${last.y}`;
  return d;
}

function pointAlongPolyline(points, distanceFromStart) {
  let remaining = distanceFromStart;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 0.001) continue;
    if (remaining <= len) {
      const t = remaining / len;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    remaining -= len;
  }
  return points[points.length - 1];
}

function longestSegmentMidpoint(points) {
  let bestLen = -1;
  let best = points[0];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len > bestLen) {
      bestLen = len;
      best = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    }
  }
  return best;
}

function computeCandidateYCorridors(obstacles, allRects, y1, y2, laneOffset) {
  const candidates = new Set();
  if (obstacles.length === 0) return [y1];

  const minTop = Math.min(...obstacles.map((r) => r.y));
  const maxBottom = Math.max(...obstacles.map((r) => r.bottom));

  // Above and below the obstructing cluster
  candidates.add(minTop - 32 - laneOffset);
  candidates.add(maxBottom + 32 + laneOffset);

  // Horizontal gaps between vertical intervals of all tables
  const sortedByY = [...allRects].sort((a, b) => a.y - b.y);
  for (let i = 0; i < sortedByY.length; i++) {
    const bottom = sortedByY[i].bottom;
    let nearestNextTop = Infinity;
    for (let j = 0; j < sortedByY.length; j++) {
      if (sortedByY[j].y > bottom + 24 && sortedByY[j].y < nearestNextTop) {
        nearestNextTop = sortedByY[j].y;
      }
    }
    if (Number.isFinite(nearestNextTop)) {
      const gapMid = (bottom + nearestNextTop) / 2;
      candidates.add(gapMid);
    }
    candidates.add(sortedByY[i].y - 28 - laneOffset * 0.5);
    candidates.add(bottom + 28 + laneOffset * 0.5);
  }

  return [...candidates]
    .sort((a, b) => {
      const distA = Math.abs(a - y1) + Math.abs(a - y2);
      const distB = Math.abs(b - y1) + Math.abs(b - y2);
      return distA - distB;
    })
    .slice(0, 16);
}

function computeCandidateXCorridors(allRects, x1, x2) {
  const minX = Math.min(x1, x2);
  const maxX = Math.max(x1, x2);
  const candidates = new Set([(x1 + x2) / 2]);

  for (const r of allRects) {
    const left = r.x - 24;
    const right = r.right + 24;
    if (left >= minX && left <= maxX) candidates.add(left);
    if (right >= minX && right <= maxX) candidates.add(right);
  }

  // Midpoints between table columns
  const sortedByX = [...allRects].sort((a, b) => a.x - b.x);
  for (let i = 0; i < sortedByX.length; i++) {
    const right = sortedByX[i].right;
    let nextLeft = Infinity;
    for (const r of sortedByX) {
      if (r.x > right + 28 && r.x < nextLeft) nextLeft = r.x;
    }
    if (Number.isFinite(nextLeft)) {
      const mid = (right + nextLeft) / 2;
      if (mid >= minX && mid <= maxX) candidates.add(mid);
    }
  }

  return [...candidates]
    .sort((a, b) => Math.abs(a - (x1 + x2) / 2) - Math.abs(b - (x1 + x2) / 2))
    .slice(0, 16);
}

/**
 * Globally routes all single-column relationships around table bounding boxes,
 * spreading parallel edges into non-overlapping lanes and handling self-loops cleanly.
 */
export function routeRelationships({
  tables = [],
  relationships = [],
  tableWidth = 220,
  showComments = false,
} = {}) {
  const result = new Map();
  const visibleTables = tables.filter((t) => !t.hidden);
  const tableByKey = new Map();
  const rectByKey = new Map();
  const visibleFieldsByKey = new Map();

  for (const table of visibleTables) {
    const key = String(table.id);
    tableByKey.set(key, table);
    rectByKey.set(key, buildTableRect(table, relationships, tableWidth, showComments));
    visibleFieldsByKey.set(key, getVisibleFields(table, relationships));
  }

  const allRects = [...rectByKey.values()];

  // Collect metadata & bucket parallel edges so lanes spread cleanly
  const items = [];
  const corridorBuckets = new Map();
  const selfLoopCount = new Map();

  for (const rel of relationships) {
    const pairs = getRelationshipFields(rel);
    if (pairs.length > 1) continue; // Composite FKs handled by calcCompositePath

    const sKey = String(rel.startTableId);
    const eKey = String(rel.endTableId);
    const sTable = tableByKey.get(sKey);
    const eTable = tableByKey.get(eKey);
    if (!sTable || !eTable) continue;

    const sRect = rectByKey.get(sKey);
    const eRect = rectByKey.get(eKey);
    const y1 = getAnchorY(
      sTable,
      visibleFieldsByKey.get(sKey),
      rel.startFieldId,
      relationships,
      tableWidth,
      showComments,
    );
    const y2 = getAnchorY(
      eTable,
      visibleFieldsByKey.get(eKey),
      rel.endFieldId,
      relationships,
      tableWidth,
      showComments,
    );

    if (Array.isArray(rel.waypoints) && rel.waypoints.length > 0) {
      items.push({ rel, sKey, eKey, sRect, eRect, y1, y2, mode: "custom" });
      continue;
    }

    if (sKey === eKey) {
      const idx = selfLoopCount.get(sKey) ?? 0;
      selfLoopCount.set(sKey, idx + 1);
      items.push({ rel, sKey, eKey, sRect, eRect, y1, y2, mode: "self", selfIdx: idx });
      continue;
    }

    let mode = "right_to_left";
    let bucketKey = "";
    let yL = y1;
    let yR = y2;
    let corridorLeft = sRect.right;
    let corridorRight = eRect.x;
    if (sRect.right + 28 <= eRect.x) {
      mode = "lr";
      corridorLeft = sRect.right;
      corridorRight = eRect.x;
      yL = y1;
      yR = y2;
      bucketKey = `corridor:${Math.round(corridorLeft / 40)}:${Math.round(corridorRight / 40)}`;
    } else if (eRect.right + 28 <= sRect.x) {
      mode = "rl";
      corridorLeft = eRect.right;
      corridorRight = sRect.x;
      yL = y2;
      yR = y1;
      bucketKey = `corridor:${Math.round(corridorLeft / 40)}:${Math.round(corridorRight / 40)}`;
    } else {
      mode = "stacked";
      bucketKey = `st:${Math.round(Math.max(sRect.right, eRect.right) / 40)}`;
    }

    const item = {
      rel,
      sKey,
      eKey,
      sRect,
      eRect,
      y1,
      y2,
      yL,
      yR,
      corridorLeft,
      corridorRight,
      mode,
      bucketKey,
      laneIndex: 0,
      laneCount: 1,
    };
    items.push(item);

    if (!corridorBuckets.has(bucketKey)) corridorBuckets.set(bucketKey, []);
    corridorBuckets.get(bucketKey).push(item);
  }

  // Exact crossing-minimizing lane ordering per unified corridor (2-opt swaps)
  const strictlyBetween = (v, a, b) =>
    v > Math.min(a, b) + 1 && v < Math.max(a, b) - 1;
  const corridorPairCrossings = (leftItem, rightItem) =>
    (strictlyBetween(rightItem.yL, leftItem.yL, leftItem.yR) ? 1 : 0) +
    (strictlyBetween(leftItem.yR, rightItem.yL, rightItem.yR) ? 1 : 0);
  const totalBucketCrossings = (bucket) => {
    let total = 0;
    for (let i = 0; i < bucket.length; i++) {
      for (let j = i + 1; j < bucket.length; j++) {
        total += corridorPairCrossings(bucket[i], bucket[j]);
      }
    }
    return total;
  };

  for (const [bKey, bucket] of corridorBuckets.entries()) {
    if (bKey.startsWith("corridor:") && bucket.length >= 2) {
      // Initial heuristic: upward-sloping lines left, downward-sloping lines right
      bucket.sort((a, b) => (a.yL - a.yR) - (b.yL - b.yR) || (a.yL + a.yR) - (b.yL + b.yR));
      let bestCross = totalBucketCrossings(bucket);
      for (let pass = 0; pass < 6 && bestCross > 0; pass++) {
        let improved = false;
        for (let i = 0; i < bucket.length - 1; i++) {
          [bucket[i], bucket[i + 1]] = [bucket[i + 1], bucket[i]];
          const nextCross = totalBucketCrossings(bucket);
          if (nextCross < bestCross) {
            bestCross = nextCross;
            improved = true;
          } else {
            [bucket[i], bucket[i + 1]] = [bucket[i + 1], bucket[i]];
          }
        }
        if (!improved) break;
      }
    } else {
      bucket.sort((a, b) => a.y1 + a.y2 - (b.y1 + b.y2));
    }
    for (let i = 0; i < bucket.length; i++) {
      bucket[i].laneIndex = i;
      bucket[i].laneCount = bucket.length;
    }
  }

  // Track used bypass corridor offsets so stacked bypasses don't collide
  const usedCorridorCounts = new Map();
  const metaById = new Map();

  for (const item of items) {
    const { rel, sKey, eKey, sRect, eRect, y1, y2, mode } = item;
    let rawPoints;

    if (mode === "custom") {
      const firstWp = rel.waypoints[0];
      const lastWp = rel.waypoints[rel.waypoints.length - 1];
      const startAnchor = {
        x: firstWp.x >= sRect.cx ? sRect.right : sRect.x,
        y: y1,
      };
      const endAnchor = {
        x: lastWp.x >= eRect.cx ? eRect.right : eRect.x,
        y: y2,
      };
      const customPoints = [
        startAnchor,
        ...rel.waypoints.map((p) => ({ x: p.x, y: p.y })),
        endAnchor,
      ];
      const totalLen = polylineLength(customPoints);
      const offset = Math.min(CARDINALITY_OFFSET, Math.max(12, totalLen * 0.2));
      const startCardinality = pointAlongPolyline(customPoints, offset);
      const endCardinality = pointAlongPolyline(
        customPoints,
        Math.max(0, totalLen - offset),
      );
      const labelPoint = longestSegmentMidpoint(customPoints);
      const path = pointsToRoundedSvgPath(customPoints, CORNER_RADIUS, {
        preserveCollinear: true,
      });

      result.set(rel.id, {
        id: rel.id,
        name: rel.name || "",
        path,
        points: customPoints,
        totalLen,
        labelPoint,
        startCardinality,
        endCardinality,
        labelText: "",
        labelWidth: 0,
        labelHeight: 0,
        labelRect: null,
        labelOverflow: false,
        isCustom: true,
      });
      continue;
    }

    if (mode === "self") {
      const loopX = sRect.right + 32 + item.selfIdx * 22;
      const safeY2 = Math.abs(y1 - y2) < 12 ? y1 + 26 : y2;
      rawPoints = [
        { x: sRect.right, y: y1 },
        { x: loopX, y: y1 },
        { x: loopX, y: safeY2 },
        { x: sRect.right, y: safeY2 },
      ];
    } else {
      // Envelope-bounded obstacle subset keeps routing fast even at 200+ edges
      const envMinX = Math.min(sRect.x, eRect.x) - 80;
      const envMaxX = Math.max(sRect.right, eRect.right) + 80;
      const envMinY = Math.min(sRect.y, eRect.y) - 80;
      const envMaxY = Math.max(sRect.bottom, eRect.bottom) + 80;
      const obstacles = allRects.filter(
        (r) =>
          r.id !== sKey &&
          r.id !== eKey &&
          r.right >= envMinX &&
          r.x <= envMaxX &&
          r.bottom >= envMinY &&
          r.y <= envMaxY,
      );
      const corridorWidth =
        mode === "lr" || mode === "rl"
          ? Math.max(0, item.corridorRight - item.corridorLeft)
          : 160;
      const laneStep =
        mode === "lr" || mode === "rl"
          ? Math.min(
              26,
              Math.max(
                12,
                Math.floor(Math.max(24, corridorWidth - 104) / Math.max(1, item.laneCount)),
              ),
            )
          : Math.min(
              LANE_STEP,
              Math.max(8, Math.floor(110 / Math.max(1, item.laneCount))),
            );
      const centeredLane = item.laneIndex - (item.laneCount - 1) / 2;
      const laneOffset = centeredLane * laneStep;
      const positiveLane = Math.min(140, item.laneIndex * laneStep);

      let sx, ex, dir1, dir2;
      if (mode === "lr") {
        sx = sRect.right;
        ex = eRect.x;
        dir1 = 1;
        dir2 = -1;
      } else if (mode === "rl") {
        sx = sRect.x;
        ex = eRect.right;
        dir1 = -1;
        dir2 = 1;
      } else {
        // Vertically stacked / overlapping horizontally: start outside cardinality badges (+46)
        const rightChannelX = Math.max(sRect.right, eRect.right) + 46 + positiveLane;
        const leftChannelX = Math.min(sRect.x, eRect.x) - 46 - positiveLane;
        const outerRightX = Math.max(...allRects.map((r) => r.right)) + 48 + positiveLane;
        const outerLeftX = Math.min(...allRects.map((r) => r.x)) - 48 - positiveLane;

        const stackedCandidates = [
          [
            { x: sRect.right, y: y1 },
            { x: rightChannelX, y: y1 },
            { x: rightChannelX, y: y2 },
            { x: eRect.right, y: y2 },
          ],
          [
            { x: sRect.x, y: y1 },
            { x: leftChannelX, y: y1 },
            { x: leftChannelX, y: y2 },
            { x: eRect.x, y: y2 },
          ],
        ];

        // Add clear vertical gap corridors between/outside tables
        for (const cx of [outerRightX, outerLeftX]) {
          const isRight = cx >= Math.max(sRect.right, eRect.right);
          const sxSide = isRight ? sRect.right : sRect.x;
          const exSide = isRight ? eRect.right : eRect.x;
          stackedCandidates.push([
            { x: sxSide, y: y1 },
            { x: cx, y: y1 },
            { x: cx, y: y2 },
            { x: exSide, y: y2 },
          ]);
        }

        const clear = stackedCandidates.find(
          (cand) => !polylineHitsObstacles(cand, obstacles, OBSTACLE_PAD - 2),
        );
        if (clear) {
          rawPoints = clear;
        } else {
          // 5-segment escape via clear horizontal corridor around adjacent obstructing table
          const sRight = sRect.right;
          const eRight = eRect.right;
          const stubX1 = sRight + 24;
          const stubX2 = eRight + 24;
          const yCandidates = computeCandidateYCorridors(
            obstacles,
            allRects,
            y1,
            y2,
            positiveLane,
          );
          let bestEscape = null;
          let bestLen = Infinity;
          for (const cy of yCandidates) {
            const cand = [
              { x: sRight, y: y1 },
              { x: stubX1, y: y1 },
              { x: stubX1, y: cy },
              { x: outerRightX, y: cy },
              { x: outerRightX, y: y2 },
              { x: eRight, y: y2 },
            ];
            if (!polylineHitsObstacles(cand, obstacles, OBSTACLE_PAD - 2)) {
              const len = polylineLength(cand);
              if (len < bestLen) {
                bestLen = len;
                bestEscape = cand;
              }
            }
          }
          // Try left-side escape too if shorter or right failed
          for (const cy of yCandidates) {
            const cand = [
              { x: sRect.x, y: y1 },
              { x: sRect.x - 24, y: y1 },
              { x: sRect.x - 24, y: cy },
              { x: outerLeftX, y: cy },
              { x: outerLeftX, y: y2 },
              { x: eRect.x, y: y2 },
            ];
            if (!polylineHitsObstacles(cand, obstacles, OBSTACLE_PAD - 2)) {
              const len = polylineLength(cand);
              if (len < bestLen) {
                bestLen = len;
                bestEscape = cand;
              }
            }
          }
          rawPoints = bestEscape || stackedCandidates[0];
        }
      }

      if (!rawPoints) {
        const directMid = (sx + ex) / 2 + laneOffset;
        const padEdge = corridorWidth >= 96 ? 44 : 18;
        const clampedMid =
          dir1 === 1
            ? Math.max(sx + padEdge, Math.min(ex - padEdge, directMid))
            : Math.min(sx - padEdge, Math.max(ex + padEdge, directMid));

        // 1. Direct horizontal line when fields align closely and nothing blocks
        if (Math.abs(y1 - y2) <= 2) {
          const straight = [
            { x: sx, y: y1 },
            { x: ex, y: y2 },
          ];
          if (!polylineHitsObstacles(straight, obstacles)) {
            rawPoints = straight;
          }
        }

        // 2. Clean 3-segment Z-route through midpoint lane
        if (!rawPoints) {
          const zRoute = [
            { x: sx, y: y1 },
            { x: clampedMid, y: y1 },
            { x: clampedMid, y: y2 },
            { x: ex, y: y2 },
          ];
          if (!polylineHitsObstacles(zRoute, obstacles)) {
            rawPoints = zRoute;
          }
        }

        // 3. Try shifting vertical spine X to a clear gap between tables
        if (!rawPoints) {
          const xCandidates = computeCandidateXCorridors(allRects, sx, ex);
          for (const cx of xCandidates) {
            const shiftedX = cx + laneOffset * 0.6;
            const okBounds =
              dir1 === 1
                ? shiftedX > sx + 12 && shiftedX < ex - 12
                : shiftedX < sx - 12 && shiftedX > ex + 12;
            if (!okBounds) continue;
            const cand = [
              { x: sx, y: y1 },
              { x: shiftedX, y: y1 },
              { x: shiftedX, y: y2 },
              { x: ex, y: y2 },
            ];
            if (!polylineHitsObstacles(cand, obstacles)) {
              rawPoints = cand;
              break;
            }
          }
        }

        // 4. 5-segment bypass around intermediate obstructing tables using horizontal corridors
        if (!rawPoints) {
          const stubPad = Math.min(42 + Math.min(32, positiveLane * 0.6), Math.max(24, Math.abs(ex - sx) * 0.25));
          const stubX1 = sx + dir1 * stubPad;
          const stubX2 = ex + dir2 * stubPad;
          const yCandidates = computeCandidateYCorridors(
            obstacles,
            allRects,
            y1,
            y2,
            positiveLane,
          );

          let bestRoute = null;
          let bestLen = Infinity;
          for (const baseCy of yCandidates) {
            const bucket = Math.round(baseCy / 20);
            const usedCount = usedCorridorCounts.get(bucket) ?? 0;
            const cy = baseCy + (usedCount % 2 === 0 ? 1 : -1) * Math.ceil(usedCount / 2) * 10;
            const cand = [
              { x: sx, y: y1 },
              { x: stubX1, y: y1 },
              { x: stubX1, y: cy },
              { x: stubX2, y: cy },
              { x: stubX2, y: y2 },
              { x: ex, y: y2 },
            ];
            if (!polylineHitsObstacles(cand, obstacles, OBSTACLE_PAD - 2)) {
              const len = polylineLength(cand);
              if (len < bestLen) {
                bestLen = len;
                bestRoute = { points: cand, bucket };
              }
            }
          }

          if (bestRoute) {
            usedCorridorCounts.set(
              bestRoute.bucket,
              (usedCorridorCounts.get(bestRoute.bucket) ?? 0) + 1,
            );
            rawPoints = bestRoute.points;
          } else {
            // Safe outer fallback above or below the whole diagram
            const minAllY = Math.min(...allRects.map((r) => r.y));
            const fallbackY = minAllY - 40 - positiveLane;
            rawPoints = [
              { x: sx, y: y1 },
              { x: stubX1, y: y1 },
              { x: stubX1, y: fallbackY },
              { x: stubX2, y: fallbackY },
              { x: stubX2, y: y2 },
              { x: ex, y: y2 },
            ];
          }
        }
      }
    }

    const simplified = simplifyPoints(rawPoints);
    const totalLen = polylineLength(simplified);
    const offset = Math.min(CARDINALITY_OFFSET, Math.max(12, totalLen * 0.2));
    const startCardinality = pointAlongPolyline(simplified, offset);
    const endCardinality = pointAlongPolyline(simplified, Math.max(0, totalLen - offset));
    const labelPoint = longestSegmentMidpoint(simplified);
    const path = pointsToRoundedSvgPath(simplified, CORNER_RADIUS);

    metaById.set(rel.id, { sKey, eKey, sRect, eRect });
    result.set(rel.id, {
      id: rel.id,
      name: rel.name || "",
      path,
      points: simplified,
      totalLen,
      labelPoint,
      startCardinality,
      endCardinality,
      labelText: "",
      labelWidth: 0,
      labelHeight: 0,
      labelRect: null,
      labelOverflow: false,
      isCustom: false,
    });
  }

  // Separate overlapping / near-overlapping parallel vertical & horizontal segments,
  // then de-clump cardinality badges and solve collision-free label positions
  const entries = [...result.values()];
  separateParallelSegments(entries, allRects, metaById);
  const cardinalityRects = declumpCardinalityBadges(entries);
  solveLabelPositions(entries, allRects, cardinalityRects);

  return result;
}
