import { createElement, useEffect, useRef, useSyncExternalStore } from "react";

import { getVariable, useTheme } from "@tamagui/core";
import type {
  CSSProperties,
  DragEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import { flushSync } from "react-dom";
import { StyleSheet } from "react-native";
import { createActor } from "xstate";

import type {
  PaneDividerProps,
  PaneDropPlacement,
  PaneDropTargetProps,
  TabDragPayload,
  WorkbenchTabDragSourceProps,
} from "./workspace-pane-drag.contract";
import { resolvePaneDropPlacement } from "./workspace-pane-drop-preview";
import { paneInteractionMachine } from "./workspace-pane-interaction-machine";

const tabDragMime = "application/x-maia-workbench-tab";
const workbenchIdentifierPattern = /^[a-z0-9][a-z0-9-]*$/u;
const paneInteractionActor = createActor(paneInteractionMachine).start();
const subscribeToPaneInteraction = (notify: () => void) => {
  const subscription = paneInteractionActor.subscribe(notify);
  return () => {
    subscription.unsubscribe();
  };
};

export function PaneDropTarget({
  accessibilityLabel,
  allowSplit = false,
  children,
  onDrop,
  targetPaneId,
}: PaneDropTargetProps) {
  const theme = useTheme();
  const preview = usePaneInteractionPreview();
  const activePlacement =
    preview?.targetPaneId === targetPaneId && preview.targetTabId === undefined
      ? preview.placement
      : undefined;
  return createElement(
    "div",
    {
      "aria-label": accessibilityLabel,
      ...createPaneDropHandlers({ allowSplit, onDrop, targetPaneId }),
      role: "region",
      style: paneDropTargetStyle,
    },
    children,
    activePlacement === undefined
      ? null
      : createPaneDropPreview({
          fill: readThemeColor(theme.accent),
          labelBackground: readThemeColor(theme.surfaceRaised),
          outline: readThemeColor(theme.foreground),
          paneId: targetPaneId,
          placement: activePlacement,
        }),
  );
}

function createPaneDropHandlers(input: {
  allowSplit: boolean;
  onDrop: PaneDropTargetProps["onDrop"];
  targetPaneId: string;
}) {
  const updatePreview = (event: DragEvent<HTMLDivElement>) => {
    updatePaneDropPreview(event, input.allowSplit, input.targetPaneId);
  };
  return {
    onDragEnter: updatePreview,
    onDragLeave: (event: DragEvent<HTMLDivElement>) => {
      if (isNestedDragLeave(event)) return;
      const current = paneInteractionActor.getSnapshot().context.preview;
      if (
        current?.targetPaneId === input.targetPaneId &&
        current.targetTabId === undefined
      ) {
        paneInteractionActor.send({ type: "dragExited" });
      }
    },
    onDragOver: (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      updatePreview(event);
    },
    onDrop: (event: DragEvent<HTMLDivElement>) => {
      commitPaneDrop(event, input.targetPaneId, input.onDrop);
    },
  };
}

function updatePaneDropPreview(
  event: DragEvent<HTMLDivElement>,
  allowSplit: boolean,
  targetPaneId: string,
) {
  const bounds = event.currentTarget.getBoundingClientRect();
  const placement = allowSplit
    ? resolvePaneDropPlacement({
        height: bounds.height,
        width: bounds.width,
        x: event.clientX - bounds.left,
        y: event.clientY - bounds.top,
      })
    : "center";
  const current = paneInteractionActor.getSnapshot().context.preview;
  if (
    current?.placement !== placement ||
    current.targetPaneId !== targetPaneId ||
    current.targetTabId !== undefined
  ) {
    paneInteractionActor.send({
      preview: { placement, targetPaneId },
      type: "dragPreviewed",
    });
  }
}

function commitPaneDrop(
  event: DragEvent<HTMLDivElement>,
  targetPaneId: string,
  onDrop: PaneDropTargetProps["onDrop"],
) {
  event.preventDefault();
  const payload = readTabDragPayload(event);
  const interaction = paneInteractionActor.getSnapshot();
  const preview = interaction.context.preview;
  if (
    payload === undefined ||
    interaction.value !== "previewing" ||
    !isCurrentDrag(payload) ||
    preview?.targetPaneId !== targetPaneId ||
    preview.targetTabId !== undefined
  ) {
    paneInteractionActor.send({ type: "dragCancelled" });
    return;
  }
  flushSync(() => {
    onDrop(payload, preview.placement);
    paneInteractionActor.send({ type: "dragCommitted" });
  });
}

export function WorkbenchTabDragSource({
  accessibilityLabel,
  children,
  onClose,
  onDrop,
  onKeyboardNavigate,
  onPress,
  payload,
  selected,
  style,
}: WorkbenchTabDragSourceProps) {
  const theme = useTheme();
  const preview = usePaneInteractionPreview();
  const interaction = usePaneInteractionDrag();
  const isInsertionTarget =
    preview?.placement === "center" &&
    preview.targetPaneId === payload.sourcePaneId &&
    preview.targetTabId === payload.tabId;
  const isDragging =
    interaction?.sourcePaneId === payload.sourcePaneId &&
    interaction.tabId === payload.tabId;
  return createElement(
    "div",
    {
      "aria-label": accessibilityLabel,
      "aria-selected": selected,
      draggable: true,
      ...createTabDragHandlers({
        onClose,
        onDrop,
        onKeyboardNavigate,
        onPress,
        payload,
      }),
      role: "tab",
      style: {
        ...(StyleSheet.flatten(style) as CSSProperties),
        background: isInsertionTarget
          ? readThemeColor(theme.accent)
          : undefined,
        cursor: isDragging ? "grabbing" : "grab",
        opacity: isDragging ? 0.58 : 1,
        position: "relative",
        userSelect: "none",
      },
      tabIndex: selected ? 0 : -1,
    },
    isInsertionTarget
      ? createElement("div", {
          "aria-label": `Insert before ${accessibilityLabel ?? payload.tabId}`,
          "data-maia-tab-insertion-preview": payload.tabId,
          style: tabInsertionPreviewStyle(readThemeColor(theme.foreground)),
        })
      : null,
    children,
    createTabClose(onClose, payload),
  );
}

function createTabClose(
  onClose: WorkbenchTabDragSourceProps["onClose"],
  payload: TabDragPayload,
) {
  return onClose === undefined
    ? null
    : createElement(
        "span",
        {
          "aria-hidden": true,
          "data-maia-tab-close": payload.tabId,
          onClick: (event: ReactMouseEvent<HTMLSpanElement>) => {
            event.stopPropagation();
            onClose();
          },
          onPointerDown: (event: ReactPointerEvent<HTMLSpanElement>) => {
            event.stopPropagation();
          },
          style: tabCloseStyle,
        },
        "×",
      );
}

const tabCloseStyle: CSSProperties = {
  alignItems: "center",
  cursor: "pointer",
  display: "inline-flex",
  fontSize: 14,
  height: 20,
  justifyContent: "center",
  marginLeft: 2,
  width: 20,
};

function createTabDragHandlers(input: {
  onClose: WorkbenchTabDragSourceProps["onClose"];
  onDrop: WorkbenchTabDragSourceProps["onDrop"];
  onKeyboardNavigate: WorkbenchTabDragSourceProps["onKeyboardNavigate"];
  onPress: () => void;
  payload: TabDragPayload;
}) {
  return {
    onClick: input.onPress,
    onDragEnd: () => {
      paneInteractionActor.send({ type: "dragCancelled" });
    },
    ...(input.onDrop === undefined
      ? {}
      : createTabDropHandlers(input.payload, input.onDrop)),
    onDragStart: (event: DragEvent<HTMLDivElement>) => {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData(tabDragMime, JSON.stringify(input.payload));
      paneInteractionActor.send({
        payload: input.payload,
        type: "dragStarted",
      });
    },
    onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => {
      handleTabKeyDown(event, input);
    },
  };
}

function createTabDropHandlers(
  payload: TabDragPayload,
  onDrop: NonNullable<WorkbenchTabDragSourceProps["onDrop"]>,
) {
  return {
    onDragEnter: (event: DragEvent<HTMLDivElement>) => {
      event.stopPropagation();
      paneInteractionActor.send({
        preview: {
          placement: "center",
          targetPaneId: payload.sourcePaneId,
          targetTabId: payload.tabId,
        },
        type: "dragPreviewed",
      });
    },
    onDragLeave: (event: DragEvent<HTMLDivElement>) => {
      event.stopPropagation();
      if (!isNestedDragLeave(event)) {
        paneInteractionActor.send({ type: "dragExited" });
      }
    },
    onDragOver: (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "move";
    },
    onDrop: (event: DragEvent<HTMLDivElement>) => {
      commitTabDrop(event, payload, onDrop);
    },
  };
}

function commitTabDrop(
  event: DragEvent<HTMLDivElement>,
  target: TabDragPayload,
  onDrop: NonNullable<WorkbenchTabDragSourceProps["onDrop"]>,
) {
  event.preventDefault();
  event.stopPropagation();
  const incoming = readTabDragPayload(event);
  const preview = paneInteractionActor.getSnapshot().context.preview;
  if (
    incoming === undefined ||
    !isCurrentDrag(incoming) ||
    preview?.targetPaneId !== target.sourcePaneId ||
    preview.targetTabId !== target.tabId
  ) {
    paneInteractionActor.send({ type: "dragCancelled" });
    return;
  }
  flushSync(() => {
    onDrop(incoming);
    paneInteractionActor.send({ type: "dragCommitted" });
  });
}

function handleTabKeyDown(
  event: ReactKeyboardEvent<HTMLDivElement>,
  handlers: Pick<
    WorkbenchTabDragSourceProps,
    "onClose" | "onKeyboardNavigate" | "onPress"
  >,
) {
  if (
    (event.key === "Backspace" || event.key === "Delete") &&
    handlers.onClose !== undefined
  ) {
    event.preventDefault();
    handlers.onClose();
    return;
  }
  const direction = tabNavigationDirection(event.key);
  if (direction !== undefined && handlers.onKeyboardNavigate !== undefined) {
    event.preventDefault();
    const tablist = event.currentTarget.closest('[role="tablist"]');
    handlers.onKeyboardNavigate(direction);
    requestAnimationFrame(() => {
      tablist
        ?.querySelector<HTMLElement>('[role="tab"][tabindex="0"]')
        ?.focus();
    });
    return;
  }
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    handlers.onPress();
  }
}

