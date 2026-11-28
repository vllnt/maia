import type { AgentRecord, Routine } from "@maiaos/sdk";
import { Effect } from "effect";

import { readNode } from "../../connection";
import type { Route } from "../../preview-shell";
import type { SessionEntry } from "../../session-state";

import type { LiveSnapshot } from "..";

/**
 * A record the address names that the snapshot's lists lack: a Session,
 * an Agent or a Routine past the pages the shell read. The page reads it by
 * its id, so its own link opens it whatever its place in the lists.
 */
export type Missing = {
  readonly id: string;
  readonly kind: "agent" | "routine" | "session";
};

/** What the Node gave for a missing record: the record, in the shape the snapshot holds. */
export type Opened =
  | { readonly agent: AgentRecord; readonly kind: "agent" }
  | { readonly entry: SessionEntry; readonly kind: "session" }
  | { readonly kind: "routine"; readonly routine: Routine };

const hasSession = (live: LiveSnapshot, sessionId: string) =>
  [...live.byProject.values()].some((entries) =>
    entries.some(({ session }) => session.id === sessionId),
  );

const missingSession = (
  live: LiveSnapshot,
  sessionId: string | undefined,
): Missing | undefined =>
  sessionId === undefined || hasSession(live, sessionId)
    ? undefined
    : { id: sessionId, kind: "session" };

/** The Agent of an Agent route the snapshot lacks, else its Session the snapshot lacks. */
const missingOfAgent = (
  live: LiveSnapshot,
  {
    agentId,
    sessionId,
  }: { readonly agentId: string; readonly sessionId?: string },
): Missing | undefined =>
  (live.agents ?? []).some(({ id }) => id === agentId)
    ? missingSession(live, sessionId)
    : { id: agentId, kind: "agent" };

const missingRoutine = (
  live: LiveSnapshot,
  routineId: string,
): Missing | undefined =>
  (live.routines ?? []).some(({ id }) => id === routineId)
    ? undefined
    : { id: routineId, kind: "routine" };

/** The record the route names that the snapshot lacks; none when the snapshot holds it or the route names none. */
export const missingOf = (
  route: Route | undefined,
  live: LiveSnapshot,
): Missing | undefined => {
  switch (route?.kind) {
    case "session":
    case "loose-session":
      return missingSession(live, route.sessionId);
    case "agent":
      return missingOfAgent(live, route);
    case "project-routine":
    case "routine":
      return missingRoutine(live, route.routineId);
    case undefined:
    case "agents":
    case "goal":
    case "goals":
    case "inbox":
    case "new":
    case "new-loose":
    case "new-session":
    case "project":
    case "routines":
    case "settings":
    case "workspace":
      return undefined;
  }
};

/** Reads one missing record by its id (`session.show`, `agents.show`, `routine.show`). */
export const readOpened = ({ id, kind }: Missing) => {
  switch (kind) {
    case "session":
      return readNode((client, options) =>
        client.showSession({ sessionId: id }, options),
      ).pipe(
        Effect.map(({ session }): Opened => ({ entry: { session }, kind })),
      );
    case "agent":
      return readNode((client, options) =>
        client.showAgent({ agentId: id }, options),
      ).pipe(Effect.map(({ agent }): Opened => ({ agent, kind })));
    case "routine":
      return readNode((client, options) =>
        client.showRoutine({ routineId: id }, options),
      ).pipe(Effect.map(({ routine }): Opened => ({ kind, routine })));
  }
};

const withEntry = (live: LiveSnapshot, entry: SessionEntry): LiveSnapshot => {
  const { id, projectId } = entry.session;
  const listed = live.byProject.get(projectId);
  if (listed === undefined || hasSession(live, id)) return live;
  return {
    ...live,
    byProject: new Map(live.byProject).set(projectId, [...listed, entry]),
  };
};

/**
 * The snapshot with the record the page read by its id: a Session joins its
 * Project's list, an Agent or a Routine its list. A record of a Project the
 * snapshot does not hold stays out, so the page says the address shows nothing.
 */
export const withOpened = (
  live: LiveSnapshot,
  opened: Opened | undefined,
): LiveSnapshot => {
  switch (opened?.kind) {
    case undefined:
      return live;
    case "session":
      return withEntry(live, opened.entry);
    case "agent":
      return live.byProject.has(opened.agent.projectId) &&
        !(live.agents ?? []).some(({ id }) => id === opened.agent.id)
        ? { ...live, agents: [...(live.agents ?? []), opened.agent] }
        : live;
    case "routine":
      return (live.routines ?? []).some(({ id }) => id === opened.routine.id)
        ? live
        : { ...live, routines: [...(live.routines ?? []), opened.routine] };
  }
};
