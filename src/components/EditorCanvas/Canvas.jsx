import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Slot } from "../../context/ExtensionsContext";
import {
  Action,
  Cardinality,
  Constraint,
  darkBgTheme,
  ObjectType,
  Tab,
  gridSize,
  gridCircleRadius,
  minAreaSize,
  State,
  noteWidth,
} from "../../data/constants";
import { Toast } from "@douyinfe/semi-ui";
import Table from "./Table";
import Area from "./Area";
import Relationship, { RelationshipLabelLayer } from "./Relationship";
import Note from "./Note";
import {
  useCanvas,
  useSettings,
  useTransform,
  useDiagram,
  useUndoRedo,
  useSelect,
  useAreas,
  useNotes,
  useLayout,
  useSaveState,
  useCollab,
} from "../../hooks";
import { useTranslation } from "react-i18next";
import { areFieldsCompatible, getTableHeight } from "../../utils/utils";
import { getRectFromEndpoints, isInsideRect } from "../../utils/rect";
import { routeRelationships } from "../../utils/routeRelationships";
import { nanoid } from "nanoid";

function materializeWaypoints(rel, routed) {
  if (Array.isArray(rel?.waypoints) && rel.waypoints.length > 0) {
    return rel.waypoints.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }));
  }
  const pts = routed?.points;
  if (Array.isArray(pts) && pts.length >= 3) {
    return pts.slice(1, -1).map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }));
  }
  return [];
}

function projectPointOntoSegment(px, py, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) {
    return { x: Math.round(a.x), y: Math.round(a.y) };
  }
  const t = Math.max(0.05, Math.min(0.95, ((px - a.x) * dx + (py - a.y) * dy) / lenSq));
  return {
    x: Math.round(a.x + dx * t),
    y: Math.round(a.y + dy * t),
  };
}

function pruneDuplicateWaypoints(waypoints) {
  const out = [];
  for (const p of waypoints || []) {
    const pt = { x: Math.round(p.x), y: Math.round(p.y) };
    const last = out[out.length - 1];
    if (last && Math.hypot(last.x - pt.x, last.y - pt.y) < 1) continue;
    out.push(pt);
  }
  return out;
}

function buildSegmentDragPlan(rel, routed, segmentIndex, diagramPos) {
  const pts = routed?.points || [];
  const N = pts.length;
  if (N < 2 || segmentIndex < 0 || segmentIndex >= N - 1) return null;

  const a = pts[segmentIndex];
  const b = pts[segmentIndex + 1];
  const isHoriz = Math.abs(a.y - b.y) <= 1;
  const isVert = Math.abs(a.x - b.x) <= 1;
  const startWaypoints = materializeWaypoints(rel, routed);

  // Interior segment between two existing waypoints
  if (segmentIndex >= 1 && segmentIndex <= N - 3) {
    return {
      dragBaseWaypoints: startWaypoints,
      idxA: segmentIndex - 1,
      idxB: segmentIndex,
      axis: isHoriz ? "y" : isVert ? "x" : "both",
    };
  }

  // Direct 2-point line (no waypoints yet)
  if (N === 2) {
    if (isHoriz) {
      const dir = b.x >= a.x ? 1 : -1;
      const stub = Math.min(28, Math.max(12, Math.abs(b.x - a.x) * 0.2));
      const sx = Math.round(a.x + dir * stub);
      const ex = Math.round(b.x - dir * stub);
      return {
        dragBaseWaypoints: [
          { x: sx, y: Math.round(a.y) },
          { x: sx, y: Math.round(a.y) },
          { x: ex, y: Math.round(b.y) },
          { x: ex, y: Math.round(b.y) },
        ],
        idxA: 1,
        idxB: 2,
        axis: "y",
      };
    }
    const mid = projectPointOntoSegment(diagramPos.x, diagramPos.y, a, b);
    return {
      dragBaseWaypoints: [mid],
      idxA: 0,
      idxB: 0,
      axis: "both",
    };
  }

  // First segment attached to start table
  if (segmentIndex === 0) {
    if (isHoriz) {
      const dir = b.x >= a.x ? 1 : -1;
      const stubX = Math.round(
        a.x + dir * Math.min(24, Math.max(12, Math.abs(b.x - a.x) * 0.35)),
      );
      return {
        dragBaseWaypoints: [
          { x: stubX, y: Math.round(a.y) },
          { x: stubX, y: Math.round(a.y) },
          ...startWaypoints,
        ],
        idxA: 1,
        idxB: 2,
        axis: "y",
      };
    }
    return {
      dragBaseWaypoints: startWaypoints,
      idxA: 0,
      idxB: 0,
      axis: isVert ? "x" : "both",
    };
  }

  // Last segment attached to end table
  if (isHoriz) {
    const dir = a.x >= b.x ? 1 : -1;
    const stubX = Math.round(
      b.x + dir * Math.min(24, Math.max(12, Math.abs(a.x - b.x) * 0.35)),
    );
    return {
      dragBaseWaypoints: [
        ...startWaypoints,
        { x: stubX, y: Math.round(b.y) },
        { x: stubX, y: Math.round(b.y) },
      ],
      idxA: startWaypoints.length - 1,
      idxB: startWaypoints.length,
      axis: "y",
    };
  }
  return {
    dragBaseWaypoints: startWaypoints,
    idxA: startWaypoints.length - 1,
    idxB: startWaypoints.length - 1,
    axis: isVert ? "x" : "both",
  };
}

const DiagramScene = memo(function DiagramScene({
  areas,
  relationships,
  tables,
  notes,
  routedRelationships,
  draggingRelId,
  setAreaResize,
  setAreaInitDimensions,
  setHoveredTable,
  handleGripField,
  setLinkingLine,
  onElementPointerDown,
  onSegmentPointerDown,
  onSegmentDoubleClick,
  onSegmentContextMenu,
  onWaypointPointerDown,
  onWaypointDoubleClick,
  onWaypointContextMenu,
  onEditRelationship,
  onSelectRelationship,
}) {
  return (
    <>
      {areas.map((a) => (
        <Area
          key={a.id}
          data={a}
          setResize={setAreaResize}
          setInitDimensions={setAreaInitDimensions}
          onPointerDown={() => onElementPointerDown(a, ObjectType.AREA)}
        />
      ))}
      {relationships.map((e) => (
        <Relationship
          key={e.id}
          data={e}
          routed={routedRelationships.get(e.id)}
          showInlineLabel={!routedRelationships.get(e.id)}
          isDraggingThis={draggingRelId === e.id}
          onSegmentPointerDown={onSegmentPointerDown}
          onSegmentDoubleClick={onSegmentDoubleClick}
          onSegmentContextMenu={onSegmentContextMenu}
          onWaypointPointerDown={onWaypointPointerDown}
          onWaypointDoubleClick={onWaypointDoubleClick}
          onWaypointContextMenu={onWaypointContextMenu}
        />
      ))}
      {tables.map((table) => (
        <Table
          key={table.id}
          tableData={table}
          setHoveredTable={setHoveredTable}
          handleGripField={handleGripField}
          setLinkingLine={setLinkingLine}
          onPointerDown={() => onElementPointerDown(table, ObjectType.TABLE)}
        />
      ))}
      <RelationshipLabelLayer
        relationships={relationships}
        routedRelationships={routedRelationships}
        onEditRelationship={onEditRelationship}
        onSelectRelationship={onSelectRelationship}
      />
      <Slot name="svg-overlay" />
      {notes.map((n) => (
        <Note
          key={n.id}
          data={n}
          onPointerDown={() => onElementPointerDown(n, ObjectType.NOTE)}
        />
      ))}
    </>
  );
});

