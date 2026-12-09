import {
  AGENT_AGGREGATE_TYPE,
  AGENT_SCHEMA_VERSION,
  type AgentChange,
  type AgentRecord,
  agentRecordSchema,
  type AgentsChangePreviewResult,
} from "@maiaos/protocol";

import { canonicalJson, hash } from "../canonical-json/index.js";
import { ensureAgentMemoryPage } from "../project-page/index.js";
import {
  advanceSignedSqliteInteger,
  commitCommandInCurrentTransaction,
  type PersistedCommandResult,
} from "../storage/journal/index.js";

import {
  agentsConflict,
  type AgentsStoreContext,
  type AgentsWriteContext,
  changeBinding,
  type ChangeConfirmRequest,
  consumePreview,
  digestOf,
  inWriteTransaction,
  readPreview,
} from "./preview.js";
import {
  agentContentDigest,
  appendAgentRevision,
  insertAgent,
  readAgent,
} from "./record/index.js";
import { requireAgentReferences, requireProject } from "./references.js";

/** Exact replay survives proof consumption and expiry, so it binds the request alone. */
export const confirmIdentity = (
  actorId: string,
  request: ChangeConfirmRequest,
) => ({
  actorId,
  commandId: request.parameters.commandId,
  method: request.method,
  requestDigest: hash(
    canonicalJson({
      actorId,
      change: request.parameters.change,
      commandId: request.parameters.commandId,
      inputDigest: request.parameters.inputDigest,
      proof: request.parameters.proof,
    }),
  ),
});

const staleProof = () =>
  agentsConflict("The Agent confirmation no longer matches its preview.");

const requireProof = (
  context: AgentsWriteContext,
  request: ChangeConfirmRequest,
): AgentsChangePreviewResult => {
  const { change, commandId, inputDigest, proof } = request.parameters;
  const preview = readPreview(context.database, proof);
  const binding = changeBinding(context.actorId, {
    agentId: preview.agentId,
    change,
    commandId,
  });
  if (
    preview.actorId !== context.actorId ||
    preview.commandId !== commandId ||
    preview.inputDigest !== inputDigest ||
    inputDigest !== digestOf(binding) ||
    context.now < preview.issuedAt ||
    context.now >= preview.expiresAt
  )
    throw staleProof();
  return preview;
};

const record = (
  context: AgentsWriteContext,
  input: Pick<AgentRecord, "id" | "projectId" | "spec" | "state"> & {
    readonly createdAt: string;
    readonly revision: bigint;
  },
): AgentRecord =>
  agentRecordSchema.parse({
    ...input,
    contentDigest: agentContentDigest(input.projectId, input.spec),
    revision: input.revision.toString(),
    schemaVersion: AGENT_SCHEMA_VERSION,
    updatedAt: context.now,
  });

type CreateChange = Extract<AgentChange, { kind: "create" }>;
type ReviseOrDisable = Exclude<AgentChange, CreateChange>;

/** The revision the preview named must still be the latest and active: the compare-and-set. */
const requireCurrent = (
  context: AgentsWriteContext,
  change: ReviseOrDisable,
): AgentRecord => {
  const current = readAgent(context.database, change.agentId);
  if (
    current.state !== "active" ||
    current.revision !== change.expectedRevision ||
    context.now < current.updatedAt
  )
    throw agentsConflict("The Agent changed before the change was persisted.");
  return current;
};

const createAgent = (
  context: AgentsWriteContext,
  input: { readonly agentId: string; readonly change: CreateChange },
): AgentRecord => {
  const { actorId, database, now } = context;
  const { agentId, change } = input;
  const { projectId, spec } = change;
  requireProject(database, projectId);
  requireAgentReferences(database, {
    actorId,
    agentId,
    projectId,
    spec,
  });
  const created = record(context, {
    createdAt: now,
    id: agentId,
    projectId,
    revision: 1n,
    spec,
    state: "active",
  });
  insertAgent(database, created);
  appendAgentRevision(database, created);
  return created;
};

/** A revise keeps the Agent active under a new spec; a disable keeps the spec and ends it. */
const changeAgent = (
  context: AgentsWriteContext,
  change: ReviseOrDisable,
): AgentRecord => {
  const { actorId, database } = context;
  const current = requireCurrent(context, change);
  if (change.kind === "revise")
    requireAgentReferences(database, {
      actorId,
      agentId: current.id,
      projectId: current.projectId,
      spec: change.spec,
    });
  const changed = record(context, {
    createdAt: current.createdAt,
    id: current.id,
    projectId: current.projectId,
    revision: advanceSignedSqliteInteger(BigInt(current.revision)),
    spec: change.kind === "revise" ? change.spec : current.spec,
    state: change.kind === "revise" ? "active" : "disabled",
  });
  appendAgentRevision(database, changed);
  return changed;
};

const persistChange = (
  context: AgentsWriteContext,
  preview: AgentsChangePreviewResult,
): AgentRecord => {
  const { agentId, change } = preview;
  if (change.kind !== "create") return changeAgent(context, change);
  const created = createAgent(context, { agentId, change });
  ensureAgentMemoryPage(context.database, {
    agentId,
    agentName: change.spec.name,
    at: context.now,
    projectId: change.projectId,
  });
  return created;
};

const EVENT_TYPE = {
  create: "agent.created",
  disable: "agent.disabled",
  revise: "agent.revised",
} as const;

const changeCommand = (
  context: AgentsWriteContext,
  request: ChangeConfirmRequest,
  agent: AgentRecord,
) => ({
  ...confirmIdentity(context.actorId, request),
  aggregateId: agent.id,
  aggregateType: AGENT_AGGREGATE_TYPE,
  eventPayloadJson: JSON.stringify({
    agentId: agent.id,
    contentDigest: agent.contentDigest,
    projectId: agent.projectId,
    revision: agent.revision,
    state: agent.state,
  }),
  eventType: EVENT_TYPE[request.parameters.change.kind],
  resultJson: JSON.stringify({
    actorId: context.actorId,
    agent,
    commandId: request.parameters.commandId,
    inputDigest: request.parameters.inputDigest,
    kind: request.parameters.change.kind,
    method: request.method,
  }),
  targetId: agent.id,
  targetType: AGENT_AGGREGATE_TYPE,
});

/** One transaction checks the proof, appends the revision and records the receipt and event. */
export const commitChange = (
  context: AgentsStoreContext,
  request: ChangeConfirmRequest,
): PersistedCommandResult =>
  inWriteTransaction(context, (write) => {
    const preview = requireProof(write, request);
    const agent = persistChange(write, preview);
    consumePreview(write.database, request.parameters.proof);
    return commitCommandInCurrentTransaction(
      write.database,
      changeCommand(write, request, agent),
      write.now,
    );
  });
