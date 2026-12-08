import type { DatabaseSync } from "node:sqlite";

import {
  INVOCATION_CONTEXT_ACTOR_LOCAL_USER,
  MAX_PROJECT_PAGE_AUTHOR_NAME_LENGTH,
  type ProjectPageActor,
} from "@maiaos/protocol";
import { Schema } from "effect";

const decodeTitle = Schema.decodeUnknownSync(
  Schema.Struct({ title: Schema.NullOr(Schema.String) }),
);
const decodeName = Schema.decodeUnknownSync(
  Schema.Struct({ name: Schema.String }),
);

/** One line of text, or none: control characters become spaces. */
const oneLine = (text: null | string | undefined): string | undefined => {
  const line = (text ?? "").replaceAll(/\p{Cc}+/gu, " ").trim();
  return line === "" ? undefined : line;
};

const sessionTitle = (database: DatabaseSync, sessionId: string) => {
  const row = database
    .prepare("SELECT title FROM sessions WHERE session_id = ?")
    .get(sessionId);
  return row === undefined ? undefined : oneLine(decodeTitle(row).title);
};

const routineName = (database: DatabaseSync, routineId: string) => {
  const row = database
    .prepare("SELECT name FROM routines WHERE routine_id = ?")
    .get(routineId);
  return row === undefined ? undefined : oneLine(decodeName(row).name);
};

/** A Session by its title now, else its Agent; with the routine whose fire drove it. */
const sessionName = (
  database: DatabaseSync,
  actor: ProjectPageActor & { readonly sessionId: string },
): string => {
  const base =
    sessionTitle(database, actor.sessionId) ??
    (actor.agent === undefined ? "A Session" : `Agent ${actor.agent}`);
  if (actor.routineId === undefined) return base;
  return `${base} via routine ${routineName(database, actor.routineId) ?? actor.routineId}`;
};

const principalName = ({ principal }: ProjectPageActor): string => {
  if (principal.kind === "node") return "Maia";
  if (principal.kind === "bot") return `Bot ${principal.id}`;
  return principal.id === INVOCATION_CONTEXT_ACTOR_LOCAL_USER
    ? "Operator"
    : principal.id;
};

const bounded = (name: string): string =>
  name.length > MAX_PROJECT_PAGE_AUTHOR_NAME_LENGTH
    ? `${name.slice(0, MAX_PROJECT_PAGE_AUTHOR_NAME_LENGTH - 1)}…`
    : name;

/**
 * The actor with the name every client prints: a Session's current title,
 * wherever the Session runs, with the routine whose fire drove its turn,
 * else the person, a bot or the Node. A read adds it; no revision stores it.
 */
export const namedActor = (
  database: DatabaseSync,
  actor: ProjectPageActor,
): ProjectPageActor => {
  const { sessionId } = actor;
  return {
    ...actor,
    name: bounded(
      sessionId === undefined
        ? principalName(actor)
        : sessionName(database, { ...actor, sessionId }),
    ),
  };
};