function tabNavigationDirection(key: string) {
  if (key === "ArrowRight") return "next" as const;
  if (key === "ArrowLeft") return "previous" as const;
  if (key === "Home") return "first" as const;
  if (key === "End") return "last" as const;
}

function isCurrentDrag(payload: TabDragPayload) {
  const interaction = paneInteractionActor.getSnapshot();
  return (
    interaction.value === "previewing" &&
    interaction.context.activeDrag?.sourcePaneId === payload.sourcePaneId &&
    interaction.context.activeDrag.tabId === payload.tabId
  );
}

function isNestedDragLeave(event: DragEvent<HTMLDivElement>) {
  return (
    event.relatedTarget instanceof Node &&
    event.currentTarget.contains(event.relatedTarget)
  );
}

export function PaneDivider({
  axis,
  onResize,
  splitId,
  unit = "fraction",
}: PaneDividerProps) {
  const theme = useTheme();
  const resizeDelivery = useCoalescedResizeDelivery(onResize);
  return createElement(
    "div",
    {
      "aria-label": `Resize ${splitId}`,
      "aria-orientation": axis === "horizontal" ? "vertical" : "horizontal",
      onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
        resizeDelivery.cancel();
        paneInteractionActor.send({ type: "resizeCancelled" });
      },
      onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        const parent =
          event.currentTarget.parentElement?.getBoundingClientRect();
        const totalSize = Math.max(
          axis === "horizontal" ? (parent?.width ?? 1) : (parent?.height ?? 1),
          1,
        );
        const position = axis === "horizontal" ? event.clientX : event.clientY;
        paneInteractionActor.send({
          resize: { position, splitId, totalSize, unit },
          type: "resizeStarted",
        });
      },
      onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const position = axis === "horizontal" ? event.clientX : event.clientY;
        const interaction = paneInteractionActor.getSnapshot();
        const resize = interaction.context.activeResize;
        if (interaction.value !== "resizing" || resize?.splitId !== splitId) {
          return;
        }
        const distance = position - resize.position;
        const delta =
          resize.unit === "pixel"
            ? distance
            : (distance / resize.totalSize) * 2;
        paneInteractionActor.send({ position, type: "resizeMoved" });
        resizeDelivery.move(delta);
      },
      onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
        resizeDelivery.commit();
        paneInteractionActor.send({ type: "resizeCommitted" });
      },
      role: "separator",
      style: dividerStyle(axis),
    },
    createElement("div", {
      style: dividerLineStyle(axis, readThemeColor(theme.border)),
    }),
  );
}

