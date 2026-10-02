import { Effect, Ref } from "effect";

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

type TerminalSessionViewEventType = TerminalSessionViewEvent["type"];

export const initialTerminalSessionViewState: TerminalSessionViewState =
  "disconnected";

/** Every legal transition; an event a state does not list leaves it unchanged. */
export const terminalSessionTransitions: Readonly<
  Record<
    TerminalSessionViewState,
    Readonly<
      Partial<Record<TerminalSessionViewEventType, TerminalSessionViewState>>
    >
  >
> = {
  connecting: {
    connected: "observing",
    controlDenied: "denied",
    disconnect: "disconnected",
    exit: "exited",
    fail: "error",
    goOffline: "offline",
    markStale: "stale",
  },
  controlled: {
    disconnect: "disconnected",
    exit: "exited",
    fail: "error",
    goOffline: "offline",
    markStale: "stale",
    releaseControl: "observing",
  },
  controlPending: {
    controlDenied: "denied",
    controlReady: "controlled",
    disconnect: "disconnected",
    exit: "exited",
    fail: "error",
    goOffline: "offline",
    markStale: "stale",
  },
  denied: {
    controllerRequested: "controlPending",
    disconnect: "disconnected",
    exit: "exited",
    markStale: "stale",
    retry: "observing",
  },
  disconnected: { connect: "connecting" },
  error: { disconnect: "disconnected", retry: "connecting" },
  exited: { disconnect: "disconnected" },
  observing: {
    controllerRequested: "controlPending",
    disconnect: "disconnected",
    exit: "exited",
    fail: "error",
    goOffline: "offline",
    markStale: "stale",
  },
  offline: { disconnect: "disconnected", retry: "connecting" },
  stale: { disconnect: "disconnected", retry: "connecting" },
};

/** The state after `event`; an illegal event leaves the state unchanged. */
export const transitionTerminalSession = (
  state: TerminalSessionViewState,
  event: TerminalSessionViewEvent,
): TerminalSessionViewState =>
  terminalSessionTransitions[state][event.type] ?? state;

/** One terminal view lifecycle: its state lives in a `Ref`. */
export type TerminalSessionLifecycle = {
  /** Applies `event` and returns the resulting state. */
  readonly send: (
    event: TerminalSessionViewEvent,
  ) => Effect.Effect<TerminalSessionViewState>;
  readonly state: Effect.Effect<TerminalSessionViewState>;
};

export const makeTerminalSessionLifecycle: Effect.Effect<TerminalSessionLifecycle> =
  Effect.map(
    Ref.make<TerminalSessionViewState>(initialTerminalSessionViewState),
    (state) => ({
      send: (event) =>
        Ref.updateAndGet(state, (current) =>
          transitionTerminalSession(current, event),
        ),
      state: Ref.get(state),
    }),
  );