export default function Canvas() {
  const { t } = useTranslation();

  const canvasRef = useRef(null);
  const {
    canvas: { viewBox },
    coords,
    pointer,
  } = useCanvas();

  const {
    tables,
    updateTable,
    relationships,
    addRelationship,
    updateRelationship,
    deleteRelationship,
    database,
  } = useDiagram();
  const { setSaveState } = useSaveState();
  const { areas, updateArea } = useAreas();
  const { notes, updateNote } = useNotes();
  const { layout } = useLayout();
  const { settings } = useSettings();
  const { setUndoStack, setRedoStack } = useUndoRedo();
  const { transform, setTransform } = useTransform();
  const {
    selectedElement,
    setSelectedElement,
    bulkSelectedElements,
    setBulkSelectedElements,
  } = useSelect();
  const {
    acquireTableLocks,
    emitAwareness,
    isTableLockedByOther,
    releaseTableLocks,
    tableLocks,
  } = useCollab();

  const [relDragPreview, setRelDragPreview] = useState(null);
  const [relContextMenu, setRelContextMenu] = useState(null);
  const relDragRef = useRef(null);

  const effectiveRelationships = useMemo(() => {
    if (!relDragPreview) return relationships;
    return relationships.map((r) =>
      r.id === relDragPreview.relId
        ? { ...r, waypoints: relDragPreview.waypoints }
        : r,
    );
  }, [relationships, relDragPreview]);

  const routedRelationships = useMemo(
    () =>
      routeRelationships({
        tables,
        relationships: effectiveRelationships,
        tableWidth: settings.tableWidth,
        showComments: settings.showComments,
      }),
    [tables, effectiveRelationships, settings.tableWidth, settings.showComments],
  );

  const notDragging = {
    id: -1,
    type: ObjectType.NONE,
    grabOffset: { x: 0, y: 0 },
  };
  const [dragging, setDragging] = useState(notDragging);
  const [linking, setLinking] = useState(false);
  const [linkingLine, setLinkingLine] = useState({
    startTableId: -1,
    startFieldId: -1,
    endTableId: -1,
    endFieldId: -1,
    startX: 0,
    startY: 0,
    endX: 0,
    endY: 0,
  });
  const [hoveredTable, setHoveredTable] = useState({
    tableId: null,
    fieldId: null,
  });
  const [areaResize, setAreaResize] = useState({ id: -1, dir: "none" });
  const [areaInitDimensions, setAreaInitDimensions] = useState({
    x: 0,
    y: 0,
    width: 0,
    height: 0,
  });
  const [bulkSelectRect, setBulkSelectRect] = useState({
    x1: 0,
    y1: 0,
    x2: 0,
    y2: 0,
    show: false,
    ctrlKey: false,
    metaKey: false,
  });

  // High-frequency interaction refs (never trigger React re-renders per pixel)
  const transformRef = useRef(transform);
  transformRef.current = transform;

  const elementPointerDownRef = useRef(null);
  const pointerDownActiveRef = useRef(false);
  const dragLockIdsRef = useRef([]);
  const lastLinkingRef = useRef(false);
  const spacePressedRef = useRef(false);

  const panRef = useRef({
    active: false,
    button: -1,
    pointerId: null,
    startClientX: 0,
    startClientY: 0,
    panStartX: 0,
    panStartY: 0,
    latestX: 0,
    latestY: 0,
    moved: false,
  });
  const panRafRef = useRef(null);

  const wheelBatchRef = useRef({
    raf: null,
    dx: 0,
    dy: 0,
    zoomDelta: 0,
    lastClientX: 0,
    lastClientY: 0,
  });

  const onElementPointerDown = useCallback((element, type) => {
    elementPointerDownRef.current = { element, type };
  }, []);

  useEffect(() => {
    const isEditable = (target) => {
      if (!target) return false;
      const tag = target.tagName;
      return (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        target.isContentEditable
      );
    };

    const onKeyDown = (e) => {
      if (e.code === "Space" && !isEditable(e.target) && !spacePressedRef.current) {
        spacePressedRef.current = true;
        if (!panRef.current.active) pointer.setStyle("grab");
      }
      if (e.key === "Escape") {
        setRelContextMenu(null);
        if (relDragRef.current) {
          const { pointerId, moved } = relDragRef.current;
          relDragRef.current = null;
          setRelDragPreview(null);
          if (moved) {
            try {
              if (pointerId !== null) {
                canvasRef.current?.releasePointerCapture?.(pointerId);
              }
            } catch {
              // Ignore
            }
          }
          pointer.setStyle(spacePressedRef.current ? "grab" : "default");
        }
      }
    };
    const onKeyUp = (e) => {
      if (e.code === "Space") {
        spacePressedRef.current = false;
        if (!panRef.current.active) pointer.setStyle("default");
      }
    };
    const onBlur = () => {
      spacePressedRef.current = false;
      setRelContextMenu(null);
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [pointer]);

  useEffect(() => {
    if (!relContextMenu) return;
    const dismiss = (e) => {
      if (e?.target?.closest?.("[data-rel-ctx-menu]")) return;
      setRelContextMenu(null);
    };
    window.addEventListener("pointerdown", dismiss, { capture: true });
    window.addEventListener("wheel", dismiss, { capture: true, passive: true });
    window.addEventListener("blur", dismiss);
    return () => {
      window.removeEventListener("pointerdown", dismiss, { capture: true });
      window.removeEventListener("wheel", dismiss, { capture: true });
      window.removeEventListener("blur", dismiss);
    };
  }, [relContextMenu]);

  const commitRelationshipWaypoints = useCallback(
    (rel, nextWaypoints, label, overrideOrigWaypoints = undefined) => {
      const prevRaw =
        overrideOrigWaypoints !== undefined
          ? overrideOrigWaypoints
          : rel?.waypoints;
      const prevNormalized =
        Array.isArray(prevRaw) && prevRaw.length > 0
          ? prevRaw.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }))
          : undefined;
      const cleaned = Array.isArray(nextWaypoints)
        ? pruneDuplicateWaypoints(nextWaypoints)
        : [];
      const normalized = cleaned.length > 0 ? cleaned : undefined;

      updateRelationship(rel.id, { waypoints: normalized });
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.EDIT,
          element: ObjectType.RELATIONSHIP,
          rid: rel.id,
          undo: { waypoints: prevNormalized },
          redo: { waypoints: normalized },
          message: label,
        },
      ]);
      setRedoStack([]);
      setSelectedElement((prev) => ({
        ...prev,
        element: ObjectType.RELATIONSHIP,
        id: rel.id,
        open: false,
      }));
    },
    [updateRelationship, setUndoStack, setRedoStack, setSelectedElement],
  );

  const handleAddWaypoint = useCallback(
    (rel, routed, segmentIndex, diagramPos) => {
      const pts = routed?.points;
      if (!Array.isArray(pts) || segmentIndex < 0 || segmentIndex >= pts.length - 1) {
        return;
      }
      const inserted = projectPointOntoSegment(
        diagramPos.x,
        diagramPos.y,
        pts[segmentIndex],
        pts[segmentIndex + 1],
      );
      const next = materializeWaypoints(rel, routed);
      next.splice(segmentIndex, 0, inserted);
      commitRelationshipWaypoints(rel, next, "Add relationship node");
    },
    [commitRelationshipWaypoints],
  );

  const handleDeleteWaypoint = useCallback(
    (rel, routed, waypointIndex) => {
      const next = materializeWaypoints(rel, routed).filter(
        (_, i) => i !== waypointIndex,
      );
      commitRelationshipWaypoints(rel, next, "Delete relationship node");
    },
    [commitRelationshipWaypoints],
  );

  const handleResetWaypoints = useCallback(
    (rel) => {
      commitRelationshipWaypoints(rel, undefined, "Reset relationship route");
    },
    [commitRelationshipWaypoints],
  );

  const handleEditRelationship = useCallback(
    (rel) => {
      if (!layout.sidebar) {
        setSelectedElement((prev) => ({
          ...prev,
          element: ObjectType.RELATIONSHIP,
          id: rel.id,
          open: true,
        }));
      } else {
        setSelectedElement((prev) => ({
          ...prev,
          currentTab: Tab.RELATIONSHIPS,
          element: ObjectType.RELATIONSHIP,
          id: rel.id,
          open: true,
        }));
        if (selectedElement.currentTab !== Tab.RELATIONSHIPS) return;
        document
          .getElementById(`scroll_ref_${rel.id}`)
          ?.scrollIntoView({ behavior: "smooth" });
      }
    },
    [layout.sidebar, selectedElement.currentTab, setSelectedElement],
  );

  const handleSelectRelationship = useCallback(
    (rel) => {
      setSelectedElement((prev) => ({
        ...prev,
        element: ObjectType.RELATIONSHIP,
        id: rel.id,
        open: false,
      }));
    },
    [setSelectedElement],
  );

  const handleSegmentPointerDown = useCallback(
    (e, rel, routed, segmentIndex) => {
      if (e.button !== 0 || layout.readOnly) return;
      e.stopPropagation();
      setRelContextMenu(null);
      setSelectedElement((prev) => ({
        ...prev,
        element: ObjectType.RELATIONSHIP,
        id: rel.id,
        open: false,
      }));
      const diagramPos = coords.getPointerFromEvent(e).diagram;
      const plan = buildSegmentDragPlan(rel, routed, segmentIndex, diagramPos);
      if (!plan) return;
      const origWaypoints =
        Array.isArray(rel.waypoints) && rel.waypoints.length > 0
          ? rel.waypoints.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }))
          : undefined;

      // Do NOT capture pointer here — defer setPointerCapture until >3px drag so dblclick fires cleanly on <line>
      relDragRef.current = {
        kind: "segment",
        rel,
        relId: rel.id,
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startDiagramX: diagramPos.x,
        startDiagramY: diagramPos.y,
        origWaypoints,
        dragBaseWaypoints: plan.dragBaseWaypoints,
        idxA: plan.idxA,
        idxB: plan.idxB,
        axis: plan.axis,
        moved: false,
        latestWaypoints: null,
      };
    },
    [layout.readOnly, coords, setSelectedElement],
  );

  const handleSegmentDoubleClick = useCallback(
    (e, rel, routed, segmentIndex) => {
      if (layout.readOnly) return;
      const diagramPos = coords.getPointerFromEvent(e).diagram;
      handleAddWaypoint(rel, routed, segmentIndex, diagramPos);
    },
    [layout.readOnly, coords, handleAddWaypoint],
  );

  const handleSegmentContextMenu = useCallback(
    (e, rel, routed, segmentIndex) => {
      const diagramPos = coords.getPointerFromEvent(e).diagram;
      setSelectedElement((prev) => ({
        ...prev,
        element: ObjectType.RELATIONSHIP,
        id: rel.id,
        open: false,
      }));
      setRelContextMenu({
        kind: "segment",
        x: Math.min(e.clientX, window.innerWidth - 230),
        y: Math.min(e.clientY, window.innerHeight - 190),
        rel,
        routed,
        segmentIndex,
        diagramPos,
      });
    },
    [coords, setSelectedElement],
  );

  const handleWaypointPointerDown = useCallback(
    (e, rel, routed, waypointIndex) => {
      if (e.button !== 0 || layout.readOnly) return;
      e.stopPropagation();
      setRelContextMenu(null);
      setSelectedElement((prev) => ({
        ...prev,
        element: ObjectType.RELATIONSHIP,
        id: rel.id,
        open: false,
      }));
      const startWaypoints = materializeWaypoints(rel, routed);
      if (waypointIndex < 0 || waypointIndex >= startWaypoints.length) return;
      const origWaypoints =
        Array.isArray(rel.waypoints) && rel.waypoints.length > 0
          ? rel.waypoints.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }))
          : undefined;
      const diagramPos = coords.getPointerFromEvent(e).diagram;

      // Do NOT capture pointer here — defer setPointerCapture until >3px drag so dblclick fires cleanly on <circle>
      relDragRef.current = {
        kind: "waypoint",
        rel,
        relId: rel.id,
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startDiagramX: diagramPos.x,
        startDiagramY: diagramPos.y,
        origWaypoints,
        startWaypoints,
        fullPoints: routed.points,
        waypointIndex,
        moved: false,
        latestWaypoints: null,
      };
    },
    [layout.readOnly, coords, setSelectedElement],
  );

  const handleWaypointDoubleClick = useCallback(
    (e, rel, routed, waypointIndex) => {
      if (layout.readOnly) return;
      handleDeleteWaypoint(rel, routed, waypointIndex);
    },
    [layout.readOnly, handleDeleteWaypoint],
  );

  const handleWaypointContextMenu = useCallback(
    (e, rel, routed, waypointIndex) => {
      setSelectedElement((prev) => ({
        ...prev,
        element: ObjectType.RELATIONSHIP,
        id: rel.id,
        open: false,
      }));
      setRelContextMenu({
        kind: "waypoint",
        x: Math.min(e.clientX, window.innerWidth - 230),
        y: Math.min(e.clientY, window.innerHeight - 160),
        rel,
        routed,
        waypointIndex,
      });
    },
    [setSelectedElement],
  );

  useEffect(() => {
    if (linking) {
      emitAwareness({
        linking: {
          startX: linkingLine.startX,
          startY: linkingLine.startY,
          endX: linkingLine.endX,
          endY: linkingLine.endY,
        },
      });
      lastLinkingRef.current = true;
    } else if (lastLinkingRef.current) {
      emitAwareness({ linking: null });
      lastLinkingRef.current = false;
    }
  }, [
    linking,
    linkingLine.startX,
    linkingLine.startY,
    linkingLine.endX,
    linkingLine.endY,
    emitAwareness,
  ]);

  const isSameElement = (el1, el2) =>
    el1.id === el2.id && el1.type === el2.type;

  const isDragging = () =>
    dragging.type !== ObjectType.NONE && dragging.id !== -1;

  const didDrag = () => {
    if (!isDragging() || bulkSelectedElements.length === 0) return false;
    const { currentCoords, initialCoords } = bulkSelectedElements[0];
    return (
      currentCoords.x !== initialCoords.x || currentCoords.y !== initialCoords.y
    );
  };

  const didResize = (id) => {
    const area = areas[id];
    if (!area) return false;
    return !(
      area.x === areaInitDimensions.x &&
      area.y === areaInitDimensions.y &&
      area.width === areaInitDimensions.width &&
      area.height === areaInitDimensions.height
    );
  };

  const collectSelectedElements = () => {
    const rect = getRectFromEndpoints(bulkSelectRect);
    const elements = [];
    const shouldAddElement = (elementRect, element) =>
      isInsideRect(elementRect, rect) &&
      ((!bulkSelectRect.ctrlKey && !bulkSelectRect.metaKey) ||
        !bulkSelectedElements.some((el) => isSameElement(el, element)));

    tables.forEach((table) => {
      if (table.locked) return;
      const element = {
        id: table.id,
        type: ObjectType.TABLE,
        currentCoords: { x: table.x, y: table.y },
        initialCoords: { x: table.x, y: table.y },
      };
      const tableRect = {
        x: table.x,
        y: table.y,
        width: settings.tableWidth,
        height: getTableHeight(
          table,
          settings.tableWidth,
          settings.showComments,
          relationships,
        ),
      };
      if (shouldAddElement(tableRect, element)) elements.push(element);
    });

    areas.forEach((area) => {
      if (area.locked) return;
      const element = {
        id: area.id,
        type: ObjectType.AREA,
        currentCoords: { x: area.x, y: area.y },
        initialCoords: { x: area.x, y: area.y },
      };
      const areaRect = {
        x: area.x,
        y: area.y,
        width: area.width,
        height: area.height,
      };
      if (shouldAddElement(areaRect, element)) elements.push(element);
    });

    notes.forEach((note) => {
      if (note.locked) return;
      const element = {
        id: note.id,
        type: ObjectType.NOTE,
        currentCoords: { x: note.x, y: note.y },
        initialCoords: { x: note.x, y: note.y },
      };
      const noteRect = {
        x: note.x,
        y: note.y,
        width: note.width ?? noteWidth,
        height: note.height,
      };
      if (shouldAddElement(noteRect, element)) elements.push(element);
    });

    if (bulkSelectRect.ctrlKey || bulkSelectRect.metaKey) {
      setBulkSelectedElements([...bulkSelectedElements, ...elements]);
    } else {
      setBulkSelectedElements(elements);
    }
  };

  const handlePointerDownOnElement = (e, { element, type }, diagramPos) => {
    if (selectedElement.open && !layout.sidebar) return;
    if (!e.isPrimary) return;

    if (!element.locked || !(e.ctrlKey || e.metaKey)) {
      setSelectedElement((prev) => ({
        ...prev,
        element: type,
        id: element.id,
        open: false,
      }));
    }

    if (element.locked) {
      if (!(e.ctrlKey || e.metaKey)) setBulkSelectedElements([]);
      return;
    }

    setBulkSelectRect((prev) => ({ ...prev, show: false }));

    const elementInBulk = {
      id: element.id,
      type,
      currentCoords: { x: element.x, y: element.y },
      initialCoords: { x: element.x, y: element.y },
    };

    const isSelected = bulkSelectedElements.some((el) =>
      isSameElement(el, elementInBulk),
    );

    if (e.ctrlKey || e.metaKey) {
      if (isSelected) {
        if (bulkSelectedElements.length > 1) {
          setBulkSelectedElements(
            bulkSelectedElements.filter(
              (el) => !isSameElement(el, elementInBulk),
            ),
          );
          setSelectedElement({
            ...selectedElement,
            element: ObjectType.NONE,
            id: -1,
            open: false,
          });
        }
      } else {
        setBulkSelectedElements([...bulkSelectedElements, elementInBulk]);
      }
      setDragging(notDragging);
      return;
    }

    if (!isSelected) setBulkSelectedElements([elementInBulk]);
    setDragging({
      id: element.id,
      type,
      grabOffset: {
        x: diagramPos.x - element.x,
        y: diagramPos.y - element.y,
      },
    });
  };

  const coordinatesAfterSnappingToGrid = ({ x, y }) => {
    if (settings.snapToGrid) {
      return {
        x: Math.round(x / gridSize) * gridSize,
        y: Math.round(y / gridSize) * gridSize,
      };
    }
    return { x, y };
  };

  const flushPan = useCallback(() => {
    panRafRef.current = null;
    if (!panRef.current.active) return;
    const { latestX, latestY } = panRef.current;
    setTransform((prev) => ({ ...prev, pan: { x: latestX, y: latestY } }));
  }, [setTransform]);

  const handlePointerMove = (e) => {
    if (!e.isPrimary) return;

    // 1. Panning takes priority and bypasses React state until rAF flush
    if (panRef.current.active) {
      const p = panRef.current;
      const zoom = transformRef.current.zoom;
      const dx = (p.startClientX - e.clientX) / zoom;
      const dy = (p.startClientY - e.clientY) / zoom;
      if (Math.abs(e.clientX - p.startClientX) > 2 || Math.abs(e.clientY - p.startClientY) > 2) {
        p.moved = true;
      }
      p.latestX = p.panStartX + dx;
      p.latestY = p.panStartY + dy;
      if (panRafRef.current === null) {
        panRafRef.current = window.requestAnimationFrame(flushPan);
      }
      return;
    }

    // 2. Relationship segment / waypoint drag
    if (relDragRef.current) {
      const d = relDragRef.current;
      if (!d.moved) {
        if (
          Math.hypot(e.clientX - d.startClientX, e.clientY - d.startClientY) <= 3
        ) {
          return;
        }
        d.moved = true;
        try {
          canvasRef.current?.setPointerCapture?.(d.pointerId);
        } catch {
          // Ignore
        }
      }
      const diagramPos = coords.getPointerFromEvent(e).diagram;
      if (d.kind === "waypoint") {
        let nx = diagramPos.x;
        let ny = diagramPos.y;
        if (settings.snapToGrid) {
          nx = Math.round(nx / gridSize) * gridSize;
          ny = Math.round(ny / gridSize) * gridSize;
        } else {
          // Soft orthogonal snap (6px) to neighboring polyline points
          const prevPt = d.fullPoints?.[d.waypointIndex];
          const nextPt = d.fullPoints?.[d.waypointIndex + 2];
          if (prevPt && Math.abs(nx - prevPt.x) < 6) nx = prevPt.x;
          else if (nextPt && Math.abs(nx - nextPt.x) < 6) nx = nextPt.x;
          if (prevPt && Math.abs(ny - prevPt.y) < 6) ny = prevPt.y;
          else if (nextPt && Math.abs(ny - nextPt.y) < 6) ny = nextPt.y;
          nx = Math.round(nx);
          ny = Math.round(ny);
        }
        const nextWaypoints = d.startWaypoints.map((p, i) =>
          i === d.waypointIndex ? { x: nx, y: ny } : p,
        );
        d.latestWaypoints = nextWaypoints;
        setRelDragPreview({ relId: d.relId, waypoints: nextWaypoints });
      } else {
        const dx = diagramPos.x - d.startDiagramX;
        const dy = diagramPos.y - d.startDiagramY;
        const base = d.dragBaseWaypoints;
        const nextWaypoints = base.map((p, i) => {
          if (i !== d.idxA && i !== d.idxB) return p;
          let nx = d.axis === "x" || d.axis === "both" ? p.x + dx : p.x;
          let ny = d.axis === "y" || d.axis === "both" ? p.y + dy : p.y;
          if (settings.snapToGrid) {
            if (d.axis === "x" || d.axis === "both") {
              nx = Math.round(nx / gridSize) * gridSize;
            }
            if (d.axis === "y" || d.axis === "both") {
              ny = Math.round(ny / gridSize) * gridSize;
            }
          } else {
            nx = Math.round(nx);
            ny = Math.round(ny);
          }
          return { x: nx, y: ny };
        });
        d.latestWaypoints = nextWaypoints;
        setRelDragPreview({ relId: d.relId, waypoints: nextWaypoints });
      }
      return;
    }

    if (selectedElement.open && !layout.sidebar) return;
    if (layout.readOnly) return;

    const diagramPos = coords.getPointerFromEvent(e).diagram;

    if (linking) {
      setLinkingLine((prev) => ({
        ...prev,
        endX: diagramPos.x,
        endY: diagramPos.y,
      }));
      return;
    }

    if (isDragging()) {
      const { x: mainElementFinalX, y: mainElementFinalY } =
        coordinatesAfterSnappingToGrid({
          x: diagramPos.x - dragging.grabOffset.x,
          y: diagramPos.y - dragging.grabOffset.y,
        });

      const found = bulkSelectedElements.find((el) =>
        isSameElement(el, dragging),
      );
      if (!found) return;

      const deltaX = mainElementFinalX - found.currentCoords.x;
      const deltaY = mainElementFinalY - found.currentCoords.y;

      const newBulkSelectedElements = [];
      bulkSelectedElements.forEach((el) => {
        const elementFinalCoords = {
          x: el.currentCoords.x + deltaX,
          y: el.currentCoords.y + deltaY,
        };
        if (el.type === ObjectType.TABLE) {
          updateTable(el.id, { ...elementFinalCoords });
        }
        if (el.type === ObjectType.AREA) {
          updateArea(el.id, { ...elementFinalCoords });
        }
        if (el.type === ObjectType.NOTE) {
          updateNote(el.id, { ...elementFinalCoords });
        }
        newBulkSelectedElements.push({
          ...el,
          currentCoords: elementFinalCoords,
        });
      });

      setBulkSelectedElements(newBulkSelectedElements);
      return;
    }

    if (areaResize.id !== -1) {
      if (areaResize.dir === "none") return;
      let newDims = { ...areaInitDimensions };
      const { x, y } = coordinatesAfterSnappingToGrid(diagramPos);

      switch (areaResize.dir) {
        case "br":
          newDims.width = x - areaInitDimensions.x;
          newDims.height = y - areaInitDimensions.y;
          break;
        case "tl":
          newDims.x = x;
          newDims.y = y;
          newDims.width = areaInitDimensions.width - (x - areaInitDimensions.x);
          newDims.height = areaInitDimensions.height - (y - areaInitDimensions.y);
          break;
        case "tr":
          newDims.y = y;
          newDims.width = x - areaInitDimensions.x;
          newDims.height = areaInitDimensions.height - (y - areaInitDimensions.y);
          break;
        case "bl":
          newDims.x = x;
          newDims.width = areaInitDimensions.width - (x - areaInitDimensions.x);
          newDims.height = y - areaInitDimensions.y;
          break;
      }

      if (newDims.width <= minAreaSize) {
        newDims.width = minAreaSize;
        if (areaResize.dir === "tl" || areaResize.dir === "bl") {
          newDims.x = areaInitDimensions.x + areaInitDimensions.width - minAreaSize;
        }
      }

      if (newDims.height <= minAreaSize) {
        newDims.height = minAreaSize;
        if (areaResize.dir === "tl" || areaResize.dir === "tr") {
          newDims.y = areaInitDimensions.y + areaInitDimensions.height - minAreaSize;
        }
      }

      updateArea(areaResize.id, { ...newDims });
      return;
    }

    if (bulkSelectRect.show) {
      setBulkSelectRect((prev) => ({
        ...prev,
        x2: diagramPos.x,
        y2: diagramPos.y,
      }));
    }
  };

  const handlePointerDown = async (e) => {
    if (!e.isPrimary) return;

    const isMouseLeftButton = e.button === 0;
    const isMouseMiddleButton = e.button === 1;

    // Middle-click drag or Space + Left-click drag ALWAYS pans — even over tables.
    // Right-click is reserved for context menus.
    if (isMouseMiddleButton || (isMouseLeftButton && spacePressedRef.current)) {
      e.preventDefault();
      setRelContextMenu(null);
      elementPointerDownRef.current = null;
      canvasRef.current?.setPointerCapture?.(e.pointerId);
      panRef.current = {
        active: true,
        button: e.button,
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        panStartX: transformRef.current.pan.x,
        panStartY: transformRef.current.pan.y,
        latestX: transformRef.current.pan.x,
        latestY: transformRef.current.pan.y,
        moved: false,
      };
      pointer.setStyle("grabbing");
      return;
    }

    if (
      selectedElement.element === ObjectType.TABLE &&
      selectedElement.open &&
      !layout.sidebar
    ) {
      return;
    }

    if (!isMouseLeftButton) return;

    setRelContextMenu(null);
    pointerDownActiveRef.current = true;
    const diagramPos = coords.getPointerFromEvent(e).diagram;
    const pointerDownElement = elementPointerDownRef.current;
    elementPointerDownRef.current = null;

    // Empty-canvas Left-click drag pans the view (Shift/Ctrl/Cmd + LMB drag does marquee selection)
    if (
      pointerDownElement === null &&
      !e.shiftKey &&
      !e.ctrlKey &&
      !e.metaKey
    ) {
      canvasRef.current?.setPointerCapture?.(e.pointerId);
      panRef.current = {
        active: true,
        button: 0,
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        panStartX: transformRef.current.pan.x,
        panStartY: transformRef.current.pan.y,
        latestX: transformRef.current.pan.x,
        latestY: transformRef.current.pan.y,
        moved: false,
      };
      pointer.setStyle("grabbing");
      return;
    }

    setBulkSelectRect({
      x1: diagramPos.x,
      y1: diagramPos.y,
      x2: diagramPos.x,
      y2: diagramPos.y,
      show: pointerDownElement === null || !pointerDownElement.element.locked,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
    });

    if (pointerDownElement !== null) {
      if (
        pointerDownElement.type === ObjectType.TABLE &&
        !pointerDownElement.element.locked
      ) {
        const clickedTableId = pointerDownElement.element.id;
        if (isTableLockedByOther(clickedTableId)) {
          const lock = tableLocks[clickedTableId];
          Toast.warning(
            t("collaboration_table_lock_denied", {
              name: lock?.displayName ?? t("collaboration_participant"),
            }),
          );
          handlePointerDownOnElement(
            e,
            {
              ...pointerDownElement,
              element: { ...pointerDownElement.element, locked: true },
            },
            diagramPos,
          );
          return;
        }

        const clickedTableIsSelected = bulkSelectedElements.some(
          (item) =>
            item.type === ObjectType.TABLE && item.id === clickedTableId,
        );
        const tableIds = clickedTableIsSelected
          ? bulkSelectedElements
              .filter((item) => item.type === ObjectType.TABLE)
              .map((item) => item.id)
          : [clickedTableId];
        if (!(await acquireTableLocks(tableIds))) {
          Toast.warning(t("collaboration_table_lock_unavailable"));
          return;
        }
        if (!pointerDownActiveRef.current) {
          releaseTableLocks(tableIds);
          return;
        }
        dragLockIdsRef.current = tableIds;
      }
      handlePointerDownOnElement(e, pointerDownElement, diagramPos);
    }
    pointer.setStyle("crosshair");
  };

  const handlePointerUp = (e) => {
    if (!e.isPrimary) return;
    pointerDownActiveRef.current = false;

    if (relDragRef.current) {
      const d = relDragRef.current;
      relDragRef.current = null;
      setRelDragPreview(null);
      if (d.moved) {
        try {
          if (d.pointerId !== null) {
            canvasRef.current?.releasePointerCapture?.(d.pointerId);
          }
        } catch {
          // Ignore if capture was already released
        }
      }
      if (d.moved && d.latestWaypoints) {
        commitRelationshipWaypoints(
          d.rel,
          d.latestWaypoints,
          d.kind === "waypoint"
            ? "Move relationship node"
            : "Move relationship segment",
          d.origWaypoints,
        );
      }
      pointer.setStyle(spacePressedRef.current ? "grab" : "default");
      return;
    }

    if (panRef.current.active) {
      if (panRafRef.current !== null) {
        window.cancelAnimationFrame(panRafRef.current);
        panRafRef.current = null;
      }
      const { moved, button, latestX, latestY, pointerId } = panRef.current;
      panRef.current.active = false;
      panRef.current.pointerId = null;
      try {
        if (pointerId !== null) {
          canvasRef.current?.releasePointerCapture?.(pointerId);
        }
      } catch {
        // Ignore if capture was already released
      }
      if (moved) {
        setTransform((prev) => ({
          ...prev,
          pan: { x: latestX, y: latestY },
        }));
        setSaveState(State.SAVING);
      } else if (button === 0) {
        setSelectedElement((prev) => ({
          ...prev,
          element: ObjectType.NONE,
          id: -1,
          open: false,
        }));
        setBulkSelectedElements([]);
        setRelContextMenu(null);
      }
      pointer.setStyle(spacePressedRef.current ? "grab" : "default");
      return;
    }

    if (selectedElement.open && !layout.sidebar) return;

    const diagramPos = coords.getPointerFromEvent(e).diagram;

    if (didDrag()) {
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.MOVE,
          bulk: true,
          message: t("bulk_update"),
          elements: bulkSelectedElements.map((el) => ({
            id: el.id,
            type: el.type,
            undo: el.initialCoords,
            redo: el.currentCoords,
          })),
        },
      ]);
      setRedoStack([]);
      setBulkSelectedElements((prev) =>
        prev.map((el) => ({
          ...el,
          initialCoords: { ...el.currentCoords },
        })),
      );
    }

    if (bulkSelectRect.show) {
      setBulkSelectRect((prev) => ({
        ...prev,
        x2: diagramPos.x,
        y2: diagramPos.y,
        show: false,
      }));
      if (!isDragging()) {
        collectSelectedElements();
      }
    }
    setDragging(notDragging);
    if (dragLockIdsRef.current.length > 0) {
      const tableIds = dragLockIdsRef.current;
      dragLockIdsRef.current = [];
      window.setTimeout(() => releaseTableLocks(tableIds), 2_000);
    }

    pointer.setStyle(spacePressedRef.current ? "grab" : "default");

    if (linking) handleLinking();
    setLinking(false);

    if (areaResize.id !== -1 && didResize(areaResize.id)) {
      setUndoStack((prev) => [
        ...prev,
        {
          action: Action.EDIT,
          element: ObjectType.AREA,
          aid: areaResize.id,
          undo: {
            ...areas[areaResize.id],
            x: areaInitDimensions.x,
            y: areaInitDimensions.y,
            width: areaInitDimensions.width,
            height: areaInitDimensions.height,
          },
          redo: areas[areaResize.id],
          message: t("edit_area", {
            areaName: areas[areaResize.id].name,
            extra: "[resize]",
          }),
        },
      ]);
      setRedoStack([]);
    }
    setAreaResize({ id: -1, dir: "none" });
    setAreaInitDimensions({ x: 0, y: 0, width: 0, height: 0 });
  };

  const handleGripField = useCallback(() => {
    panRef.current.active = false;
    setDragging({ id: -1, type: ObjectType.NONE, grabOffset: { x: 0, y: 0 } });
    setLinking(true);
  }, []);

  const getCardinality = (startField, endField) => {
    const startIsUnique = startField.unique || startField.primary;
    const endIsUnique = endField.unique || endField.primary;
    if (startIsUnique && endIsUnique) return Cardinality.ONE_TO_ONE;
    if (startIsUnique && !endIsUnique) return Cardinality.ONE_TO_MANY;
    if (!startIsUnique && endIsUnique) return Cardinality.MANY_TO_ONE;
    return Cardinality.ONE_TO_ONE;
  };

  const handleLinking = () => {
    if (hoveredTable.tableId === null) return;
    if (hoveredTable.fieldId === null) return;

    const { fields: startTableFields, name: startTableName } = tables.find(
      (t) => t.id === linkingLine.startTableId,
    );
    const startField = startTableFields.find(
      (f) => f.id === linkingLine.startFieldId,
    );
    const { fields: endTableFields, name: endTableName } = tables.find(
      (t) => t.id === hoveredTable.tableId,
    );
    const endField = endTableFields.find((f) => f.id === hoveredTable.fieldId);

    if (!areFieldsCompatible(database, startField.type, endField.type)) {
      Toast.info(t("cannot_connect"));
      return;
    }
    if (
      linkingLine.startTableId === hoveredTable.tableId &&
      linkingLine.startFieldId === hoveredTable.fieldId
    )
      return;

    const cardinality = getCardinality(startField, endField);

    const newRelationship = {
      ...linkingLine,
      cardinality,
      endTableId: hoveredTable.tableId,
      endFieldId: hoveredTable.fieldId,
      fields: [
        {
          startFieldId: linkingLine.startFieldId,
          endFieldId: hoveredTable.fieldId,
        },
      ],
      updateConstraint: Constraint.NONE,
      deleteConstraint: Constraint.NONE,
      name: `fk_${startTableName}_${startField.name}_${endTableName}`,
      id: nanoid(),
    };
    delete newRelationship.startX;
    delete newRelationship.startY;
    delete newRelationship.endX;
    delete newRelationship.endY;
    addRelationship(newRelationship);
  };

  const flushWheel = useCallback(() => {
    const batch = wheelBatchRef.current;
    batch.raf = null;

    const dx = batch.dx;
    const dy = batch.dy;
    const zoomDelta = batch.zoomDelta;
    const clientX = batch.lastClientX;
    const clientY = batch.lastClientY;

    batch.dx = 0;
    batch.dy = 0;
    batch.zoomDelta = 0;

    if (zoomDelta !== 0) {
      const svgEl = canvasRef.current;
      const bounds = svgEl?.getBoundingClientRect();
      const clamped = Math.max(-240, Math.min(240, zoomDelta));
      const factor = Math.exp(-clamped * 0.004);

      setTransform((prev) => {
        const nextZoom = Math.max(0.02, Math.min(5, prev.zoom * factor));
        if (!bounds || bounds.width === 0 || bounds.height === 0) {
          return { ...prev, zoom: nextZoom };
        }
        // Keep the diagram point under the cursor fixed during zoom
        const sx = clientX - bounds.left;
        const sy = clientY - bounds.top;
        const offsetX = sx - bounds.width / 2;
        const offsetY = sy - bounds.height / 2;
        const worldX = prev.pan.x + offsetX / prev.zoom;
        const worldY = prev.pan.y + offsetY / prev.zoom;
        return {
          zoom: nextZoom,
          pan: {
            x: worldX - offsetX / nextZoom,
            y: worldY - offsetY / nextZoom,
          },
        };
      });
    } else if (dx !== 0 || dy !== 0) {
      setTransform((prev) => ({
        ...prev,
        pan: {
          x: prev.pan.x + dx / prev.zoom,
          y: prev.pan.y + dy / prev.zoom,
        },
      }));
    }
  }, [setTransform]);

  useEffect(() => {
    const svgEl = canvasRef.current;
    const handleCanvasWheel = (e) => {
      e.preventDefault();
      const batch = wheelBatchRef.current;

      // Normalize wheel delta across pixel/line/page modes
      const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      const deltaX = e.deltaX * scale;
      const deltaY = e.deltaY * scale;

      if (e.ctrlKey || e.metaKey) {
        // Mac pinch-to-zoom AND Ctrl/Cmd + Mouse Wheel
        batch.zoomDelta += deltaY;
        batch.lastClientX = e.clientX;
        batch.lastClientY = e.clientY;
      } else if (e.shiftKey) {
        // Shift + Mouse Wheel = horizontal scroll
        batch.dx += Math.abs(deltaX) > Math.abs(deltaY) ? deltaX : deltaY;
      } else {
        // Trackpad 2D swipe (horizontal + vertical) AND regular mouse wheel vertical scroll
        batch.dx += deltaX;
        batch.dy += deltaY;
      }

      if (batch.raf === null) {
        batch.raf = window.requestAnimationFrame(flushWheel);
      }
    };

    const preventBackSwipe = (e) => {
      if (Math.abs(e.deltaX) === 0) return;
      if (e.target?.closest?.("#canvas")) {
        e.preventDefault();
        return;
      }
      let el = e.target;
      while (el && el !== document.body && el !== document.documentElement) {
        if (el.nodeType === 1) {
          const isTabScroll =
            el.classList?.contains("semi-tabs-bar") ||
            el.classList?.contains("semi-overflow-list-scroll-wrapper");
          const overflowX = window.getComputedStyle(el).overflowX;
          const isHorizScrollable =
            isTabScroll ||
            (el.scrollWidth > el.clientWidth + 1 &&
              (overflowX === "auto" || overflowX === "scroll"));
          if (isHorizScrollable) {
            const atLeft = el.scrollLeft <= 0 && e.deltaX < 0;
            const atRight =
              el.scrollLeft + el.clientWidth >= el.scrollWidth - 1 &&
              e.deltaX > 0;
            if (atLeft || atRight) {
              e.preventDefault();
            }
            return;
          }
        }
        el = el.parentElement;
      }
    };

    if (svgEl) {
      svgEl.addEventListener("wheel", handleCanvasWheel, { passive: false });
    }
    window.addEventListener("wheel", preventBackSwipe, { passive: false });

    return () => {
      if (svgEl) {
        svgEl.removeEventListener("wheel", handleCanvasWheel);
      }
      window.removeEventListener("wheel", preventBackSwipe);
    };
  }, [flushWheel]);

  useEffect(() => {
    return () => {
      if (panRafRef.current !== null) window.cancelAnimationFrame(panRafRef.current);
      if (wheelBatchRef.current.raf !== null)
        window.cancelAnimationFrame(wheelBatchRef.current.raf);
    };
  }, []);

  const debugPointer = settings.showDebugCoordinates
    ? pointer.getPointer()
    : null;

  return (
    <div className="grow h-full touch-none" id="canvas">
      <div
        className="w-full h-full"
        style={{
          cursor: pointer.style,
          backgroundColor: settings.mode === "dark" ? darkBgTheme : "white",
        }}
      >
        <svg
          id="diagram"
          ref={canvasRef}
          onPointerMove={handlePointerMove}
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onContextMenu={(e) => e.preventDefault()}
          className={`absolute w-full h-full touch-none ${
            transform.zoom < 0.28 ? "diagram-lod-low" : ""
          }`}
          viewBox={`${viewBox.left} ${viewBox.top} ${viewBox.width} ${viewBox.height}`}
        >
          {settings.showGrid && (
            <>
              <defs>
                <pattern
                  id="pattern-grid"
                  x={-gridCircleRadius}
                  y={-gridCircleRadius}
                  width={gridSize}
                  height={gridSize}
                  patternUnits="userSpaceOnUse"
                >
                  <circle
                    cx={gridCircleRadius}
                    cy={gridCircleRadius}
                    r={gridCircleRadius}
                    fill="rgb(99, 152, 191)"
                    opacity="1"
                  />
                </pattern>
              </defs>
              <rect
                x={viewBox.left}
                y={viewBox.top}
                width={viewBox.width}
                height={viewBox.height}
                fill="url(#pattern-grid)"
              />
            </>
          )}
          <DiagramScene
            areas={areas}
            relationships={effectiveRelationships}
            tables={tables}
            notes={notes}
            routedRelationships={routedRelationships}
            draggingRelId={relDragPreview?.relId ?? null}
            setAreaResize={setAreaResize}
            setAreaInitDimensions={setAreaInitDimensions}
            setHoveredTable={setHoveredTable}
            handleGripField={handleGripField}
            setLinkingLine={setLinkingLine}
            onElementPointerDown={onElementPointerDown}
            onSegmentPointerDown={handleSegmentPointerDown}
            onSegmentDoubleClick={handleSegmentDoubleClick}
            onSegmentContextMenu={handleSegmentContextMenu}
            onWaypointPointerDown={handleWaypointPointerDown}
            onWaypointDoubleClick={handleWaypointDoubleClick}
            onWaypointContextMenu={handleWaypointContextMenu}
            onEditRelationship={handleEditRelationship}
            onSelectRelationship={handleSelectRelationship}
          />
          {linking && (
            <path
              d={`M ${linkingLine.startX} ${linkingLine.startY} L ${linkingLine.endX} ${linkingLine.endY}`}
              stroke="red"
              strokeDasharray="8,8"
              className="pointer-events-none touch-none"
            />
          )}
          {bulkSelectRect.show && (
            <rect
              {...getRectFromEndpoints(bulkSelectRect)}
              stroke="grey"
              fill="grey"
              fillOpacity={0.15}
              strokeDasharray={10}
            />
          )}
        </svg>
      </div>
      {relContextMenu &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            data-rel-ctx-menu="true"
            className="popover-theme rounded-lg shadow-xl border border-zinc-200 dark:border-zinc-700 py-1.5 min-w-[210px] text-sm select-none"
            style={{
              position: "fixed",
              top: relContextMenu.y,
              left: relContextMenu.x,
              zIndex: 10000,
            }}
            onContextMenu={(e) => e.preventDefault()}
          >
            {relContextMenu.kind === "segment" && !layout.readOnly && (
              <button
                type="button"
                className="w-full text-left px-3 py-1.5 hover:bg-zinc-100 dark:hover:bg-zinc-700/70 transition-colors"
                onClick={() => {
                  handleAddWaypoint(
                    relContextMenu.rel,
                    relContextMenu.routed,
                    relContextMenu.segmentIndex,
                    relContextMenu.diagramPos,
                  );
                  setRelContextMenu(null);
                }}
              >
                Добавить узел здесь
              </button>
            )}
            {relContextMenu.kind === "waypoint" && !layout.readOnly && (
              <button
                type="button"
                className="w-full text-left px-3 py-1.5 hover:bg-zinc-100 dark:hover:bg-zinc-700/70 transition-colors"
                onClick={() => {
                  handleDeleteWaypoint(
                    relContextMenu.rel,
                    relContextMenu.routed,
                    relContextMenu.waypointIndex,
                  );
                  setRelContextMenu(null);
                }}
              >
                Удалить узел
              </button>
            )}
            {relContextMenu.routed?.isCustom && !layout.readOnly && (
              <button
                type="button"
                className="w-full text-left px-3 py-1.5 hover:bg-zinc-100 dark:hover:bg-zinc-700/70 transition-colors"
                onClick={() => {
                  handleResetWaypoints(relContextMenu.rel);
                  setRelContextMenu(null);
                }}
              >
                Сбросить маршрут (авто)
              </button>
            )}
            <div className="my-1 border-t border-zinc-200 dark:border-zinc-700" />
            <button
              type="button"
              className="w-full text-left px-3 py-1.5 hover:bg-zinc-100 dark:hover:bg-zinc-700/70 transition-colors"
              onClick={() => {
                handleEditRelationship(relContextMenu.rel);
                setRelContextMenu(null);
              }}
            >
              Редактировать связь
            </button>
            {relContextMenu.kind === "segment" && !layout.readOnly && (
              <button
                type="button"
                className="w-full text-left px-3 py-1.5 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors"
                onClick={() => {
                  deleteRelationship(relContextMenu.rel.id);
                  setRelContextMenu(null);
                }}
              >
                Удалить связь
              </button>
            )}
          </div>,
          document.body,
        )}
      {settings.showDebugCoordinates && debugPointer && (
        <div className="fixed flex flex-col flex-wrap gap-6 bg-[rgba(var(--semi-grey-1),var(--tw-bg-opacity))]/40 border border-color bottom-4 right-4 p-4 rounded-xl backdrop-blur-xs pointer-events-none select-none">
          <table className="table-auto grow">
            <thead>
              <tr>
                <th className="text-left" colSpan={3}>
                  {t("transform")}
                </th>
              </tr>
              <tr className="italic [&_th]:font-normal [&_th]:text-right">
                <th>pan x</th>
                <th>pan y</th>
                <th>scale</th>
              </tr>
            </thead>
            <tbody className="[&_td]:text-right [&_td]:min-w-[8ch]">
              <tr>
                <td>{transform.pan.x.toFixed(2)}</td>
                <td>{transform.pan.y.toFixed(2)}</td>
                <td>{transform.zoom.toFixed(4)}</td>
              </tr>
            </tbody>
          </table>
          <table className="table-auto grow [&_th]:text-left [&_th:not(:first-of-type)]:text-right [&_td:not(:first-of-type)]:text-right [&_td]:min-w-[8ch]">
            <thead>
              <tr>
                <th colSpan={4}>{t("viewbox")}</th>
              </tr>
              <tr className="italic [&_th]:font-normal">
                <th>left</th>
                <th>top</th>
                <th>width</th>
                <th>height</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>{viewBox.left.toFixed(2)}</td>
                <td>{viewBox.top.toFixed(2)}</td>
                <td>{viewBox.width.toFixed(2)}</td>
                <td>{viewBox.height.toFixed(2)}</td>
              </tr>
            </tbody>
          </table>
          <table className="table-auto grow [&_th]:text-left [&_th:not(:first-of-type)]:text-right [&_td:not(:first-of-type)]:text-right [&_td]:min-w-[8ch]">
            <thead>
              <tr>
                <th colSpan={3}>{t("cursor_coordinates")}</th>
              </tr>
              <tr className="italic [&_th]:font-normal">
                <th>{t("coordinate_space")}</th>
                <th>x</th>
                <th>y</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>{t("coordinate_space_screen")}</td>
                <td>{debugPointer.screen.x.toFixed(2)}</td>
                <td>{debugPointer.screen.y.toFixed(2)}</td>
              </tr>
              <tr>
                <td>{t("coordinate_space_diagram")}</td>
                <td>{debugPointer.diagram.x.toFixed(2)}</td>
                <td>{debugPointer.diagram.y.toFixed(2)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
