import { computeLayoutCore } from "./autoLayoutCore";
import { getTableHeight } from "./utils";

const DEFAULT_TABLE_WIDTH = 220;

export async function computeAutoLayout({
  tables = [],
  relationships = [],
  tableWidth = DEFAULT_TABLE_WIDTH,
  showComments = false,
  direction = "SMART_2D",
  mode = null,
  spacingPercent = 100,
  respectLocked = true,
  avoidLabelCollisions = true,
  reorderFields = false,
  freezeTop = ["id"],
  freezeBottom = ["created_at", "updated_at"],
  onProgress = null,
} = {}) {
  const resolvedMode = mode || direction || "SMART_2D";
  const heightsById = {};
  for (const table of tables) {
    if (table.hidden) continue;
    heightsById[String(table.id)] = Math.max(
      96,
      Math.round(getTableHeight(table, tableWidth, showComments, relationships)),
    );
  }

  let result;
  if (typeof Worker !== "undefined") {
    result = await new Promise((resolve, reject) => {
      let worker;
      try {
        worker = new Worker(
          new URL("./autoLayout.worker.js", import.meta.url),
          { type: "module" },
        );
      } catch {
        computeLayoutCore({
          tables,
          relationships,
          heightsById,
          tableWidth,
          mode: resolvedMode,
          spacingPercent,
          respectLocked,
          avoidLabelCollisions,
          reorderFields,
          freezeTop,
          freezeBottom,
          onProgress,
        })
          .then(resolve)
          .catch(reject);
        return;
      }

      worker.onmessage = (event) => {
        const msg = event.data;
        if (msg.type === "progress") {
          onProgress?.({ percent: msg.percent, stage: msg.stage });
        } else if (msg.type === "done") {
          worker.terminate();
          resolve({
            positions: msg.positions,
            reorderedFields: msg.reorderedFields || {},
            stats: msg.stats,
          });
        } else if (msg.type === "error") {
          worker.terminate();
          reject(new Error(msg.message || "Auto-layout worker failed"));
        }
      };

      worker.onerror = (err) => {
        worker.terminate();
        reject(new Error(err?.message || "Auto-layout worker crashed"));
      };

      worker.postMessage({
        tables,
        relationships,
        heightsById,
        tableWidth,
        mode: resolvedMode,
        spacingPercent,
        respectLocked,
        avoidLabelCollisions,
        reorderFields,
        freezeTop,
        freezeBottom,
      });
    });
  } else {
    result = await computeLayoutCore({
      tables,
      relationships,
      heightsById,
      tableWidth,
      mode: resolvedMode,
      spacingPercent,
      respectLocked,
      avoidLabelCollisions,
      reorderFields,
      freezeTop,
      freezeBottom,
      onProgress,
    });
  }

  const positionsById = new Map();
  const reorderedFieldsById = new Map();
  const laidOutTables = tables.map((table) => {
    const key = String(table.id);
    if ((respectLocked && table.locked) || table.hidden) {
      return table;
    }
    const nextPos = result.positions?.[key];
    const nextFields = result.reorderedFields?.[key];
    if (!nextPos && !nextFields) return table;
    if (nextPos) positionsById.set(table.id, nextPos);
    if (nextFields) reorderedFieldsById.set(table.id, nextFields);
    return {
      ...table,
      ...(nextPos ? { x: nextPos.x, y: nextPos.y } : {}),
      ...(nextFields ? { fields: nextFields } : {}),
    };
  });

  return { positionsById, reorderedFieldsById, laidOutTables, stats: result.stats };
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
