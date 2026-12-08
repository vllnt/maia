import {
  EXECUTOR_IDS,
  type Session,
  SESSION_SCHEMA_VERSION,
  sessionSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

const persistedSessionBaseFields = {
  createdAt: Schema.String,
  id: Schema.String,
  projectId: Schema.String,
  revision: Schema.String,
  state: Schema.String,
  updatedAt: Schema.String,
  workspaceId: Schema.String,
  workspaceRevision: Schema.String,
} as const;

const legacyCodexSessionSchema = Schema.Struct({
  ...persistedSessionBaseFields,
  runtime: Schema.Literal("codex"),
  schemaVersion: Schema.Literal(2),
});

const persistedCodexSessionSchema = Schema.Struct({
  ...persistedSessionBaseFields,
  profile: Schema.Literal("codex"),
  runtime: Schema.Literal("codex"),
  schemaVersion: Schema.Literal(3),
});

const persistedPiSessionSchema = Schema.Struct({
  ...persistedSessionBaseFields,
  profile: Schema.Literal("pi-rpc"),
  runtime: Schema.Literal(EXECUTOR_IDS.pi),
  schemaVersion: Schema.Literal(3),
});

const decodePersistedSession = Schema.decodeUnknownSync(
  Schema.Union([
    legacyCodexSessionSchema,
    persistedCodexSessionSchema,
    persistedPiSessionSchema,
  ]),
);

export type PersistedSessionIdentity =
  | { readonly profile: "codex"; readonly runtime: "codex" }
  | { readonly profile: "pi-rpc"; readonly runtime: typeof EXECUTOR_IDS.pi };

export type StoredSession = Session &
  PersistedSessionIdentity & { readonly useDefaultEffort?: true };

export const projectPersistedSession = (value: unknown): Session => {
  const current = sessionSchema.safeParse(value);
  if (current.success) return current.data;
  try {
    const persisted = decodePersistedSession(value);
    return sessionSchema.parse({
      createdAt: persisted.createdAt,
      id: persisted.id,
      projectId: persisted.projectId,
      revision: persisted.revision,
      schemaVersion: SESSION_SCHEMA_VERSION,
      state: persisted.state,
      updatedAt: persisted.updatedAt,
      workspaceId: persisted.workspaceId,
      workspaceRevision: persisted.workspaceRevision,
    });
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted session is invalid.",
    );
  }
};

/** The containment and permission mode a host-authority Session carries. */
const hostFields = (
  session: StoredSession,
): Pick<StoredSession, "containment" | "permission"> => ({
  ...(session.containment === undefined
    ? {}
    : { containment: session.containment }),
  ...(session.permission === undefined
    ? {}
    : { permission: session.permission }),
});

/** The reason a failed Session failed, or a recovering one stopped retrying. */
const stateReason = (
  session: StoredSession,
): Pick<StoredSession, "failure" | "recovery"> => {
  if (session.state === "failed" && session.failure !== undefined)
    return { failure: session.failure };
  if (session.state === "recovering" && session.recovery !== undefined)
    return { recovery: session.recovery };
  return {};
};

/** When a person archived and pinned the Session, as a spread. */
const marksOf = ({
  archivedAt,
  pinnedAt,
  usageLimit,
}: StoredSession): Pick<Session, "archivedAt" | "pinnedAt" | "usageLimit"> => ({
  ...(archivedAt === undefined ? {} : { archivedAt }),
  ...(pinnedAt === undefined ? {} : { pinnedAt }),
  ...(usageLimit === undefined ? {} : { usageLimit }),
});

/** The tool groups and MCP servers the Session started with, as a spread. */
const toolSetOf = ({
  mcpServers,
  tools,
}: StoredSession): Pick<Session, "mcpServers" | "tools"> => ({
  ...(mcpServers === undefined ? {} : { mcpServers }),
  ...(tools === undefined ? {} : { tools }),
});

export const projectStoredSession = (session: StoredSession): Session =>
  sessionSchema.parse({
    ...(session.agentDefinitionRef === undefined
      ? {}
      : { agentDefinitionRef: session.agentDefinitionRef }),
    ...hostFields(session),
    ...marksOf(session),
    createdAt: session.createdAt,
    ...(session.executor === undefined ? {} : { executor: session.executor }),
    ...stateReason(session),
    id: session.id,
    ...(session.labels === undefined ? {} : { labels: session.labels }),
    ...(session.latestTurnId === undefined
      ? {}
      : { latestTurnId: session.latestTurnId }),
    ...(session.parentSessionId === undefined
      ? {}
      : { parentSessionId: session.parentSessionId }),
    projectId: session.projectId,
    revision: session.revision,
    schemaVersion: SESSION_SCHEMA_VERSION,
    state: session.state,
    ...(session.title === undefined ? {} : { title: session.title }),
    ...toolSetOf(session),
    updatedAt: session.updatedAt,
    ...(session.wakeOnChildSettle === true ? { wakeOnChildSettle: true } : {}),
    workspaceId: session.workspaceId,
    workspaceRevision: session.workspaceRevision,
    ...(session.worktree === undefined ? {} : { worktree: session.worktree }),
  });

export const requirePersistedSessionIdentity = (input: {
  readonly profile: string;
  readonly runtime: string;
}): PersistedSessionIdentity => {
  if (input.runtime === "codex" && input.profile === "codex") {
    return { profile: "codex", runtime: "codex" };
  }
  if (input.runtime === EXECUTOR_IDS.pi && input.profile === "pi-rpc") {
    return { profile: "pi-rpc", runtime: EXECUTOR_IDS.pi };
  }
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The persisted session runtime identity is invalid.",
  );
};
