import { memo, useMemo, useRef, useState, useEffect } from "react";
import { Cardinality, ObjectType, Tab, darkBgTheme } from "../../data/constants";
import { calcPath, calcCompositePath } from "../../utils/calcPath";
import { useDiagram, useSettings, useLayout, useSelect } from "../../hooks";
import { useTranslation } from "react-i18next";
import { SideSheet } from "@douyinfe/semi-ui";
import RelationshipInfo from "../EditorSidePanel/RelationshipsTab/RelationshipInfo";
import {
  getVisibleFieldIndex,
  getVisibleFields,
  getRelationshipFields,
} from "../../utils/utils";

const labelFontSize = 16;

function Relationship({
  data,
  routed = null,
  showInlineLabel = true,
  isDraggingThis = false,
  onSegmentPointerDown,
  onSegmentDoubleClick,
  onSegmentContextMenu,
  onWaypointPointerDown,
  onWaypointDoubleClick,
  onWaypointContextMenu,
}) {
  const { settings } = useSettings();
  const { tables, relationships } = useDiagram();
  const { layout } = useLayout();
  const { selectedElement, setSelectedElement } = useSelect();
  const { t } = useTranslation();
  const [hovered, setHovered] = useState(false);

  const pathValues = useMemo(() => {
    const startTable = tables.find((t) => t.id === data.startTableId);
    const endTable = tables.find((t) => t.id === data.endTableId);

    if (!startTable || !endTable || startTable.hidden || endTable.hidden)
      return null;

    const startFields = getVisibleFields(startTable, relationships);
    const endFields = getVisibleFields(endTable, relationships);

    const pairs = getRelationshipFields(data);

    return {
      startFieldIndex: getVisibleFieldIndex(
        startTable,
        data.startFieldId,
        relationships,
      ),
      endFieldIndex: getVisibleFieldIndex(
        endTable,
        data.endFieldId,
        relationships,
      ),
      startFieldIndices: pairs.map((p) =>
        getVisibleFieldIndex(startTable, p.startFieldId, relationships),
      ),
      endFieldIndices: pairs.map((p) =>
        getVisibleFieldIndex(endTable, p.endFieldId, relationships),
      ),
      startTable: {
        x: startTable.x,
        y: startTable.y,
        comment: startTable.comment,
        fields: startFields,
      },
      endTable: {
        x: endTable.x,
        y: endTable.y,
        comment: endTable.comment,
        fields: endFields,
      },
    };
  }, [tables, relationships, data]);

  const isComposite = (pathValues?.startFieldIndices?.length ?? 0) > 1;

  const composite = useMemo(() => {
    if (!pathValues || !isComposite) return null;
    return calcCompositePath(
      {
        startTable: pathValues.startTable,
        endTable: pathValues.endTable,
        startFieldIndices: pathValues.startFieldIndices,
        endFieldIndices: pathValues.endFieldIndices,
      },
      settings.tableWidth,
      1,
      settings.showComments,
    );
  }, [pathValues, isComposite, settings.tableWidth, settings.showComments]);

  const pathRef = useRef();
  const labelRef = useRef();

  let cardinalityStart = "1";
  let cardinalityEnd = "1";

  switch (data.cardinality) {
    // the translated values are to ensure backwards compatibility
    case t(Cardinality.MANY_TO_ONE):
    case Cardinality.MANY_TO_ONE:
      cardinalityStart = data.manyLabel || "n";
      cardinalityEnd = "1";
      break;
    case t(Cardinality.ONE_TO_MANY):
    case Cardinality.ONE_TO_MANY:
      cardinalityStart = "1";
      cardinalityEnd = data.manyLabel || "n";
      break;
    case t(Cardinality.ONE_TO_ONE):
    case Cardinality.ONE_TO_ONE:
      cardinalityStart = "1";
      cardinalityEnd = "1";
      break;
    default:
      break;
  }

  let cardinalityStartX = 0;
  let cardinalityEndX = 0;
  let cardinalityStartY = 0;
  let cardinalityEndY = 0;
  let labelX = 0;
  let labelY = 0;

  let labelWidth = labelRef.current?.getBBox().width ?? 0;
  let labelHeight = labelRef.current?.getBBox().height ?? 0;

  const cardinalityOffset = 28;

  const useRouted = !isComposite && Boolean(routed?.path);
  const pathD = useMemo(() => {
    if (composite) return composite.path;
    if (useRouted) return routed.path;
    if (!pathValues) return "";
    return calcPath(pathValues, settings.tableWidth, 1, settings.showComments);
  }, [composite, useRouted, routed, pathValues, settings.tableWidth, settings.showComments]);

  if (composite) {
    labelX = composite.labelPoint.x - (labelWidth ?? 0) / 2;
    labelY = composite.labelPoint.y + (labelHeight ?? 0) / 2;
    cardinalityStartX = composite.startCardinality.x;
    cardinalityStartY = composite.startCardinality.y;
    cardinalityEndX = composite.endCardinality.x;
    cardinalityEndY = composite.endCardinality.y;
  } else if (useRouted) {
    labelX = routed.labelPoint.x - (labelWidth ?? 0) / 2;
    labelY = routed.labelPoint.y - 6;
    cardinalityStartX = routed.startCardinality.x;
    cardinalityStartY = routed.startCardinality.y;
    cardinalityEndX = routed.endCardinality.x;
    cardinalityEndY = routed.endCardinality.y;
  } else if (pathRef.current) {
    const pathLength = pathRef.current.getTotalLength();

    const labelPoint = pathRef.current.getPointAtLength(pathLength / 2);
    labelX = labelPoint.x - (labelWidth ?? 0) / 2;
    labelY = labelPoint.y + (labelHeight ?? 0) / 2;

    const point1 = pathRef.current.getPointAtLength(cardinalityOffset);
    cardinalityStartX = point1.x;
    cardinalityStartY = point1.y;
    const point2 = pathRef.current.getPointAtLength(
      pathLength - cardinalityOffset,
    );
    cardinalityEndX = point2.x;
    cardinalityEndY = point2.y;
  }

  const edit = () => {
    if (!layout.sidebar) {
      setSelectedElement((prev) => ({
        ...prev,
        element: ObjectType.RELATIONSHIP,
        id: data.id,
        open: true,
      }));
    } else {
      setSelectedElement((prev) => ({
        ...prev,
        currentTab: Tab.RELATIONSHIPS,
        element: ObjectType.RELATIONSHIP,
        id: data.id,
        open: true,
      }));
      if (selectedElement.currentTab !== Tab.RELATIONSHIPS) return;
      document
        .getElementById(`scroll_ref_${data.id}`)
        .scrollIntoView({ behavior: "smooth" });
    }
  };

  const isSelected =
    selectedElement.element === ObjectType.RELATIONSHIP &&
    selectedElement.id === data.id;
  const showHandles =
    useRouted && !layout.readOnly && (hovered || isSelected || isDraggingThis);
  const isHighlighted = isSelected || isDraggingThis || hovered;

  const isSideSheetOpen =
    selectedElement.element === ObjectType.RELATIONSHIP &&
    selectedElement.id === data.id &&
    selectedElement.open &&
    !layout.sidebar;

  if (!pathValues) return null;

  const routedPoints = useRouted && Array.isArray(routed?.points) ? routed.points : null;

  return (
    <>
      <g
        className="select-none group"
        onDoubleClick={useRouted ? undefined : edit}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
      >
        {/* Invisible hit targets: per-segment for routed edges so each line can be dragged independently */}
        {routedPoints && routedPoints.length >= 2 ? (
          routedPoints.slice(0, -1).map((p1, i) => {
            const p2 = routedPoints[i + 1];
            const isHoriz = Math.abs(p1.y - p2.y) <= 1;
            const isVert = Math.abs(p1.x - p2.x) <= 1;
            const segCursor = layout.readOnly
              ? "pointer"
              : isHoriz
                ? "ns-resize"
                : isVert
                  ? "ew-resize"
                  : "move";
            return (
              <line
                key={`seg_${i}`}
                x1={p1.x}
                y1={p1.y}
                x2={p2.x}
                y2={p2.y}
                stroke="transparent"
                strokeWidth={14}
                strokeLinecap="round"
                cursor={segCursor}
                onPointerDown={(e) => onSegmentPointerDown?.(e, data, routed, i)}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  onSegmentDoubleClick?.(e, data, routed, i);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onSegmentContextMenu?.(e, data, routed, i);
                }}
              />
            );
          })
        ) : (
          <path
            d={pathD}
            fill="none"
            stroke="transparent"
            strokeWidth={12}
            cursor="pointer"
          />
        )}
        <path
          ref={pathRef}
          d={pathD}
          className="relationship-path"
          fill="none"
          pointerEvents="none"
          style={
            isHighlighted
              ? { stroke: "#0284c7", strokeWidth: 2.2 }
              : undefined
          }
        />
        {showHandles &&
          routedPoints &&
          routedPoints.length >= 3 &&
          routedPoints.slice(1, -1).map((pt, wi) => (
            <g
              key={`wp_${wi}`}
              onPointerDown={(e) => onWaypointPointerDown?.(e, data, routed, wi)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                onWaypointDoubleClick?.(e, data, routed, wi);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onWaypointContextMenu?.(e, data, routed, wi);
              }}
            >
              <circle
                cx={pt.x}
                cy={pt.y}
                r={11}
                fill="transparent"
                cursor="grab"
              />
              <circle
                cx={pt.x}
                cy={pt.y}
                r={5.5}
                fill={settings.mode === "dark" ? "#18181b" : "#ffffff"}
                stroke="#0284c7"
                strokeWidth={2}
                pointerEvents="none"
              />
            </g>
          ))}
        {showInlineLabel && settings.showRelationshipLabels && (
          <text
            x={labelX}
            y={labelY}
            fill={settings.mode === "dark" ? "lightgrey" : "#333"}
            fontSize={labelFontSize}
            fontWeight={500}
            ref={labelRef}
            className="group-hover:fill-sky-600"
            pointerEvents="none"
          >
            {data.name}
          </text>
        )}
        {(composite || useRouted || pathRef.current) &&
          settings.showCardinality && (
          <g pointerEvents="none">
            <CardinalityLabel
              x={cardinalityStartX}
              y={cardinalityStartY}
              text={cardinalityStart}
            />
            <CardinalityLabel
              x={cardinalityEndX}
              y={cardinalityEndY}
              text={cardinalityEnd}
            />
          </g>
        )}
      </g>
      {isSideSheetOpen && (
        <SideSheet
          title={t("edit")}
          size="small"
          visible={true}
          onCancel={() => {
            setSelectedElement((prev) => ({
              ...prev,
              open: false,
            }));
          }}
          style={{ paddingBottom: "16px" }}
        >
          <div className="sidesheet-theme">
            <RelationshipInfo data={data} />
          </div>
        </SideSheet>
      )}
    </>
  );
}

