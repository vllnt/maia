"use client";

import { createContext, type ReactNode, use, useMemo } from "react";

import type { Fault } from "../connection";
import { type Loaded, useFollowed } from "../host";
import { useProjectScope } from "../projects";

import { listProjectSessions, type ProjectSessions } from "./sessions";

/** How long the tree waits after an answer before it reads the Sessions again. */
const TREE_EVERY = "10 seconds";

/** The Sessions of every Project, followed, and the call that reads them again at once. */
export type SessionsScopeValue = {
  readonly refresh: () => void;
  readonly sessions: Loaded<ProjectSessions, Fault>;
};

const SessionsScopeContext = createContext<SessionsScopeValue | undefined>(
  undefined,
);

/**
 * Reads the Sessions of every Project the Node lists, and again every 10
 * seconds, once for the whole app: the sidebar tree and the centre pane both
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
  const { refresh, state } = useFollowed(program, "offline", {
    every: TREE_EVERY,
  });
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
