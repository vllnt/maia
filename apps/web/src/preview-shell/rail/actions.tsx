"use client";

import {
  createContext,
  type ReactNode,
  useContext,
  useState,
  useSyncExternalStore,
} from "react";

import {
  decodeExpandChoices,
  encodeExpandChoices,
  EXPAND_STORAGE_KEY,
  isProjectExpanded,
  withProjectExpanded,
} from "./state";

import type { AgentRow } from "..";

/** What the frame does for an Agent row's context menu; Rename happens in the row itself. */
export type AgentMenuAction = "delete" | "settings";

/** A stored string, or `undefined` when the storage holds none. */
type ReadStored = (key: string) => string | undefined;

/** The two storage calls the rail uses; the frame hands out the browser's. */
export type RailStorage = {
  readonly read: ReadStored;
  readonly write: (key: string, value: string) => void;
};

/**
 * What the frame lends the rail beyond its rows' routes: the New Session
 * opener, the Inbox count, the platform, "+ New Agent", the browser storage
 * for the rail's own UI state, and the Agent menu's actions. Every field is
 * optional, so a frame without them still renders the rail.
 */
export type RailActions = {
  /** The Inbox's unread count: a blue badge; absent or 0 shows none. */
  readonly inboxUnread?: number;
  /** True on macOS and iOS. */
  readonly isMac?: boolean;
  /** New Session's keys as they work here, printed: `N` in a browser, `⌘N` in the Desktop app. Absent reads `N`. */
  readonly newSessionHint?: string;
  /** "+ New Agent" under a Project: the frame opens the New Agent sheet. Absent leaves the row inert. */
  readonly onAddAgent?: (projectId: string) => void;
  readonly onAgentMenu?: (action: AgentMenuAction, agent: AgentRow) => void;
  /** Opens the launcher at its New Session step (No Project, then the Projects). */
  readonly onNewSession?: () => void;
  /** An inline rename, confirmed with Enter or by leaving the field; absent hides Rename. */
  readonly onRenameAgent?: (agent: AgentRow, name: string) => void;
  /** A person picks a Project's "All N Sessions" row: the frame shows the panel (on a phone, its sheet) once Home opens. */
  readonly onShowAll?: () => void;
  /** The browser storage for per-viewer UI state (which Projects are open); absent keeps it for the visit. */
  readonly storage?: RailStorage;
};

const RailActionsContext = createContext<RailActions>({});

export const RailActionsProvider = ({
  actions,
  children,
}: {
  readonly actions: RailActions;
  readonly children: ReactNode;
}) => <RailActionsContext value={actions}>{children}</RailActionsContext>;

export const useRailActions = (): RailActions => useContext(RailActionsContext);

/** The rails on the page that read the stored choices, told when one writes them. */
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const readNothing = (): string | undefined => undefined;

/**
 * Which Projects show their Agents: the person's choices, kept in the
 * frame's browser storage (per viewer, never data), and the active Project
 * open until the person closes it. The server and the first render read no
 * storage, so both agree; a frame without storage keeps the choices for the
 * visit.
 */
export const useProjectExpansion = (activeProjectId?: string) => {
  const { storage } = useRailActions();
  const [memory, setMemory] = useState<string | undefined>();
  const stored = useSyncExternalStore(
    subscribe,
    () => storage?.read(EXPAND_STORAGE_KEY),
    readNothing,
  );
  const choices = decodeExpandChoices(storage === undefined ? memory : stored);
  const setExpanded = (projectId: string, expanded: boolean) => {
    const next = encodeExpandChoices(
      withProjectExpanded(choices, projectId, expanded),
    );
    if (storage === undefined) {
      setMemory(next);
      return;
    }
    storage.write(EXPAND_STORAGE_KEY, next);
    listeners.forEach((listener) => {
      listener();
    });
  };
  return {
    isExpanded: (projectId: string) =>
      isProjectExpanded(choices, projectId, activeProjectId),
    setExpanded,
  };
};
