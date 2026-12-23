import {
  tableColorStripHeight,
  tableFieldHeight,
  tableHeaderHeight,
} from "../data/constants";

const TABLE_WIDTH = 220;
const GAP_X = 72;
const GAP_Y = 48;
const PADDING = 48;

function estimateTableHeight(table) {
  const fieldCount = Array.isArray(table.fields) ? table.fields.length : 0;
  return fieldCount * (tableFieldHeight + 1) + tableHeaderHeight + tableColorStripHeight;
}

/**
 * Fast, lightweight wide 2D grid placement used on import so tables never stack
 * at (0, 0) while leaving full auto-layout strictly manual (button / Ctrl+Shift+L).
 */
export function arrangeTables(diagram) {
  const tables = diagram?.tables ?? [];
  if (tables.length === 0) return;

  const cols = Math.max(2, Math.min(10, Math.ceil(Math.sqrt(tables.length * 1.5))));
  const actualCols = Math.min(cols, tables.length);
  const colY = new Array(actualCols).fill(PADDING);

  for (const table of tables) {
    let bestCol = 0;
    for (let c = 1; c < actualCols; c++) {
      if (colY[c] < colY[bestCol]) bestCol = c;
    }
    table.x = Math.round(PADDING + bestCol * (TABLE_WIDTH + GAP_X));
    table.y = Math.round(colY[bestCol]);
    colY[bestCol] += estimateTableHeight(table) + GAP_Y;
  }
}
