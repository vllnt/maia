import type { DatabaseSync } from "node:sqlite";

import { AGENT_SCHEMA_VERSION, agentRecordSchema } from "@maiaos/protocol";

import {
  appendAgentRevision,
  insertAgent,
  readAgent,
} from "../../agents/index.js";
import { sessionTestRecordedAt } from "../database/index.js";

type TestAgent = {
  readonly agentId: string;
  readonly connectionId?: string;
  readonly harness?: "claude-code" | "codex-cli" | "maia-agent" | "pi";
  readonly homeSessionId?: string;
  readonly projectId: string;
  /** Spec fields laid over the defaults, such as a tool selection. */
  readonly spec?: Readonly<Record<string, unknown>>;
};

const testAgentRecord = ({
  agentId,
  connectionId,
  harness = "codex-cli",
  homeSessionId,
  projectId,
  spec,
}: TestAgent) =>
  agentRecordSchema.parse({
    contentDigest: `sha256:${"0".repeat(64)}`,
    createdAt: sessionTestRecordedAt,
    id: agentId,
    projectId,
    revision: "1",
    schemaVersion: AGENT_SCHEMA_VERSION,
    spec: {
      accountableActorId: "actor_local_user",
      ...(connectionId === undefined ? {} : { connectionId }),
      harness,
      ...(homeSessionId === undefined ? {} : { homeSessionId }),
      instruction: "Triage the queue.",
      name: "Triage",
      placement: "local",
      ...spec,
    },
    state: "active",
    updatedAt: sessionTestRecordedAt,
  });

/** An active Agent of the Project at revision 1 (Codex unless `harness` says otherwise), bound to `connectionId` and `homeSessionId` when you pass them. */
export const seedTestAgent = (
  database: DatabaseSync,
  agent: TestAgent,
): void => {
  const created = testAgentRecord(agent);
  insertAgent(database, created);
  appendAgentRevision(database, created);
};

type TestAgentSession = {
  readonly agentId: string;
  readonly archivedAt?: string;
  readonly hostAuthority?: boolean;
  readonly sessionId: string;
  readonly state?: "failed" | "idle" | "running" | "stopped";
};

/**
 * A Session of the Agent's revision 1 in `workspace_01`, `running` unless
 * `state` says otherwise and archived when you pass `archivedAt`. It skips the
 * foreign keys, so the Workspace need not exist.
 */
export const seedTestAgentSession = (
  database: DatabaseSync,
  session: TestAgentSession,
): void => {
  const { agentId, archivedAt, hostAuthority, sessionId, state } = session;
  database.exec("PRAGMA foreign_keys = OFF");
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
         profile, state, revision, archived_at, created_at, updated_at, host_authority)
       VALUES (?, 'workspace_01', 1, 'pi', 'pi-rpc', ?, 1, NULLIF(?, ''), ?, ?, ?)`,
    )
    .run(
      sessionId,
      state ?? "running",
      archivedAt ?? "",
      sessionTestRecordedAt,
      sessionTestRecordedAt,
      hostAuthority ? 1 : 0,
    );
  database
    .prepare(
      "INSERT INTO session_agents(session_id, agent_id, agent_revision) VALUES (?, ?, 1)",
    )
    .run(sessionId, agentId);
  database.exec("PRAGMA foreign_keys = ON");
};

/** Appends the disabling revision; a disabled Agent stays disabled. */
export const disableTestAgent = (
  database: DatabaseSync,
  agentId: string,
  at: string,
): void => {
  const current = readAgent(database, agentId);
  appendAgentRevision(database, {
    ...current,
    revision: String(BigInt(current.revision) + 1n),
    state: "disabled",
    updatedAt: at,
  });
};
