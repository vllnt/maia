import { setup } from "xstate";

export type TerminalSessionViewState =
  | "connecting"
  | "controlled"
  | "controlPending"
  | "denied"
  | "disconnected"
  | "error"
  | "exited"
  | "observing"
  | "offline"
  | "stale";

export type TerminalSessionViewEvent =
  | { type: "connect" }
  | { type: "connected" }
  | { type: "controlDenied" }
  | { type: "controllerRequested" }
  | { type: "controlReady" }
  | { type: "disconnect" }
  | { type: "exit" }
  | { type: "fail" }
  | { type: "goOffline" }
  | { type: "markStale" }
  | { type: "releaseControl" }
  | { type: "retry" };

export const terminalSessionMachine = setup({
  types: {
    events: {} as TerminalSessionViewEvent,
  },
}).createMachine({
  id: "terminal-session-view",
  initial: "disconnected",
  states: {
    connecting: {
      on: {
        connected: "observing",
        controlDenied: "denied",
        disconnect: "disconnected",
        exit: "exited",
        fail: "error",
        goOffline: "offline",
        markStale: "stale",
      },
    },
    controlled: {
      on: {
        disconnect: "disconnected",
        exit: "exited",
        fail: "error",
        goOffline: "offline",
        markStale: "stale",
        releaseControl: "observing",
      },
    },
    controlPending: {
      on: {
        controlDenied: "denied",
        controlReady: "controlled",
        disconnect: "disconnected",
        exit: "exited",
        fail: "error",
        goOffline: "offline",
        markStale: "stale",
      },
    },
    denied: {
      on: {
        controllerRequested: "controlPending",
        disconnect: "disconnected",
        exit: "exited",
        markStale: "stale",
        retry: "observing",
      },
    },
    disconnected: { on: { connect: "connecting" } },
    error: { on: { disconnect: "disconnected", retry: "connecting" } },
    exited: { on: { disconnect: "disconnected" } },
    observing: {
      on: {
        controllerRequested: "controlPending",
        disconnect: "disconnected",
        exit: "exited",
        fail: "error",
        goOffline: "offline",
        markStale: "stale",
      },
    },
    offline: { on: { disconnect: "disconnected", retry: "connecting" } },
    stale: { on: { disconnect: "disconnected", retry: "connecting" } },
  },
});
