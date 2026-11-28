"use client";

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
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
  DEFAULT_LAYOUT,
  type DockId,
  type DockLayout,
  isOpen,
  movePane,
  openPane,
  type PaneKind,
  type Place,
  setCollapsed,
  toggleDock,
  toggleMaximized,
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
  readonly open: (pane: PaneKind, dock?: DockId) => void;
  /** Opens a pane wherever it lives and asks it to show one file, at a line when given (a chat's file link opens Changes so). */
  readonly openAt: (
    pane: PaneKind,
    at: { readonly line?: number; readonly path: string },
  ) => void;
  readonly setCollapsed: (dock: DockId, collapsed: boolean) => void;
  readonly setDrag: (drag?: DragState) => void;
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

/** The layout, read from the browser once mounted and stored on every change. */
const useStoredLayout = () => {
  const [layout, setLayout] = useState(DEFAULT_LAYOUT);
  const [loaded, setLoaded] = useState(false);
  // Server HTML uses the default; the stored layout replaces it on the first frame after hydration.
  useEffect(
    () =>
      afterPaint(() => {
        setLayout(readLayout(browserStorage()));
        setLoaded(true);
      }),
    [],
  );
  useEffect(() => {
    if (loaded) writeLayout(layout, browserStorage());
  }, [layout, loaded]);
  return [layout, setLayout] as const;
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

/**
 * Owns the dock layout for everything under it: mount it once in the
 * Workspace layout, so the docks keep their tabs while a person moves
 * between Sessions. It listens for Ctrl+` (focus the terminal); the frame's
 * key map owns Mod+J and calls `toggle("bottom")`.
 */
export const DockHost = ({ children }: { readonly children: ReactNode }) => {
  const [layout, setLayout] = useStoredLayout();
  const [drag, setDrag] = useState<DragState>();
  const [target, setTarget] = useState<PaneTarget>();
  const requestTerminalFocus = useTerminalFocus();

  const api = useMemo((): DockApi => {
    const apply = (step: (current: DockLayout) => DockLayout) => {
      setLayout(step);
    };
    return {
      activate: (pane) => {
        apply((current) => activatePane(current, pane));
      },
      apply,
      close: (pane) => {
        apply((current) => closePane(current, pane));
      },
      drag,
      focusTerminal: () => {
        apply((current) => openPane(current, "terminal"));
        requestTerminalFocus();
      },
      isOpen: (dock) => isOpen(layout, dock),
      layout,
      move: (pane, place) => {
        apply((current) => movePane(current, pane, place));
      },
      open: (pane, dock) => {
        apply((current) => openPane(current, pane, dock));
      },
      openAt: (pane, { line, path }) => {
        apply((current) => openPane(current, pane));
        setTarget((last) => ({
          ...(line === undefined ? {} : { line }),
          pane,
          path,
          seq: (last?.seq ?? 0) + 1,
        }));
      },
      setCollapsed: (dock, collapsed) => {
        apply((current) => setCollapsed(current, dock, collapsed));
      },
      setDrag,
      toggle: (dock) => {
        apply((current) => toggleDock(current, dock));
      },
      toggleMaximized: (dock) => {
        apply((current) => toggleMaximized(current, dock));
      },
      ...(target === undefined ? {} : { target }),
    };
  }, [drag, layout, requestTerminalFocus, setLayout, target]);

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
