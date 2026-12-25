import {
  type AgentRecord,
  type SessionCreateParameters,
  sessionCreateParametersSchema,
  type SessionCreateResult,
  sessionCreateResultSchema,
} from "@maiaos/protocol";

import { commandReceiptFromPersisted } from "../../../command-receipt/storage/index.js";
import { createGoalCommandId, setGoalInCreate } from "../../../goal/index.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../../storage/journal/index.js";
import { insertSessionAgent } from "../executor/index.js";
import {
  projectPersistedSession,
  projectStoredSession,
  type StoredSession,
} from "../projection/index.js";
import {
  SESSION_AGGREGATE_TYPE,
  sessionRuntimeProfile,
} from "../record/index.js";
import { persistToolSelection } from "../tool-selection/index.js";

import { withCreateDefaults } from "./admission.js";
import {
  persistSessionAndMailbox,
  persistSessionDefinition,
  requireDefinitionSnapshot,
} from "./persist.js";
import { prepareSession } from "./prepare.js";
import type {
  CreateDatabase,
  CreateSessionInput,
  Creation,
} from "./request.js";

/** What `session.created` records about the worktree Maia made. */
const createdWorktreePayload = (session: StoredSession) =>
  session.worktree === undefined
    ? {}
    : {
        worktree: {
          baseRef: session.worktree.baseRef,
          baseRevision: session.worktree.baseRevision,
          branch: session.worktree.branch,
        },
      };

/** The directory a host-authority Session launches in: the requested one, else the Workspace's primary checkout. */
const hostLaunchDirectory = (
  database: CreateDatabase,
  session: StoredSession,
  parameters: SessionCreateParameters,
): string | undefined => {
  if (session.containment === undefined) return undefined;
  if (parameters.cwd !== undefined) return parameters.cwd;
  const row = database
    .prepare(
      `SELECT path FROM workspace_checkouts
       WHERE workspace_id = ? AND role = 'primary' AND state = 'ready'`,
    )
    .get(session.workspaceId);
  return typeof row?.path === "string" ? row.path : undefined;
};

/** What `session.created` records for a host-authority Session: who authorized it, the mode, where it launches and its permission mode. */
const createdHostPayload = (
  session: StoredSession,
  parameters: Pick<SessionCreateParameters, "permission">,
  host: { readonly actorId: string; readonly cwd?: string },
) =>
  session.containment === undefined
    ? {}
    : {
        authorizedBy: host.actorId,
        containment: session.containment,
        ...(host.cwd === undefined ? {} : { cwd: host.cwd }),
        ...(parameters.permission === undefined
          ? {}
          : { permission: parameters.permission }),
      };

type CreatedSession = {
  readonly agent?: AgentRecord;
  readonly command: CreateSessionInput;
  readonly cwd?: string;
  readonly session: StoredSession;
};

/** What `session.created` records, including the Agent revision a Session started from. */
const createdEventPayload = ({
  agent,
  command,
  cwd,
  session,
}: CreatedSession) => ({
  ...(agent === undefined
    ? {}
    : { agentId: agent.id, agentRevision: agent.revision }),
  ...(session.agentDefinitionRef === undefined
    ? {}
    : { agentDefinitionRef: session.agentDefinitionRef }),
  ...(session.executor === undefined ? {} : { executor: session.executor }),
  ...createdHostPayload(session, command.parameters, {
    actorId: command.actorId,
    ...(cwd === undefined ? {} : { cwd }),
  }),
  projectId: session.projectId,
  ...sessionRuntimeProfile(session),
  workspaceId: session.workspaceId,
  workspaceRevision: session.workspaceRevision,
  ...createdWorktreePayload(session),
});

const makeSessionCreateCommand = (input: CreatedSession): PersistedCommand => ({
  actorId: input.command.actorId,
  aggregateId: input.session.id,
  aggregateType: SESSION_AGGREGATE_TYPE,
  commandId: input.command.parameters.commandId,
  eventPayloadJson: JSON.stringify(createdEventPayload(input)),
  eventType: "session.created",
  expectedRevision: 0n,
  method: "session.create",
  requestDigest: input.command.requestDigest,
  resultJson: JSON.stringify(projectStoredSession(input.session)),
  targetId: input.session.id,
  targetType: SESSION_AGGREGATE_TYPE,
});

const decodePersistedSessionCreate = (
  commandId: string,
  result: PersistedCommandResult,
): SessionCreateResult => {
  try {
    return sessionCreateResultSchema.parse({
      delivery: result.duplicate ? "duplicate" : "new",
      method: "session.create",
      receipt: commandReceiptFromPersisted(commandId, result),
      session: projectPersistedSession(JSON.parse(result.resultJson)),
    });
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted session creation result is invalid.",
    );
  }
};

/**
 * The goal a create names, set with the Session in its transaction by the
 * creator: a parent for its child, else the person. The goal keeps its own
 * receipt, so `goal.show` and `goal.update` treat it as any set.
 */
const setFirstGoal = (
  database: CreateDatabase,
  { input, parameters, recordedAt }: Creation,
  sessionId: string,
): void => {
  if (parameters.goal === undefined) return;
  setGoalInCreate(
    {
      ...(input.parentSessionId === undefined
        ? {}
        : { actingSessionId: input.parentSessionId }),
      actorId: input.actorId,
      database,
      now: recordedAt,
    },
    {
      commandId: createGoalCommandId(parameters.commandId),
      ...(parameters.goal.dod === undefined
        ? {}
        : { dod: parameters.goal.dod }),
      sessionId,
      text: parameters.goal.text,
    },
  );
};

const commitSessionCreation = (
  database: CreateDatabase,
  creation: Creation,
): PersistedCommandResult => {
  const { input, recordedAt } = creation;
  const snapshot = requireDefinitionSnapshot(input, creation.parameters);
  const creating = withCreateDefaults(database, creation);
  const { parameters } = creating;
  const prepared = prepareSession(database, creating);
  const { agent, session } = prepared;
  const cwd = hostLaunchDirectory(database, session, parameters);
  return commitCommandWithMutation({
    database,
    input: makeSessionCreateCommand({
      ...(agent === undefined ? {} : { agent }),
      command: input,
      ...(cwd === undefined ? {} : { cwd }),
      session,
    }),
    mutate: () => {
      persistSessionAndMailbox(database, { ...creating, session });
      persistSessionDefinition(database, session.id, snapshot);
      if (agent !== undefined) insertSessionAgent(database, session.id, agent);
      persistToolSelection(database, { ...creating, ...prepared });
      setFirstGoal(database, creation, session.id);
      input.alongside?.(session, recordedAt);
    },
    recordedAt,
  });
};

export const createSession = (
  database: CreateDatabase,
  input: CreateSessionInput,
  recordedAt: string,
): SessionCreateResult => {
  const parameters = sessionCreateParametersSchema.parse(input.parameters);
  const existing = findPersistedCommand(database, {
    actorId: input.actorId,
    commandId: parameters.commandId,
    method: "session.create",
    requestDigest: input.requestDigest,
  });
  if (existing !== undefined) {
    return decodePersistedSessionCreate(parameters.commandId, existing);
  }
  return decodePersistedSessionCreate(
    parameters.commandId,
    commitSessionCreation(database, { input, parameters, recordedAt }),
  );
};

export const sessionCreateResultFromCommand = (
  commandId: string,
  result: PersistedCommandResult,
): SessionCreateResult => decodePersistedSessionCreate(commandId, result);