function useCoalescedResizeDelivery(onResize: (delta: number) => void) {
  const scheduledFrame = useRef<number | undefined>(undefined);
  const pendingDelta = useRef(0);
  const releaseFrame = () => {
    if (scheduledFrame.current === undefined) return;
    cancelAnimationFrame(scheduledFrame.current);
    scheduledFrame.current = undefined;
  };
  const flushPending = () => {
    const delta = pendingDelta.current;
    pendingDelta.current = 0;
    if (delta === 0) return;
    flushSync(() => {
      onResize(delta);
    });
  };
  useEffect(
    () => () => {
      releaseFrame();
      pendingDelta.current = 0;
    },
    [],
  );
  return {
    cancel: () => {
      releaseFrame();
      pendingDelta.current = 0;
    },
    commit: () => {
      releaseFrame();
      flushPending();
    },
    move: (delta: number) => {
      pendingDelta.current += delta;
      if (scheduledFrame.current !== undefined) return;
      flushPending();
      scheduledFrame.current = requestAnimationFrame(() => {
        scheduledFrame.current = undefined;
      });
    },
  };
}

function usePaneInteractionPreview() {
  return useSyncExternalStore(
    subscribeToPaneInteraction,
    () => paneInteractionActor.getSnapshot().context.preview,
  );
}

