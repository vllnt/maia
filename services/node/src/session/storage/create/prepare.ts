import { randomUUID } from "node:crypto";

import {
  type AgentRecord,
  EXECUTOR_IDS,
  SESSION_SCHEMA_VERSION,
  type SessionCreateParameters,
  sessionSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { MANAGER_OWNER_LABEL } from "../../../session-guard/index.js";
import {
  agentExecutor,
  requireBindableConnection,
  requireHostAccount,
  requireSessionAgent,
  selectExecutorConnection,
  type SessionExecutor,
  withEffort,
} from "../executor/index.js";
import type { StoredSession } from "../projection/index.js";
import { forkSessionTitle, managerSessionTitle } from "../record/index.js";

import {
  type CreateDatabase,
  type CreateSessionInput,
  type CreateSessionWorktree,
  type readWorkspaceSnapshot,
  workspaceFor,
} from "./request.js";

const newSessionId = (): string =>
  `session_${randomUUID().replaceAll("-", "")}`;

/** A new coding Session's worktree: active, its setup not yet run. */
const newWorktreeProjection = (
  worktree: CreateSessionWorktree | undefined,
): Pick<StoredSession, "worktree"> =>
  worktree === undefined
    ? {}
    : {
        worktree: {
          baseRef: worktree.baseRef,
          baseRevision: worktree.baseRevision,
          branch: worktree.branch,
          setup: worktree.setupCommand === undefined ? "none" : "pending",
          ...(worktree.workerSkills ? { skills: [] } : {}),
          state: "active",
        },
      };

/** The account or Agent definition a new Session binds to, its title and labels. */
const sessionSelection = (
  parameters: SessionCreateParameters,
  executor: SessionExecutor | undefined,
): Pick<
  StoredSession,
  | "agentDefinitionRef"
  | "containment"
  | "executor"
  | "labels"
  | "permission"
  | "title"
  | "wakeOnChildSettle"
> => ({
  ...(parameters.definitionRef === undefined
    ? {}
    : { agentDefinitionRef: parameters.definitionRef }),
  ...(parameters.wakeOnChildSettle === true
    ? { wakeOnChildSettle: true as const }
    : {}),
  ...(executor === undefined ? {} : { executor }),
  ...(parameters.title === undefined ? {} : { title: parameters.title }),
  ...(parameters.labels === undefined ? {} : { labels: parameters.labels }),
  ...(parameters.hostAuthority === true
    ? { containment: "none" as const }
    : {}),
  ...(parameters.hostAuthority === true && parameters.permission !== undefined
    ? { permission: parameters.permission }
    : {}),
});

export const makeSession = ({
  executor,
  parameters,
  recordedAt,
  workspace,
  worktree,
}: {
  readonly executor?: SessionExecutor;
  readonly parameters: SessionCreateParameters;
  readonly recordedAt: string;
  readonly workspace: ReturnType<typeof readWorkspaceSnapshot>;
  readonly worktree?: CreateSessionWorktree;
}): StoredSession => ({
  ...sessionSchema.parse({
    createdAt: recordedAt,
    ...sessionSelection(parameters, executor),
    id: newSessionId(),
    projectId: workspace.projectId,
    revision: "1",
    schemaVersion: SESSION_SCHEMA_VERSION,
    state: "idle",
    updatedAt: recordedAt,
    workspaceId: worktree?.workspaceId ?? parameters.workspaceId,
    workspaceRevision: workspace.revision.toString(),
    ...newWorktreeProjection(worktree),
  }),
  ...(executor === undefined
    ? { profile: "pi-rpc", runtime: EXECUTOR_IDS.pi }
    : { profile: "codex", runtime: "codex" }),
});

/** The named account, bound with the executor, model and effort the request gives. */
const namedExecutor = (
  database: CreateDatabase,
  parameters: SessionCreateParameters,
  connectionId: string,
): SessionExecutor =>
  requireBindableConnection(database, {
    connectionId,
    ...(parameters.effort === undefined ? {} : { effort: parameters.effort }),
    ...(parameters.executor === undefined
      ? {}
      : { executor: parameters.executor }),
    ...(parameters.model === undefined ? {} : { model: parameters.model }),
  });

/** A named account (a gateway with its executor), or the account the Node picks for an executor kind; either with the model the request names. */
const executorFor = (
  database: CreateDatabase,
  parameters: SessionCreateParameters,
  selection: {
    readonly projectId: string;
    readonly recordedAt: string;
    readonly systemDefault?: boolean;
  },
): { readonly executor?: SessionExecutor } => {
  if (parameters.connectionId !== undefined)
    return {
      executor: namedExecutor(database, parameters, parameters.connectionId),
    };
  return parameters.executor === undefined
    ? {}
    : {
        executor: withEffort(
          {
            ...selectExecutorConnection(database, {
              kind: parameters.executor,
              ...selection,
            }),
            ...(parameters.model === undefined
              ? {}
              : { model: parameters.model }),
          },
          parameters.effort,
        ),
      };
};

/** The Agent a request names, when its Project is the Workspace's. */
const agentFor = (
  database: CreateDatabase,
  input: {
    readonly checkedAgentRevision?: string;
    readonly parameters: SessionCreateParameters;
    readonly projectId: string;
  },
): { readonly agent?: AgentRecord } => {
  const { checkedAgentRevision, parameters, projectId } = input;
  return parameters.agentId === undefined
    ? {}
    : {
        agent: requireSessionAgent(database, {
          agentId: parameters.agentId,
          projectId,
          ...(checkedAgentRevision === undefined
            ? {}
            : { checkedRevision: checkedAgentRevision }),
        }),
      };
};

/** The executor a new Session binds to; a host-authority one needs a system-default account. */
const chosenExecutor = (
  database: CreateDatabase,
  input: {
    readonly agent?: AgentRecord;
    readonly parameters: SessionCreateParameters;
    readonly projectId: string;
    readonly recordedAt: string;
  },
): { readonly executor?: SessionExecutor } => {
  const { agent, parameters, projectId, recordedAt } = input;
  const chosen =
    agent === undefined
      ? executorFor(database, parameters, {
          projectId,
          recordedAt,
          ...(parameters.hostAuthority === true ? { systemDefault: true } : {}),
        })
      : { executor: agentExecutor(database, agent, recordedAt) };
  if (parameters.hostAuthority === true)
    requireHostAccount(database, chosen.executor);
  return chosen;
};

/**
 * A top-level orchestrator without a name takes `<project> · <owner>`
 * ([D-201](https://maia-os.vllnt.com/en/docs/decisions#d-201)); a caller's title wins.
 */
const projectNameOf = (
  database: CreateDatabase,
  projectId: string,
): string | undefined => {
  const row = database
    .prepare("SELECT name FROM projects WHERE project_id = ?")
    .get(projectId);
  return typeof row?.name === "string" ? row.name : undefined;
};

export const withManagerTitle = (
  database: CreateDatabase,
  input: Pick<CreateSessionInput, "parameters" | "parentSessionId">,
  projectId: string,
): SessionCreateParameters => {
  const { parameters, parentSessionId } = input;
  const owner = parameters.labels?.[MANAGER_OWNER_LABEL];
  if (
    parameters.title !== undefined ||
    parameters.role !== "orchestrator" ||
    parentSessionId !== undefined ||
    owner === undefined
  )
    return parameters;
  const name = projectNameOf(database, projectId);
  return name === undefined
    ? parameters
    : { ...parameters, title: managerSessionTitle(name, owner) };
};

const decodeSourceTitle = Schema.decodeUnknownSync(
  Schema.UndefinedOr(Schema.Struct({ title: Schema.NullOr(Schema.String) })),
);

/**
 * A fork or switch successor without a title takes its source's at its
 * creation: a switch keeps it, a fork marks it "(fork)". The create digest
 * leaves the title out, so a rename of the source before a retry changes no
 * create.
 */
const withSuccessorTitle = (
  database: CreateDatabase,
  parameters: SessionCreateParameters,
): SessionCreateParameters => {
  const source = parameters.labels?.["fork-of"];
  if (parameters.title !== undefined || source === undefined) return parameters;
  const title = decodeSourceTitle(
    database
      .prepare("SELECT title FROM sessions WHERE session_id = ?")
      .get(source),
  )?.title;
  if (title === undefined || title === null) return parameters;
  return {
    ...parameters,
    title:
      parameters.labels?.["fork-turn"] === undefined
        ? title
        : forkSessionTitle(title),
  };
};

/** The title rules a create applies: a manager's, then a successor's. */
const titled = (
  database: CreateDatabase,
  input: Pick<CreateSessionInput, "parameters" | "parentSessionId">,
  projectId: string,
): SessionCreateParameters =>
  withSuccessorTitle(database, withManagerTitle(database, input, projectId));

type PrepareInput = Pick<
  CreateSessionInput,
  "delegation" | "parameters" | "parentSessionId"
> & {
  readonly checkedAgentRevision?: string;
  readonly recordedAt: string;
  readonly worktree?: CreateSessionWorktree;
};

export const prepareSession = (
  database: CreateDatabase,
  input: PrepareInput,
): { readonly agent?: AgentRecord; readonly session: StoredSession } => {
  const { delegation, recordedAt, worktree } = input;
  const parentSessionId = input.parentSessionId ?? delegation?.parentSessionId;
  const workspace = workspaceFor(database, input);
  const { projectId } = workspace;
  const parameters = titled(database, input, projectId);
  const { agent } = agentFor(database, { ...input, projectId });
  const chosen = chosenExecutor(database, {
    ...(agent === undefined ? {} : { agent }),
    parameters,
    projectId,
    recordedAt,
  });
  return {
    ...(agent === undefined ? {} : { agent }),
    session: {
      ...makeSession({
        ...chosen,
        parameters,
        recordedAt,
        workspace,
        ...(worktree === undefined ? {} : { worktree }),
      }),
      ...(parentSessionId === undefined ? {} : { parentSessionId }),
    },
  };
};