export default memo(Relationship);

const RelationshipLabelItem = memo(function RelationshipLabelItem({
  rel,
  entry,
  bg,
  textColor,
  onEditRelationship,
  onSelectRelationship,
}) {
  const textRef = useRef(null);
  const [bbox, setBbox] = useState(null);

  useEffect(() => {
    if (!textRef.current) return;
    try {
      const measured = textRef.current.getBBox();
      if (measured && measured.width > 0 && measured.height > 0) {
        setBbox({ width: measured.width, height: measured.height });
      }
    } catch {
      // Ignore if element is not yet laid out
    }
  }, [entry.labelText]);

  const { x, y } = entry.labelPoint;
  const w = bbox ? bbox.width + 4 : Math.max(24, entry.labelWidth);
  const h = bbox ? bbox.height + 2 : 14;

  return (
    <g
      className="group/lbl"
      style={{ cursor: "pointer" }}
      onPointerDown={(e) => {
        if (e.button === 0) {
          e.stopPropagation();
          onSelectRelationship?.(rel);
        }
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onEditRelationship?.(rel);
      }}
    >
      <title>{rel.name} (даблклик для редактирования)</title>
      <rect
        x={x - w / 2}
        y={y - h / 2}
        width={w}
        height={h}
        rx={2}
        ry={2}
        fill={bg}
        fillOpacity={0.9}
        stroke="none"
      />
      <text
        ref={textRef}
        x={x}
        y={y}
        fill={textColor}
        fontSize={11}
        fontWeight={500}
        fontFamily="ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, sans-serif"
        textAnchor="middle"
        dominantBaseline="central"
        className="group-hover/lbl:!fill-sky-500 transition-colors"
      >
        {entry.labelText}
      </text>
    </g>
  );
});

