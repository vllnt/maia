import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  AGENT_SCHEMA_VERSION,
  type AgentRecord,
  agentRecordSchema,
  type AgentSpec,
} from "@maiaos/protocol";
import { Schema } from "effect";

import {
  canonicalJson,
  decodeJsonObject,
  hash,
} from "../../canonical-json/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

/** Names the content of an Agent, not its state: a disabled revision keeps it. */
export const agentContentDigest = (
  projectId: string,
  spec: AgentSpec,
): string => `sha256:${hash(canonicalJson({ projectId, spec }))}`;

const rowSchema = Schema.Struct({
  contentDigest: Schema.String,
  createdAt: Schema.String,
  id: Schema.String,
  projectId: Schema.String,
  revision: Schema.BigInt,
  sequence: Schema.BigInt,
  specJson: Schema.String,
  state: Schema.String,
  updatedAt: Schema.String,
});
const decodeRow = Schema.decodeUnknownSync(rowSchema);

const AGENT_SELECT = `SELECT agents.sequence, agents.agent_id AS id,
  agents.project_id AS projectId, agents.created_at AS createdAt,
  revisions.revision, revisions.state, revisions.spec_json AS specJson,
  revisions.content_digest AS contentDigest, revisions.updated_at AS updatedAt
  FROM agents JOIN agent_revisions AS revisions USING (agent_id)`;
const LATEST = `revisions.revision = (SELECT MAX(revision)
  FROM agent_revisions WHERE agent_id = agents.agent_id)`;

const statement = (database: DatabaseSync, sql: string): StatementSync => {
  const value = database.prepare(sql);
  value.setReadBigInts(true);
  return value;
};

/** Decodes one joined row; a malformed row fails closed. */
export const agentFromRow = (row: unknown): AgentRecord => {
  const { revision, sequence: _sequence, specJson, ...value } = decodeRow(row);
  return agentRecordSchema.parse({
    ...value,
    revision: revision.toString(),
    schemaVersion: AGENT_SCHEMA_VERSION,
    spec: decodeJsonObject(specJson),
  });
};

export const agentSequence = (row: unknown): bigint => decodeRow(row).sequence;

const notFound = () =>
  makeNodeRuntimeError("resource_not_found", "The Agent was not found.");

/** The latest revision of an Agent, or undefined when no Agent has the id. */
export const findAgent = (
  database: DatabaseSync,
  agentId: string,
): AgentRecord | undefined => {
  const row = statement(
    database,
    `${AGENT_SELECT} WHERE agents.agent_id = ? AND ${LATEST}`,
  ).get(agentId);
  return row === undefined ? undefined : agentFromRow(row);
};

/**
 * Why an Agent cannot start a Session of the Project, or undefined when it
 * can: the latest revision of an active Agent of that Project. A Session
 * start and a board assignee (BRD-1n) share this one rule.
 */
export const sessionAgentRefusal = (
  agent: AgentRecord,
  projectId: string,
): "another-project" | "disabled" | undefined => {
  if (agent.projectId !== projectId) return "another-project";
  return agent.state === "active" ? undefined : "disabled";
};

/** The latest revision of an Agent: what a Session, Routine or list reads. */
export const readAgent = (
  database: DatabaseSync,
  agentId: string,
): AgentRecord => {
  const agent = findAgent(database, agentId);
  if (agent === undefined) throw notFound();
  return agent;
};

export const readAgentRevision = (
  database: DatabaseSync,
  agentId: string,
  revision: string,
): AgentRecord => {
  const row = statement(
    database,
    `${AGENT_SELECT} WHERE agents.agent_id = ? AND revisions.revision = ?`,
  ).get(agentId, BigInt(revision));
  if (row === undefined) throw notFound();
  return agentFromRow(row);
};

/** The latest revision of each Agent of a Project, oldest Agent first. */
export const listAgentRows = (
  database: DatabaseSync,
  input: {
    readonly afterSequence: bigint;
    readonly limit: number;
    readonly projectId: string;
    readonly state?: string;
  },
): readonly unknown[] =>
  statement(
    database,
    `${AGENT_SELECT} WHERE agents.project_id = ? AND agents.sequence > ?
       AND (? = '' OR revisions.state = ?) AND ${LATEST}
     ORDER BY agents.sequence LIMIT ?`,
  ).all(
    input.projectId,
    input.afterSequence,
    input.state ?? "",
    input.state ?? "",
    input.limit + 1,
  );

export const insertAgent = (
  database: DatabaseSync,
  agent: AgentRecord,
): void => {
  database
    .prepare(
      "INSERT INTO agents(agent_id, project_id, created_at) VALUES (?, ?, ?)",
    )
    .run(agent.id, agent.projectId, agent.createdAt);
};

/** The trigger holds the line: a revision advances by one and a disabled Agent stays so. */
export const appendAgentRevision = (
  database: DatabaseSync,
  agent: AgentRecord,
): void => {
  database
    .prepare(
      `INSERT INTO agent_revisions(agent_id, revision, state, spec_json,
         content_digest, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      agent.id,
      BigInt(agent.revision),
      agent.state,
      canonicalJson(agent.spec),
      agent.contentDigest,
      agent.updatedAt,
    );
};
