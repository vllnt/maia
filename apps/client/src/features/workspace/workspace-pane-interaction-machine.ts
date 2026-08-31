import { assign, setup } from "xstate";

import type {
  PaneSplitDirection,
  WorkbenchTabId,
} from "./workspace-pane-model";

type DragDescriptor = {
  sourcePaneId: string;
  tabId: WorkbenchTabId;
};

type DropPreview = {
  placement: "center" | PaneSplitDirection;
  targetPaneId: string;
  targetTabId?: WorkbenchTabId;
};

type ResizeDescriptor = {
  position: number;
  splitId: string;
  totalSize: number;
  unit: "fraction" | "pixel";
};

type PaneInteractionContext = {
  activeDrag?: DragDescriptor;
  activeResize?: ResizeDescriptor;
  preview?: DropPreview;
};

type PaneInteractionEvent =
  | { payload: DragDescriptor; type: "dragStarted" }
  | { position: number; type: "resizeMoved" }
  | { preview: DropPreview; type: "dragPreviewed" }
  | { resize: ResizeDescriptor; type: "resizeStarted" }
  | { type: "dragCancelled" }
  | { type: "dragCommitted" }
  | { type: "dragExited" }
  | { type: "resizeCancelled" }
  | { type: "resizeCommitted" };

const initialPaneInteractionContext: PaneInteractionContext = {};

export const paneInteractionMachine = setup({
  actions: {
    clearInteraction: assign({
      activeDrag: undefined,
      activeResize: undefined,
      preview: undefined,
    }),
    clearPreview: assign({ preview: undefined }),
    rememberDrag: assign({
      activeDrag: ({ event }) =>
        event.type === "dragStarted" ? event.payload : undefined,
      preview: undefined,
    }),
    rememberPreview: assign({
      preview: ({ event }) =>
        event.type === "dragPreviewed" ? event.preview : undefined,
    }),
    rememberResize: assign({
      activeResize: ({ event }) =>
        event.type === "resizeStarted" ? event.resize : undefined,
    }),
    rememberResizePosition: assign({
      activeResize: ({ context, event }) =>
        context.activeResize === undefined || event.type !== "resizeMoved"
          ? context.activeResize
          : { ...context.activeResize, position: event.position },
    }),
  },
  types: {
    context: initialPaneInteractionContext,
    events: {} as PaneInteractionEvent,
  },
}).createMachine({
  context: initialPaneInteractionContext,
  id: "workspace-pane-interaction",
  initial: "idle",
  states: {
    dragging: {
      on: {
        dragCancelled: {
          actions: "clearInteraction",
          target: "idle",
        },
        dragPreviewed: {
          actions: "rememberPreview",
          target: "previewing",
        },
      },
    },
    idle: {
      on: {
        dragStarted: {
          actions: "rememberDrag",
          target: "dragging",
        },
        resizeStarted: {
          actions: "rememberResize",
          target: "resizing",
        },
      },
    },
    previewing: {
      on: {
        dragCancelled: {
          actions: "clearInteraction",
          target: "idle",
        },
        dragCommitted: {
          actions: "clearInteraction",
          target: "idle",
        },
        dragExited: {
          actions: "clearPreview",
          target: "dragging",
        },
        dragPreviewed: { actions: "rememberPreview" },
      },
    },
    resizing: {
      on: {
        resizeCancelled: {
          actions: "clearInteraction",
          target: "idle",
        },
        resizeCommitted: {
          actions: "clearInteraction",
          target: "idle",
        },
        resizeMoved: { actions: "rememberResizePosition" },
      },
    },
  },
});