/**
 * Top SVG layer rendering crisp collision-free borderless labels above tables
 * so FK labels stay readable, never block wires excessively, and open editor on double-click.
 */
export const RelationshipLabelLayer = memo(function RelationshipLabelLayer({
  relationships,
  routedRelationships,
  onEditRelationship,
  onSelectRelationship,
}) {
  const { settings } = useSettings();
  if (!settings.showRelationshipLabels) return null;

  const isDark = settings.mode === "dark";
  const bg = isDark ? darkBgTheme : "#ffffff";
  const textColor = isDark ? "#cbd5e1" : "#3f3f46";

  return (
    <g className="select-none">
      {relationships.map((rel) => {
        const entry = routedRelationships.get(rel.id);
        if (!entry || !entry.labelText || entry.labelOverflow) return null;
        return (
          <RelationshipLabelItem
            key={`lbl_${rel.id}`}
            rel={rel}
            entry={entry}
            bg={bg}
            textColor={textColor}
            onEditRelationship={onEditRelationship}
            onSelectRelationship={onSelectRelationship}
          />
        );
      })}
    </g>
  );
});

function CardinalityLabel({ x, y, text, r = 9, padding = 10 }) {
  const [textWidth, setTextWidth] = useState(0);
  const textRef = useRef(null);

  useEffect(() => {
    if (textRef.current) {
      const bbox = textRef.current.getBBox();
      setTextWidth(bbox.width);
    }
  }, [text]);

  return (
    <g>
      <rect
        x={x - textWidth / 2 - padding / 2}
        y={y - r}
        rx={r}
        ry={r}
        width={textWidth + padding}
        height={r * 2}
        fill="grey"
        className="group-hover:fill-sky-600"
      />
      <text
        ref={textRef}
        x={x}
        y={y}
        fill="white"
        fontSize={11}
        strokeWidth="0.5"
        textAnchor="middle"
        alignmentBaseline="middle"
      >
        {text}
      </text>
    </g>
  );
}
