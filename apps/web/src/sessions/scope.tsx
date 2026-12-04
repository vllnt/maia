"use client";

import { createContext, type ReactNode, use, useMemo } from "react";

import { type Fault, followChanges } from "../connection";
import { type Loaded, useFollowed } from "../host";
import { useProjectScope } from "../projects";

import {
  listProjectSessions,
  type ProjectSessions,
  TREE_INTEREST,
} from "./sessions";

/**
 * The tree reads the Sessions again at each change the Node commits of what
 * it shows (`TREE_INTEREST`), not at every change of every record; every 10
 * seconds while the change stream is down.
 */
const TREE_PACE = followChanges(TREE_INTEREST, "10 seconds");

/** The Sessions of every Project, followed, and the call that reads them again at once. */
export type SessionsScopeValue = {
  readonly refresh: () => void;
  readonly sessions: Loaded<ProjectSessions, Fault>;
};

const SessionsScopeContext = createContext<SessionsScopeValue | undefined>(
  undefined,
);

/**
 * Reads the Sessions of every Project the Node lists, and again at each
 * change the Node commits, once for the whole app: the sidebar tree and the centre pane both
 * read from it, so a Session is never shown in two states.
 */
export const SessionsScope = ({
  children,
}: {
  readonly children: ReactNode;
}) => {
  const { projects } = useProjectScope();
  const ids = useMemo(
    () =>
      projects.status === "ready" ? projects.value.map(({ id }) => id) : [],
    [projects],
  );
  const program = useMemo(() => listProjectSessions(ids), [ids]);
  const { refresh, state } = useFollowed(program, "offline", TREE_PACE);
  const value = useMemo(
    (): SessionsScopeValue => ({ refresh, sessions: state }),
    [refresh, state],
  );
  return <SessionsScopeContext value={value}>{children}</SessionsScopeContext>;
};

/** The followed Sessions; outside `SessionsScope` is a bug. */
export const useSessionsScope = (): SessionsScopeValue => {
  const value = use(SessionsScopeContext);
  if (value === undefined)
    throw new Error("Render this inside <SessionsScope>.");
  return value;
};
