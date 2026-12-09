"use client";

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  afterPaint,
  browserStorage,
  focusById,
  onWindowKeyDown,
} from "./browser";
import { isFocusTerminalKey } from "./drag";
import {
  activatePane,
  closePane,
  defaultLayoutOf,
  type DockId,
  type DockLayout,
  type DockScope,
  inScope,
  isOpen,
  movePane,
  openPane,
  type PaneKind,
  type Place,
  setCollapsed,
  toggleDock,
  toggleMaximized,
  unfoldDock,
} from "./layout";
import { TERMINAL_ID } from "./panes";
import { readLayout, writeLayout } from "./storage";

/** A tab on the move between pointer down and up, and where it would land. */
export type DragState = {
  readonly over?: Place & { readonly x: number };
  readonly pane: PaneKind;
};

/**
 * A place inside a pane that a surface asked the dock to show: a file, at a
 * line when it names one. `seq` grows with each request, so asking for the
 * same file again shows it again. The pane reads it from `useDock().target`.
 */
export type PaneTarget = {
  readonly line?: number;
  readonly pane: PaneKind;
  readonly path: string;
  readonly seq: number;
};

export type Opened = { readonly pane: PaneKind; readonly seq: number };

/** What the dock offers the frame and its own areas. */
export type DockApi = {
  readonly activate: (pane: PaneKind) => void;
  /** Applies any pure layout step, such as a tab menu action. */
  readonly apply: (step: (layout: DockLayout) => DockLayout) => void;
  readonly close: (pane: PaneKind) => void;
  readonly drag?: DragState;
  /** Opens the terminal wherever it lives and moves focus into it. */
  readonly focusTerminal: () => void;
  readonly isOpen: (dock: DockId) => boolean;
  readonly layout: DockLayout;
  readonly move: (pane: PaneKind, place: Place) => void;
  /** Brings a pane of the scope into sight; on a phone the frame shows the right panel's sheet for it (`opened`). */
  readonly open: (pane: PaneKind, dock?: DockId) => void;
  /** Opens a pane wherever it lives and asks it to show one file, at a line when given (a chat's file link opens Changes so). */
  readonly openAt: (
    pane: PaneKind,
    at: { readonly line?: number; readonly path: string },
  ) => void;
  /** The pane `open` or `openAt` last brought into sight; `seq` grows with each. */
  readonly opened?: Opened;
  /** The browser's stored layout replaced the first frame's default; a URL that names a tab waits for it. */
  readonly ready: boolean;
  /** Asks the next Project tab a URL names to open the panel (on a phone, its sheet): "All" and the panel commands do. */
  readonly revealNext: () => void;
  readonly scope: DockScope;
  readonly setCollapsed: (dock: DockId, collapsed: boolean) => void;
  readonly setDrag: (drag?: DragState) => void;
  /** Whether `revealNext` asked since the last call; the call clears the request. */
  readonly takeReveal: () => boolean;
  /** The place `openAt` last asked a pane to show; absent until a surface asks. */
  readonly target?: PaneTarget;
  readonly toggle: (dock: DockId) => void;
  readonly toggleMaximized: (dock: DockId) => void;
};

const DockContext = createContext<DockApi | undefined>(undefined);

/** The dock of the nearest `DockHost`. */
export const useDock = (): DockApi => {
  const api = useContext(DockContext);
  if (api === undefined) throw new Error("useDock needs a DockHost above it.");
  return api;
};

/** The layout, the Session it belongs to (none for a Project's), and whether the browser's copy has loaded. */
type Held = {
  readonly layout: DockLayout;
  readonly loaded: boolean;
  readonly sessionId?: string;
};

const heldOf = (loaded: boolean, sessionId?: string): Held => ({
  layout: loaded
    ? readLayout(browserStorage(), sessionId)
    : defaultLayoutOf(sessionId === undefined ? "project" : "session"),
  loaded,
  ...(sessionId === undefined ? {} : { sessionId }),
});

/**
 * The layout of the page in view, read from the browser once mounted and
 * stored on every change. Moving to another Session or to a Project reads
 * that page's layout before the frame paints, so a Session never flashes a
 * Project's tabs.
 */
const useStoredLayout = (sessionId?: string) => {
  const [held, setHeld] = useState(() => heldOf(false, sessionId));
  if (held.sessionId !== sessionId) setHeld(heldOf(held.loaded, sessionId));
  // Server HTML uses the default; the stored layout replaces it on the first frame after hydration.
  useEffect(
    () =>
      afterPaint(() => {
        setHeld((current) => heldOf(true, current.sessionId));
      }),
    [],
  );
  useEffect(() => {
    if (held.loaded) writeLayout(held.layout, browserStorage(), held.sessionId);
  }, [held]);
  const setLayout = useCallback((step: (current: DockLayout) => DockLayout) => {
    setHeld((current) => ({ ...current, layout: step(current.layout) }));
  }, []);
  return { layout: held.layout, ready: held.loaded, setLayout };
};