function usePaneInteractionDrag() {
  return useSyncExternalStore(
    subscribeToPaneInteraction,
    () => paneInteractionActor.getSnapshot().context.activeDrag,
  );
}

function createPaneDropPreview(input: {
  fill: string;
  labelBackground: string;
  outline: string;
  paneId: string;
  placement: PaneDropPlacement;
}) {
  const { fill, labelBackground, outline, paneId, placement } = input;
  const label =
    placement === "center"
      ? `Move tab to ${paneId}`
      : `Create pane ${placement} of ${paneId}`;
  return createElement(
    "div",
    {
      "aria-label": `Drop preview: ${label}`,
      "aria-live": "polite",
      "data-maia-pane-drop-preview": placement,
      style: panePreviewStyle(placement, fill, outline),
    },
    createElement(
      "div",
      { style: panePreviewLabelStyle(labelBackground, outline) },
      label,
    ),
  );
}

function readThemeColor(token: unknown) {
  const resolved: unknown = getVariable(token);
  if (typeof resolved !== "string") {
    throw new TypeError("A Tamagui theme color did not resolve to a string.");
  }
  return resolved;
}

function readTabDragPayload(event: DragEvent<HTMLElement>) {
  const encoded = event.dataTransfer.getData(tabDragMime);
  if (encoded.length === 0 || encoded.length > 256) return;
  try {
    const payload = JSON.parse(encoded) as Partial<TabDragPayload>;
    if (typeof payload.sourcePaneId !== "string") return;
    if (payload.sourcePaneId.length === 0 || payload.sourcePaneId.length > 64) {
      return;
    }
    if (
      typeof payload.tabId !== "string" ||
      payload.tabId.length === 0 ||
      payload.tabId.length > 64 ||
      !workbenchIdentifierPattern.test(payload.tabId) ||
      !workbenchIdentifierPattern.test(payload.sourcePaneId)
    ) {
      return;
    }
    return { sourcePaneId: payload.sourcePaneId, tabId: payload.tabId };
  } catch {
    return;
  }
}

