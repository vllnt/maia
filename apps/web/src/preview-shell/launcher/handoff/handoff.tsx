"use client";

import {
  createContext,
  type ReactNode,
  use,
  useEffect,
  useMemo,
  useReducer,
  useState,
} from "react";

/** The launcher's step: everything, or the Project a new Session starts in. */
export type LauncherMode = "all" | "pick-project";

/** The launcher as a person left it open: its step and what they typed. */
export type ShownLauncher = {
  readonly mode: LauncherMode;
  readonly query: string;
};

/** The Node a connected page reaches: this machine's, or another. */
type Reached = "local" | "other";

/**
 * What a page keeps of its launcher across its first connection, which
 * mounts the page's tree again: the launcher open before it (`shown`), kept
 * if that connection reached this machine's Node and dropped otherwise.
 * `reached` is that first Node.
 */
export type LauncherHandoff = {
  readonly reached?: Reached;
  readonly shown?: ShownLauncher;
};

export type HandoffEvent =
  | { readonly kind: "noted"; readonly shown?: ShownLauncher }
  | { readonly kind: "reached"; readonly node: Reached };

export const BEFORE_CONNECTION: LauncherHandoff = {};

/**
 * Before the first connection a note keeps the launcher left open, or
 * nothing once it closed (`shown` absent); that connection keeps it for
 * this machine's Node alone. After it, a repeat of that first Node keeps
 * it, and every other event (another Node, a close, a note) drops it.
 */
export const handoffAfter = (
  handoff: LauncherHandoff,
  event: HandoffEvent,
): LauncherHandoff => {
  if (handoff.reached !== undefined)
    return (event.kind === "reached" && event.node === handoff.reached) ||
      handoff.shown === undefined
      ? handoff
      : { reached: handoff.reached };
  if (event.kind === "reached")
    return event.node === "local"
      ? { ...handoff, reached: event.node }
      : { reached: event.node };
  return event.shown === undefined ? BEFORE_CONNECTION : { shown: event.shown };
};

/** The launcher a tree on this machine's Node opens with; nothing before a connection or on another Node. */
export const offerOf = (
  handoff: LauncherHandoff,
  reached?: Reached,
): ShownLauncher | undefined =>
  reached === "local" ? handoff.shown : undefined;

type Slot = {
  readonly note: (shown?: ShownLauncher) => void;
  readonly offer?: ShownLauncher;
};

const Context = createContext<Slot | undefined>(undefined);

/**
 * Holds the launcher, in memory, above the tree a page keys by its Node,
 * so the tree its first connection mounts can open it where the person
 * left it, once. `reached` is the Node the page reaches, none before.
 */
export const LauncherHandoffProvider = ({
  children,
  reached,
}: {
  readonly children: ReactNode;
  readonly reached?: Reached;
}) => {
  const [handoff, dispatch] = useReducer(handoffAfter, BEFORE_CONNECTION);
  useEffect(() => {
    if (reached !== undefined) dispatch({ kind: "reached", node: reached });
  }, [reached]);
  const offer = offerOf(handoff, reached);
  const slot = useMemo(
    () => ({
      note: (shown?: ShownLauncher) => {
        dispatch(
          shown === undefined ? { kind: "noted" } : { kind: "noted", shown },
        );
      },
      ...(offer === undefined ? {} : { offer }),
    }),
    [offer],
  );
  return <Context value={slot}>{children}</Context>;
};

/** The nearest handoff: the launcher offered to this tree and the note of what is open; none outside the live shell. */
export const useLauncherHandoff = (): Slot | undefined => use(Context);

/** Whether the launcher is open: open at first where the handoff offers one, and a close drops that offer. */
export const useLauncherOpen = () => {
  const handoff = use(Context);
  const [open, setOpen] = useState(handoff?.offer !== undefined);
  return {
    ...(handoff?.offer === undefined ? {} : { offer: handoff.offer }),
    note: (mode: LauncherMode) => {
      handoff?.note({ mode, query: "" });
    },
    open,
    setOpen: (next: boolean) => {
      if (!next) handoff?.note();
      setOpen(next);
    },
  };
};