/** Moves focus into the terminal on the frame after each request, once it shows. */
const useTerminalFocus = () => {
  const [request, setRequest] = useState(0);
  useEffect(
    () =>
      request === 0
        ? undefined
        : afterPaint(() => {
            focusById(TERMINAL_ID);
          }),
    [request],
  );
  return useCallback(() => {
    setRequest((count) => count + 1);
  }, []);
};

/** A one-time request that the next Project tab a URL names opens the panel. */
const useRevealRequest = () => {
  const asked = useRef(false);
  const revealNext = useCallback(() => {
    asked.current = true;
  }, []);
  const takeReveal = useCallback(() => {
    const was = asked.current;
    asked.current = false;
    return was;
  }, []);
  return { revealNext, takeReveal };
};

type Bump<TValue> = (step: (last?: TValue) => TValue) => void;

/** The state `DockHost` holds, which the dock's API carries unchanged. */
type DockState = Pick<
  DockApi,
  | "drag"
  | "layout"
  | "opened"
  | "ready"
  | "revealNext"
  | "scope"
  | "setDrag"
  | "takeReveal"
  | "target"
>;

/** The setters the dock's API calls. */
type DockSetters = {
  readonly requestTerminalFocus: () => void;
  readonly setLayout: (step: (current: DockLayout) => DockLayout) => void;
  readonly setOpened: Bump<Opened>;
  readonly setTarget: Bump<PaneTarget>;
};

const nextSeq = (last?: { readonly seq: number }) => (last?.seq ?? 0) + 1;

/** Opens a pane of the scope and records it in `opened`; a tool's key on a Project's page opens nothing. */
const openerOf =
  (scope: DockScope, { setLayout, setOpened }: DockSetters) =>
  (pane: PaneKind, dock?: DockId) => {
    if (!inScope(scope, pane)) return false;
    setLayout((current) => openPane(current, pane, dock));
    setOpened((last) => ({ pane, seq: nextSeq(last) }));
    return true;
  };

const dockApiOf = (state: DockState, setters: DockSetters): DockApi => {
  const { layout, scope } = state;
  const { requestTerminalFocus, setLayout: apply } = setters;
  const open = openerOf(scope, setters);
  return {
    ...state,
    activate: (pane) => {
      apply((current) => activatePane(current, pane));
    },
    apply,
    close: (pane) => {
      apply((current) => closePane(current, pane));
    },
    focusTerminal: () => {
      if (open("terminal")) requestTerminalFocus();
    },
    isOpen: (dock) => isOpen(layout, dock),
    move: (pane, place) => {
      apply((current) => movePane(current, pane, place));
    },
    open: (pane, dock) => {
      open(pane, dock);
    },
    openAt: (pane, { line, path }) => {
      if (!open(pane)) return;
      setters.setTarget((last) => ({
        ...(line === undefined ? {} : { line }),
        pane,
        path,
        seq: nextSeq(last),
      }));
    },
    setCollapsed: (dock, collapsed) => {
      apply((current) =>
        collapsed
          ? setCollapsed(current, dock, true)
          : unfoldDock(current, dock, scope),
      );
    },
    toggle: (dock) => {
      apply((current) => toggleDock(current, dock, scope));
    },
    toggleMaximized: (dock) => {
      apply((current) => toggleMaximized(current, dock));
    },
  };
};

/**
 * Owns the dock layout for everything under it: mount it once in the
 * Workspace layout, so the docks keep their tabs while a person moves
 * between Sessions. It listens for Ctrl+` (focus the terminal); the frame's
 * key map owns Mod+J and calls `toggle("bottom")`.
 */
export const DockHost = ({
  children,
  sessionId,
}: {
  readonly children: ReactNode;
  /** The Session the page shows: its panes, else the Project's. */
  readonly sessionId?: string;
}) => {
  const scope: DockScope = sessionId === undefined ? "project" : "session";
  const { layout, ready, setLayout } = useStoredLayout(sessionId);
  const [drag, setDrag] = useState<DragState>();
  const [target, setTarget] = useState<PaneTarget>();
  const [opened, setOpened] = useState<Opened>();
  const requestTerminalFocus = useTerminalFocus();
  const { revealNext, takeReveal } = useRevealRequest();

  const api = useMemo(
    () =>
      dockApiOf(
        {
          layout,
          ready,
          revealNext,
          scope,
          setDrag,
          takeReveal,
          ...(drag === undefined ? {} : { drag }),
          ...(opened === undefined ? {} : { opened }),
          ...(target === undefined ? {} : { target }),
        },
        { requestTerminalFocus, setLayout, setOpened, setTarget },
      ),
    [
      drag,
      layout,
      opened,
      ready,
      requestTerminalFocus,
      revealNext,
      scope,
      setLayout,
      takeReveal,
      target,
    ],
  );

  const { focusTerminal } = api;
  useEffect(
    () =>
      onWindowKeyDown((event) => {
        if (!isFocusTerminalKey(event)) return;
        event.preventDefault();
        focusTerminal();
      }),
    [focusTerminal],
  );

  return <DockContext.Provider value={api}>{children}</DockContext.Provider>;
};
