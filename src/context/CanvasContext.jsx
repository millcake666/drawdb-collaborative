import { useTransform } from "../hooks";
import { createContext, useCallback, useMemo, useRef, useState } from "react";
import { useEventListener, useResizeObserver } from "usehooks-ts";

export const CanvasContext = createContext({
  canvas: {
    screenSize: {
      x: 0,
      y: 0,
    },
    viewBox: new DOMRect(),
  },
  coords: {
    toDiagramSpace(coords) {
      return coords;
    },
    toScreenSpace(coords) {
      return coords;
    },
    getPointerFromEvent() {
      return { screen: { x: 0, y: 0 }, diagram: { x: 0, y: 0 } };
    },
  },
  pointer: {
    getPointer() {
      return { active: false, screen: { x: 0, y: 0 }, diagram: { x: 0, y: 0 } };
    },
    subscribePointer() {
      return () => {};
    },
    style: "default",
    setStyle() {},
  },
});

export function CanvasContextProvider({ children, ...attrs }) {
  const canvasWrapRef = useRef(null);
  const { transform } = useTransform();
  const canvasSize = useResizeObserver({
    ref: canvasWrapRef,
    box: "content-box",
  });
  const screenSize = useMemo(
    () => ({
      x: canvasSize.width ?? 0,
      y: canvasSize.height ?? 0,
    }),
    [canvasSize.height, canvasSize.width],
  );
  const viewBoxSize = useMemo(
    () => ({
      x: screenSize.x / transform.zoom,
      y: screenSize.y / transform.zoom,
    }),
    [screenSize.x, screenSize.y, transform.zoom],
  );
  const viewBox = useMemo(
    () =>
      new DOMRect(
        transform.pan.x - viewBoxSize.x / 2,
        transform.pan.y - viewBoxSize.y / 2,
        viewBoxSize.x,
        viewBoxSize.y,
      ),
    [transform.pan.x, transform.pan.y, viewBoxSize.x, viewBoxSize.y],
  );

  // Keep latest geometry in refs so pointer movement never triggers React re-renders
  const screenSizeRef = useRef(screenSize);
  const viewBoxRef = useRef(viewBox);
  screenSizeRef.current = screenSize;
  viewBoxRef.current = viewBox;

  const pointerActiveRef = useRef(false);
  const pointerScreenRef = useRef({ x: 0, y: 0 });
  const pointerDiagramRef = useRef({ x: 0, y: 0 });
  const pointerListenersRef = useRef(new Set());
  const [pointerStyle, setPointerStyle] = useState("default");

  const toDiagramSpace = useCallback(
    (coord) => ({
      x:
        typeof coord.x === "number"
          ? (coord.x / (screenSize.x || 1)) * viewBox.width + viewBox.left
          : undefined,
      y:
        typeof coord.y === "number"
          ? (coord.y / (screenSize.y || 1)) * viewBox.height + viewBox.top
          : undefined,
    }),
    [screenSize.x, screenSize.y, viewBox.height, viewBox.left, viewBox.top, viewBox.width],
  );

  const toScreenSpace = useCallback(
    (coord) => ({
      x:
        typeof coord.x === "number"
          ? ((coord.x - viewBox.left) / (viewBox.width || 1)) * screenSize.x
          : undefined,
      y:
        typeof coord.y === "number"
          ? ((coord.y - viewBox.top) / (viewBox.height || 1)) * screenSize.y
          : undefined,
    }),
    [screenSize.x, screenSize.y, viewBox.height, viewBox.left, viewBox.top, viewBox.width],
  );

  const getPointerFromEvent = useCallback((e) => {
    const el = canvasWrapRef.current;
    if (!el || !e) {
      return { screen: pointerScreenRef.current, diagram: pointerDiagramRef.current };
    }
    const bounds = el.getBoundingClientRect();
    const sx = e.clientX - bounds.left;
    const sy = e.clientY - bounds.top;
    const vb = viewBoxRef.current;
    const ss = screenSizeRef.current;
    const dx = (sx / (ss.x || bounds.width || 1)) * vb.width + vb.left;
    const dy = (sy / (ss.y || bounds.height || 1)) * vb.height + vb.top;
    return {
      screen: { x: sx, y: sy },
      diagram: { x: dx, y: dy },
    };
  }, []);

  const getPointer = useCallback(
    () => ({
      active: pointerActiveRef.current,
      screen: pointerScreenRef.current,
      diagram: pointerDiagramRef.current,
    }),
    [],
  );

  const subscribePointer = useCallback((listener) => {
    pointerListenersRef.current.add(listener);
    return () => {
      pointerListenersRef.current.delete(listener);
    };
  }, []);

  const detectPointerMovement = useCallback(
    (e) => {
      if (!e.isPrimary) return;
      const { screen, diagram } = getPointerFromEvent(e);
      pointerActiveRef.current = true;
      pointerScreenRef.current = screen;
      pointerDiagramRef.current = diagram;
      if (pointerListenersRef.current.size > 0) {
        const payload = { active: true, screen, diagram };
        for (const listener of pointerListenersRef.current) {
          listener(payload);
        }
      }
    },
    [getPointerFromEvent],
  );

  useEventListener("pointerdown", detectPointerMovement, canvasWrapRef);
  useEventListener("pointermove", detectPointerMovement, canvasWrapRef);

  const contextValue = useMemo(
    () => ({
      canvas: {
        screenSize,
        viewBox,
      },
      coords: {
        toDiagramSpace,
        toScreenSpace,
        getPointerFromEvent,
      },
      pointer: {
        getPointer,
        subscribePointer,
        style: pointerStyle,
        setStyle: setPointerStyle,
      },
    }),
    [
      screenSize,
      viewBox,
      toDiagramSpace,
      toScreenSpace,
      getPointerFromEvent,
      getPointer,
      subscribePointer,
      pointerStyle,
    ],
  );

  return (
    <CanvasContext.Provider value={contextValue}>
      <div {...attrs} ref={canvasWrapRef}>
        {children}
      </div>
    </CanvasContext.Provider>
  );
}