const paneDropTargetStyle: CSSProperties = {
  display: "flex",
  flex: "1 1 0",
  minHeight: 0,
  minWidth: 0,
  overflow: "hidden",
  position: "relative",
};

function panePreviewStyle(
  placement: PaneDropPlacement,
  fill: string,
  outline: string,
): CSSProperties {
  const shared: CSSProperties = {
    alignItems: "center",
    background: fill,
    border: `2px solid ${outline}`,
    borderRadius: 8,
    display: "flex",
    justifyContent: "center",
    pointerEvents: "none",
    position: "absolute",
    transition: "inset 80ms ease, width 80ms ease, height 80ms ease",
    zIndex: 20,
  };
  switch (placement) {
    case "center":
      return { ...shared, bottom: 8, left: 8, right: 8, top: 50 };
    case "down":
      return {
        ...shared,
        bottom: 8,
        height: "calc((100% - 58px) / 2)",
        left: 8,
        right: 8,
      };
    case "left":
      return {
        ...shared,
        bottom: 8,
        left: 8,
        top: 50,
        width: "calc(50% - 12px)",
      };
    case "right":
      return {
        ...shared,
        bottom: 8,
        right: 8,
        top: 50,
        width: "calc(50% - 12px)",
      };
    case "up":
      return {
        ...shared,
        height: "calc((100% - 58px) / 2)",
        left: 8,
        right: 8,
        top: 50,
      };
  }
}

function panePreviewLabelStyle(
  background: string,
  foreground: string,
): CSSProperties {
  return {
    background,
    border: `1px solid ${foreground}`,
    borderRadius: 999,
    color: foreground,
    fontFamily: "system-ui, sans-serif",
    fontSize: 12,
    fontWeight: 700,
    padding: "5px 9px",
  };
}

function tabInsertionPreviewStyle(color: string): CSSProperties {
  return {
    background: color,
    borderRadius: 999,
    bottom: 4,
    boxShadow: `0 0 0 2px color-mix(in srgb, ${color} 24%, transparent)`,
    left: -2,
    pointerEvents: "none",
    position: "absolute",
    top: 4,
    width: 3,
    zIndex: 2,
  };
}

function dividerStyle(axis: PaneDividerProps["axis"]): CSSProperties {
  return axis === "horizontal"
    ? {
        alignItems: "center",
        cursor: "col-resize",
        display: "flex",
        flex: "0 0 6px",
        justifyContent: "center",
        marginLeft: -3,
        marginRight: -3,
        position: "relative",
        width: 6,
        zIndex: 3,
      }
    : {
        alignItems: "center",
        cursor: "row-resize",
        display: "flex",
        flex: "0 0 6px",
        height: 6,
        justifyContent: "center",
        marginBottom: -3,
        marginTop: -3,
        position: "relative",
        zIndex: 3,
      };
}

function dividerLineStyle(
  axis: PaneDividerProps["axis"],
  color: string,
): CSSProperties {
  return axis === "horizontal"
    ? { background: color, height: "100%", opacity: 0.72, width: 1 }
    : { background: color, height: 1, opacity: 0.72, width: "100%" };
}

export { type TabDragPayload } from "./workspace-pane-drag.contract";
