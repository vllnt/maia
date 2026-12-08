import * as Schema from "effect/Schema";

import {
  agentDefinitionReferenceEffectSchema,
  agentIdentifierEffectSchema,
} from "../agent/effect-schema.js";
import { approvalPromptEffectSchema } from "../approval/effect-schema.js";
import {
  boardHeldTaskEffectSchema,
  MAX_BOARD_HELD_TASKS,
} from "../board/effect-schema.js";
import { commandReceiptEffectSchema } from "../command-receipt/effect-schema.js";
import { connectionModelIdEffectSchema } from "../connection/effect-schema.js";
import {
  aggregateRevisionEffectSchema,
  failureDetailEffectSchema,
  protocolIdentifierEffectSchema,
  recordedAtEffectSchema,
} from "../envelope/effect-schema.js";
import {
  sessionActivityEffectSchema,
  sessionStatusEffectSchema,
} from "../event/effect-schema.js";
import { EXECUTOR_IDS } from "../executor/index.js";
import {
  goalSpecEffectSchema,
  OPEN_GOAL_STATES,
  SESSION_LIST_GOAL_PREVIEW_LENGTH,
} from "../goal/effect-schema.js";
import { holdIdentifierEffectSchema } from "../hold/effect-schema.js";
import { mcpServerNamesEffectSchema } from "../mcp-servers/effect-schema.js";
import { remoteNodeNameEffectSchema } from "../remote-node/effect-schema.js";
import { sessionRoleEffectSchema } from "../session-guard/effect-schema.js";
import { sessionToolSelectionEffectSchema } from "../session-tool/effect-schema.js";
import { sessionSyncedSkillsEffectSchema } from "../skills-sync/effect-schema.js";
import {
  turnInputTextEffectSchema,
  turnStateEffectSchema,
} from "../turn/effect-schema.js";

import {
  sessionLabelsEffectSchema,
  sessionPreviewProof,
  sessionTitleEffectSchema,
  sessionToolSetChange,
  sessionToolsSetConfirmParametersEffectSchema,
  sessionToolsSetPreviewParametersEffectSchema,
  sessionToolsSetPreviewResultEffectSchema,
} from "./fields/effect-schema.js";
import {
  sessionInboxAckParametersEffectSchema,
  sessionInboxAckResultEffectSchema,
  sessionInboxCheckParametersEffectSchema,
  sessionInboxCheckResultEffectSchema,
  sessionMessageSendParametersEffectSchema,
  sessionMessageSendResultEffectSchema,
} from "./mailbox/effect-schema.js";
import {
  sessionExecutorKindEffectSchema,
  sessionObserveParametersEffectSchema,
  sessionObserveResultEffectSchema,
} from "./observation-effect-schema.js";
import {
  DEFAULT_SESSION_SPAWN_CAPS,
  MAX_SESSION_SETTLED_IDLE_SECONDS,
  MAX_SESSION_SPAWN_CHILD_COUNT,
  MAX_SESSION_SPAWN_DEPTH,
  MAX_SESSION_WAIT_MILLISECONDS,
  MAX_SESSION_WAIT_STATES,
  SESSION_ATTENTION_VALUES,
  SESSION_CHILD_TARGET_TYPE,
  SESSION_EFFORT_LEVELS,
  SESSION_PERMISSION_MODES,
  SESSION_SPAWN_CAP_BOUNDS,
  SESSION_SPAWN_CAPS_TARGET,
  sessionAcceptsModel,
  sessionEffortLevels,
  sessionPermissionModes,
} from "./policy.js";
import {
  sessionEventWithPayloadEffectSchema,
  sessionTurnEventEffectSchema,
  sessionUsageLimitEffectSchema,
  sessionUsageLimitSetParametersEffectSchema,
  sessionUsageLimitSetResultEffectSchema,
} from "./turn-event-effect-schema.js";
import { SESSION_SCHEMA_VERSION } from "./version.js";
import {
  gitRevisionEffectSchema,
  sessionArchiveEffectSchema,
  sessionArchiveParametersEffectSchema,
  sessionArchiveSummaryEffectSchema,
  sessionDiffParametersEffectSchema,
  sessionDiffResultEffectSchema,
  sessionGitStatusParametersEffectSchema,
  sessionGitStatusResultEffectSchema,
  sessionShowParametersEffectSchema,
  sessionStartDirectoryEffectSchema,
  sessionTranscriptPathEffectSchema,
  sessionWorktreeCreatedEffectSchema,
  sessionWorktreeEffectSchema,
  sessionWorktreeRemovedEffectSchema,
  sessionWorktreeRequestEffectSchema,
  shownWorktreeEffectSchema,
} from "./worktree-effect-schema.js";

const MAX_PAGE_SIZE = 100;
const MAX_EVENT_PAGE_SIZE = 32;
const revisionEffectSchema = aggregateRevisionEffectSchema;

/** 1 to 100 items. */
export const pageSizeEffectSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(MAX_PAGE_SIZE),
);

export const sessionStateEffectSchema = Schema.Literals([
  "idle",
  "starting",
  "running",
  "waiting-approval",
  "interrupted",
  "recovering",
  "stopping",
  "stopped",
  "failed",
]);

const sessionBaseFields = {
  createdAt: recordedAtEffectSchema,
  id: protocolIdentifierEffectSchema,
  projectId: protocolIdentifierEffectSchema,
  revision: revisionEffectSchema,
  state: sessionStateEffectSchema,
  updatedAt: recordedAtEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
  workspaceRevision: revisionEffectSchema,
} as const;

export const sessionEffortEffectSchema = Schema.Literals(
  SESSION_EFFORT_LEVELS[EXECUTOR_IDS.codex],
);
export const supportsEffort = (kind: string, effort: string): boolean =>
  sessionEffortLevels(kind).includes(effort);

/** A permission mode either vendor CLI documents; the Node checks it against the Session's executor kind. */
export const sessionPermissionEffectSchema = Schema.Literals([
  ...SESSION_PERMISSION_MODES[EXECUTOR_IDS.claudeCode],
  ...SESSION_PERMISSION_MODES[EXECUTOR_IDS.codex],
]);
export const supportsPermission = (kind: string, permission: string): boolean =>
  sessionPermissionModes(kind).includes(permission);

/** A prompt, when a reader may see it, goes with a status that says the Session waits on one, and its kind matches; options belong to a question. */
const promptMatchesStatus = (value: {
  readonly prompt?: { readonly kind: string; readonly options?: unknown };
  readonly status?: string;
}): boolean => {
  if (value.prompt === undefined) return true;
  return value.status === "question"
    ? value.prompt.kind === "question"
    : value.status === "approval" &&
        value.prompt.kind !== "question" &&
        value.prompt.options === undefined;
};

/** Held tasks come with their count: every one up to the bound, the bound's worth past it. */
const heldTasksMatchCount = (value: {
  readonly heldTaskCount?: number;
  readonly heldTasks?: readonly unknown[];
}): boolean =>
  value.heldTasks === undefined || value.heldTaskCount === undefined
    ? value.heldTasks === value.heldTaskCount
    : value.heldTasks.length ===
      Math.min(value.heldTaskCount, MAX_BOARD_HELD_TASKS);

/**
 * Creation binds a vendor executor Session to one named account, once. A
 * Session may also fix its model, on a gateway Connection or an executor kind
 * that takes one, and the effort its vendor CLI documents.
 */
export const sessionExecutorEffectSchema = Schema.Struct({
  connectionId: protocolIdentifierEffectSchema,
  effort: Schema.optional(sessionEffortEffectSchema),
  kind: sessionExecutorKindEffectSchema,
  model: Schema.optional(connectionModelIdEffectSchema),
}).check(
  Schema.makeFilter(
    (value) =>
      value.effort === undefined || supportsEffort(value.kind, value.effort),
    { expected: "an effort level the executor kind supports" },
  ),
);

export const sessionEffectSchema = Schema.Struct({
  ...sessionBaseFields,
  /** What the Session is doing; present on `session.list` and `session.show`. */
  activity: Schema.optional(sessionActivityEffectSchema),
  agentDefinitionRef: Schema.optional(agentDefinitionReferenceEffectSchema),
  /** When `session.archive` finished; absent while the Session is not archived. */
  archivedAt: Schema.optional(recordedAtEffectSchema),
  /**
   * `none` for a host-authority Session: the vendor harness runs as the
   * Node's user with no Maia sandbox ([D-198](https://maia-os.vllnt.com/en/docs/decisions#d-198)).
   * A sandboxed Session carries none.
   */
  containment: Schema.optional(Schema.Literal("none")),
  executor: Schema.optional(sessionExecutorEffectSchema),
  /** Why the runtime of a failed Session failed, when Maia knows. */
  failure: Schema.optional(failureDetailEffectSchema),
  /** The count of board tasks the Session holds now; present on `session.list`, `session.show` and `session.wait`, with `heldTasks`. */
  heldTaskCount: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  ),
  /**
   * The board tasks the Session holds now, newest claim first, at most
   * `MAX_BOARD_HELD_TASKS`; `heldTaskCount` counts every one.
   */
  heldTasks: Schema.optional(
    Schema.Array(boardHeldTaskEffectSchema).check(
      Schema.isMaxLength(MAX_BOARD_HELD_TASKS),
    ),
  ),
  /** Set at creation; absent when the Session has no labels. */
  labels: Schema.optional(sessionLabelsEffectSchema),
  /** The Session's newest turn that ran (running or settled); a turn that never ran (queued, withdrawn or rejected) never counts; absent until one runs. */
  latestTurnId: Schema.optional(protocolIdentifierEffectSchema),
  /** How `latestTurnId` ended or is going; present on `session.list` and `session.show`. */
  latestTurnState: Schema.optional(turnStateEffectSchema),
  /** The MCP servers the Session started with, fixed at creation; absent when it chose none. */
  mcpServers: Schema.optional(mcpServerNamesEffectSchema),
  /** The Session that spawned or created this one, fixed at creation; absent for a top-level Session. */
  parentSessionId: Schema.optional(protocolIdentifierEffectSchema),
  /** The permission mode a host-authority Session passes to its vendor CLI, fixed at creation; none is the vendor default. */
  permission: Schema.optional(sessionPermissionEffectSchema),
  /** When `session.pin` pinned the Session; absent for an unpinned one. Every reader of the Session sees the same pin. */
  pinnedAt: Schema.optional(recordedAtEffectSchema),
  /**
   * The prompt a `question` or `approval` Session waits on, with its text and
   * options. `session.list` and `session.show` return it while `status` is
   * one of the two and never otherwise: a `question` names a question
   * prompt, an `approval` any other kind. A reader who may not read the
   * approval (a Session principal listing its Project) gets the status without
   * it.
   */
  prompt: Schema.optional(approvalPromptEffectSchema),
  /**
   * Why a recovering Session stopped retrying: its retries ran out and it waits
   * for `session.resume` or a Node start. Absent while it still retries and in
   * every other state.
   */
  recovery: Schema.optional(failureDetailEffectSchema),
  schemaVersion: Schema.Literal(SESSION_SCHEMA_VERSION),
  /** Why `session.list` with `settled` returned this Session: `stopped` or `failed` by state, `idle` after its idle time. */
  settledReason: Schema.optional(
    Schema.Literals(["failed", "idle", "stopped"]),
  ),
  /** Until when the reader snoozed it; set on a person's list and show. */
  snoozedUntil: Schema.optional(recordedAtEffectSchema),
  /** What the Session is doing; present on `session.list` and `session.show`. */
  status: Schema.optional(sessionStatusEffectSchema),
  /**
   * The synced Skills its latest launch got and skipped (D-234); absent
   * before a launch and while the Node holds no synced set.
   */
  syncedSkills: Schema.optional(sessionSyncedSkillsEffectSchema),
  /** Set at creation or by a rename; otherwise the first line of the first turn. */
  title: Schema.optional(sessionTitleEffectSchema),
  /** The tool groups the Session started with, fixed at creation; absent when it took the Node's own. */
  tools: Schema.optional(sessionToolSelectionEffectSchema),
  /** Something arrived after the reader's read mark; set on a person's list and show. */
  unread: Schema.optional(Schema.Boolean),
  /** The provider refused a turn after reaching its usage limit. */
  usageLimit: Schema.optional(sessionUsageLimitEffectSchema),
  /**
   * Set at creation: when a child's turn ends, the Node queues one turn on
   * this Session naming the child, the turn and how it ended (SELF-3).
   * Absent when off.
   */
  wakeOnChildSettle: Schema.optional(Schema.Literal(true)),
  /** A coding Session's own worktree; a reading Session has none. */
  worktree: Schema.optional(sessionWorktreeEffectSchema),
}).check(
  Schema.makeFilter(
    (value) =>
      (value.executor === undefined ||
        value.agentDefinitionRef === undefined) &&
      (value.worktree === undefined || value.executor !== undefined) &&
      (value.failure === undefined || value.state === "failed") &&
      (value.recovery === undefined || value.state === "recovering") &&
      promptMatchesStatus(value) &&
      heldTasksMatchCount(value),
    {
      expected:
        "an executor Session without an Agent definition, a worktree only for an executor Session, a recovery reason only while recovering, a prompt only with its status, and held tasks with their count",
    },
  ),
);

const emptyPayloadEffectSchema = Schema.Record(Schema.String, Schema.Never);

const createdPayloadEffectSchema = Schema.Struct({
  /** An adopted Session resumes this native Claude Code or Codex session. */
  adoptedFrom: Schema.optional(
    Schema.Struct({
      nativeId: protocolIdentifierEffectSchema,
      workingDirectory: Schema.Literals(["original", "relocated"]),
    }),
  ),
  agentDefinitionRef: Schema.optional(agentDefinitionReferenceEffectSchema),
  /** The actor that opted a host-authority Session out of the sandbox. */
  authorizedBy: Schema.optional(protocolIdentifierEffectSchema),
  /** `none` when the Session runs with host authority. */
  containment: Schema.optional(Schema.Literal("none")),
  /** Where a host-authority Session starts, as the caller asked. */
  cwd: Schema.optional(sessionStartDirectoryEffectSchema),
  /** The account the Session binds to, named or picked by the Node. */
  executor: Schema.optional(sessionExecutorEffectSchema),
  /** The permission mode a host-authority Session passes to its vendor CLI. */
  permission: Schema.optional(sessionPermissionEffectSchema),
  projectId: protocolIdentifierEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
  workspaceRevision: revisionEffectSchema,
  /** The worktree Maia created for a coding Session. */
  worktree: Schema.optional(sessionWorktreeCreatedEffectSchema),
});

const runtimeReadyPayloadEffectSchema = Schema.Struct({
  executableVersion: Schema.String.check(Schema.isBetweenLength(1, 64)),
});

const sessionCreatedEventEffectSchema = sessionEventWithPayloadEffectSchema(
  "session.created",
  createdPayloadEffectSchema,
);

const sessionStartRequestedEventEffectSchema =
  sessionEventWithPayloadEffectSchema(
    "session.start.requested",
    emptyPayloadEffectSchema,
  );

const sessionRuntimeStartedEventEffectSchema =
  sessionEventWithPayloadEffectSchema(
    "session.runtime.started",
    runtimeReadyPayloadEffectSchema,
  );

const sessionRuntimeRecoveryRequestedEventEffectSchema =
  sessionEventWithPayloadEffectSchema(
    "session.runtime.recovery.requested",
    emptyPayloadEffectSchema,
  );

/**
 * Why a recovering Session stopped retrying changed: `recovery` holds the new
 * reason, and its absence means a try started and cleared it.
 */
const sessionRuntimeRecoveryUpdatedEventEffectSchema =
  sessionEventWithPayloadEffectSchema(
    "session.runtime.recovery.updated",
    Schema.Struct({ recovery: Schema.optional(failureDetailEffectSchema) }),
  );

const sessionRuntimeResumedEventEffectSchema =
  sessionEventWithPayloadEffectSchema(
    "session.runtime.resumed",
    runtimeReadyPayloadEffectSchema,
  );

/**
 * A person stopped the Session, directly or through the emergency hold that
 * `holdId` names; its runtime ended and pending turns settled.
 */
const sessionStoppedEventEffectSchema = sessionEventWithPayloadEffectSchema(
  "session.stopped",
  Schema.Struct({ holdId: Schema.optional(holdIdentifierEffectSchema) }),
);

/** A person resumed a stopped or failed Session on its recorded thread. */
const sessionResumeRequestedEventEffectSchema =
  sessionEventWithPayloadEffectSchema(
    "session.resume.requested",
    emptyPayloadEffectSchema,
  );

const sessionRuntimeFailedEventEffectSchema =
  sessionEventWithPayloadEffectSchema(
    "session.runtime.failed",
    Schema.Struct({
      failure: Schema.optional(failureDetailEffectSchema),
      reason: Schema.Literals([
        "activation_failed",
        "activation_outcome_unknown",
        "runtime_exited",
      ]),
    }),
  );

/** A person or coordinator archived a coding Session; its work stays on the branch. */
const sessionArchivedEventEffectSchema = sessionEventWithPayloadEffectSchema(
  "session.archived",
  sessionArchiveEffectSchema,
);

const sessionToolsChangedEventEffectSchema =
  sessionEventWithPayloadEffectSchema(
    "session.tools.changed",
    sessionToolSetChange,
  );

/** A person or coordinator renamed the Session. */
const sessionRenamedEventEffectSchema = sessionEventWithPayloadEffectSchema(
  "session.renamed",
  Schema.Struct({ title: sessionTitleEffectSchema }),
);

/**
 * A person or coordinator changed the model or effort the Session's next turn
 * runs with; a field left out keeps its value.
 */
const sessionSettingsChangedEventEffectSchema =
  sessionEventWithPayloadEffectSchema(
    "session.settings.changed",
    Schema.Struct({
      effort: Schema.optional(Schema.NullOr(sessionEffortEffectSchema)),
      model: Schema.optional(connectionModelIdEffectSchema),
    }),
  );

/** A person pinned or unpinned the Session. */
const sessionPinnedEventEffectSchema = sessionEventWithPayloadEffectSchema(
  "session.pinned",
  Schema.Struct({ pinned: Schema.Boolean }),
);

const sessionUsageLimitChangedEventEffectSchema =
  sessionEventWithPayloadEffectSchema(
    "session.usage-limit.changed",
    Schema.Struct({
      usageLimit: Schema.optional(sessionUsageLimitEffectSchema),
    }),
  );

/**
 * A person restored an archived Session; `worktree` says its coding worktree
 * became active again.
 */
const sessionUnarchivedEventEffectSchema = sessionEventWithPayloadEffectSchema(
  "session.unarchived",
  Schema.Struct({ worktree: Schema.optional(Schema.Literal("active")) }),
);

/** The Node pruned an archived coding Session's worktree with a cleanup proof. */
const sessionWorktreeRemovedEventEffectSchema =
  sessionEventWithPayloadEffectSchema(
    "session.worktree.removed",
    sessionWorktreeRemovedEffectSchema,
  );

export const sessionEventEffectSchema = Schema.Union([
  sessionCreatedEventEffectSchema,
  sessionStartRequestedEventEffectSchema,
  sessionRuntimeStartedEventEffectSchema,
  sessionRuntimeRecoveryRequestedEventEffectSchema,
  sessionRuntimeRecoveryUpdatedEventEffectSchema,
  sessionRuntimeResumedEventEffectSchema,
  sessionRuntimeFailedEventEffectSchema,
  sessionStoppedEventEffectSchema,
  sessionResumeRequestedEventEffectSchema,
  sessionArchivedEventEffectSchema,
  sessionRenamedEventEffectSchema,
  sessionSettingsChangedEventEffectSchema,
  sessionToolsChangedEventEffectSchema,
  sessionPinnedEventEffectSchema,
  sessionUsageLimitChangedEventEffectSchema,
  sessionUnarchivedEventEffectSchema,
  sessionWorktreeRemovedEventEffectSchema,
  sessionTurnEventEffectSchema,
]);

const sessionCreateBaseFields = {
  commandId: protocolIdentifierEffectSchema,
  expectedRevision: Schema.Literal("0"),
  workspaceId: protocolIdentifierEffectSchema,
} as const;

type HostAuthorityFields = {
  readonly agentId?: string;
  readonly connectionId?: string;
  readonly definitionRef?: unknown;
  readonly executor?: string;
  readonly hostAuthority?: true;
  readonly labels?: Readonly<Record<string, string>>;
  readonly permission?: string;
  readonly role?: string;
  readonly worktree?: unknown;
};

/**
 * A permission mode needs host authority. Host authority needs an executor or
 * an account, and takes no Agent, definition or worktree: those are the
 * sandboxed worker's options. It runs as a `worker`, the role the Node gives
 * it when the request names none (D-480), or as an `orchestrator` with an
 * `owner` label, which records the manager slot
 * ([D-201](https://maia-os.vllnt.com/en/docs/decisions#d-201)). A mode must be one the
 * executor kind defines.
 */
const hostAuthorityAllowed = (value: HostAuthorityFields): boolean =>
  value.hostAuthority === undefined
    ? value.permission === undefined
    : (value.connectionId !== undefined || value.executor !== undefined) &&
      value.agentId === undefined &&
      value.definitionRef === undefined &&
      value.worktree === undefined &&
      (value.role === undefined ||
        value.role === "worker" ||
        (value.role === "orchestrator" && value.labels?.owner !== undefined)) &&
      (value.permission === undefined ||
        value.executor === undefined ||
        supportsPermission(value.executor, value.permission));

/**
 * A Session runs on a named account (`connectionId`), on the account the Node
 * picks for an executor kind (`executor`), or as a Maia agent, optionally from
 * an Agent definition. A gateway Connection serves any executor, so it takes
 * both `connectionId` and `executor`, and optionally the `model`. An Agent
 * (`agentId`) supplies the harness, Connection, model and effort itself, so it
 * excludes every one of them. `role` bounds what the Session's own
 * credential reaches. Without one, the Node picks it (D-480): a top-level
 * sandboxed Session a person creates is an `orchestrator`; a child a Session creates
 * takes its parent's role while it may still create children under the depth
 * limits, else `worker`; a spawned child, and a Session a routine, the
 * coordinator or a bot creates, is a `worker`. `hostAuthority` opts one executor Session
 * out of the Maia sandbox ([D-198](https://maia-os.vllnt.com/en/docs/decisions#d-198)): it
 * runs in an existing `cwd` as the Node's user, takes no worktree, Agent or
 * role, and passes `permission` to its vendor CLI unchanged. A vendor
 * executor Session with `worktree` is a coding Session: it gets its own
 * worktree from the base ref of the Workspace's repository and may write
 * inside it.
 */
export const sessionCreateParametersEffectSchema = Schema.Struct({
  ...sessionCreateBaseFields,
  agentId: Schema.optional(agentIdentifierEffectSchema),
  connectionId: Schema.optional(protocolIdentifierEffectSchema),
  /** Where the Session starts; the Node checks it against the Workspace root. */
  cwd: Schema.optional(sessionStartDirectoryEffectSchema),
  definitionRef: Schema.optional(agentDefinitionReferenceEffectSchema),
  effort: Schema.optional(sessionEffortEffectSchema),
  executor: Schema.optional(sessionExecutorKindEffectSchema),
  /**
   * The Session's first goal, set with the Session in one step, as `goal.set`
   * would by its creator: a parent for its child, else the person. The Node
   * refuses it for a runtime that takes no goal.
   */
  goal: Schema.optional(goalSpecEffectSchema),
  hostAuthority: Schema.optional(Schema.Literal(true)),
  labels: Schema.optional(sessionLabelsEffectSchema),
  /**
   * The registered MCP servers the Session starts with, by name, in place
   * of its Agent's; for a Claude Code or Codex Session without host
   * authority alone.
   */
  mcpServers: Schema.optional(mcpServerNamesEffectSchema),
  model: Schema.optional(connectionModelIdEffectSchema),
  permission: Schema.optional(sessionPermissionEffectSchema),
  role: Schema.optional(sessionRoleEffectSchema),
  title: Schema.optional(sessionTitleEffectSchema),
  /**
   * The tool groups the Session starts with, in place of its Agent's: the
   * ones its facts offer, plus `core`. Claude Code may still load the rest;
   * any other executor holds these alone.
   */
  tools: Schema.optional(sessionToolSelectionEffectSchema),
  /**
   * Parent wakes (SELF-3): each time a turn of one of its children ends
   * (completed, failed, interrupted or outcome unknown), the Node queues one
   * turn here with the child's Session ID, the turn ID and that state, never
   * the child's text. On by default for an orchestrator (D-480), off for a
   * worker; `false` turns it off.
   */
  wakeOnChildSettle: Schema.optional(Schema.Boolean),
  worktree: Schema.optional(sessionWorktreeRequestEffectSchema),
}).check(
  Schema.makeFilter(
    (value) =>
      (value.agentId === undefined ||
        (value.connectionId === undefined &&
          value.definitionRef === undefined &&
          value.effort === undefined &&
          value.executor === undefined &&
          value.model === undefined)) &&
      (value.definitionRef === undefined ||
        (value.connectionId === undefined && value.executor === undefined)) &&
      (value.model === undefined ||
        value.connectionId !== undefined ||
        (value.executor !== undefined &&
          sessionAcceptsModel(value.executor))) &&
      (value.effort === undefined ||
        ((value.connectionId !== undefined || value.executor !== undefined) &&
          (value.executor === undefined ||
            supportsEffort(value.executor, value.effort)))) &&
      (value.worktree === undefined ||
        value.agentId !== undefined ||
        value.connectionId !== undefined ||
        value.executor !== undefined) &&
      (value.cwd === undefined ||
        ((value.connectionId !== undefined || value.executor !== undefined) &&
          (value.worktree === undefined || !value.cwd.startsWith("/")))),
    {
      expected:
        "an Agent alone, an Agent definition alone, or an executor connection or kind; a model only with a connection or an executor kind that takes one; an effort only for an executor Session, at a level its kind supports; a worktree only for an executor Session or an Agent; a start directory only for an executor Session, relative to the worktree when there is one",
    },
  ),
  Schema.makeFilter(hostAuthorityAllowed, {
    expected:
      "host authority only for an executor Session without a worktree, Agent or Agent definition, in the worker role or as an orchestrator with an owner label; a permission mode only with host authority, at a value its kind supports",
  }),
);

/**
 * One page of Sessions in creation order: of one Project, or of the whole
 * Node without `projectId`; without `afterCursor` the first page and without
 * `limit` `DEFAULT_SESSION_LIST_PAGE_SIZE` Sessions. `states` keeps Sessions
 * in those states; `attention` keeps Sessions the Node reports an attention
 * value for; `parentSessionId` keeps the direct children of that Session.
 */
export const sessionListParametersEffectSchema = Schema.Struct({
  afterCursor: Schema.optional(revisionEffectSchema),
  attention: Schema.optional(Schema.Boolean),
  /** With `settled`: how long a Session is idle before it counts as settled; the Node's default is one day. */
  idleForSeconds: Schema.optional(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(0),
      Schema.isLessThanOrEqualTo(MAX_SESSION_SETTLED_IDLE_SECONDS),
    ),
  ),
  /** Sessions that carry these labels, each with the given value. */
  labels: Schema.optional(sessionLabelsEffectSchema),
  limit: Schema.optional(pageSizeEffectSchema),
  /** Keeps the direct children of this Session; an unknown Session has none. */
  parentSessionId: Schema.optional(protocolIdentifierEffectSchema),
  projectId: Schema.optional(protocolIdentifierEffectSchema),
  /** Keeps non-archived Sessions that stopped, failed or sat idle for `idleForSeconds`. */
  settled: Schema.optional(Schema.Literal(true)),
  /** Leaves out the reader's snoozed Sessions (`exclude`) or lists them alone; by default, every Session. */
  snoozed: Schema.optional(Schema.Literals(["exclude", "only"])),
  states: Schema.optional(
    Schema.Array(sessionStateEffectSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(9),
    ),
  ),
}).check(
  Schema.makeFilter(
    (value) => value.idleForSeconds === undefined || value.settled === true,
    { expected: "an idle time only with the settled filter" },
  ),
);

export const sessionWaitParametersEffectSchema = Schema.Struct({
  /** The wait ends when the Session is in any of these activities. */
  activities: Schema.optional(
    Schema.Array(sessionActivityEffectSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(4),
    ),
  ),
  sessionId: protocolIdentifierEffectSchema,
  /** The wait ends when the Session is in any of these states. */
  states: Schema.optional(
    Schema.Array(sessionStateEffectSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(MAX_SESSION_WAIT_STATES),
    ),
  ),
  waitMilliseconds: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(MAX_SESSION_WAIT_MILLISECONDS),
  ),
}).check(
  Schema.makeFilter(
    (value) => value.states !== undefined || value.activities !== undefined,
    { expected: "states, activities or both to wait for" },
  ),
);

export const sessionEventsListParametersEffectSchema = Schema.Struct({
  afterSessionCursor: revisionEffectSchema,
  limit: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(MAX_EVENT_PAGE_SIZE),
  ),
  sessionId: protocolIdentifierEffectSchema,
});

export const sessionStartParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  expectedRevision: revisionEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
});

/** The command ID leaves room for the `.start` and `.send` IDs a client derives from it. */
const sessionSuccessorCommandIdEffectSchema =
  protocolIdentifierEffectSchema.check(Schema.isMaxLength(122));

/**
 * What a person repeats to confirm a fork: the preview's digest and proof,
 * bound to the Session revision it saw, the turn the fork stops at and, for a
 * coding Session, the commit its new worktree starts from.
 */
/**
 * A rerun of the fork's turn: the fork stops before it, and its first
 * turn ends with that turn's prompt again (a retry) or with `text` (an edit).
 */
const sessionForkRerunEffectSchema = Schema.Struct({
  text: Schema.optional(turnInputTextEffectSchema),
});

const sessionForkConfirmation = {
  checkpoint: Schema.optional(gitRevisionEffectSchema),
  commandId: sessionSuccessorCommandIdEffectSchema,
  expectedRevision: revisionEffectSchema,
  ...sessionPreviewProof,
  rerun: Schema.optional(sessionForkRerunEffectSchema),
  sessionId: protocolIdentifierEffectSchema,
  turnId: protocolIdentifierEffectSchema,
};

/**
 * A fork stops at a completed turn of the Session; without `turnId` it takes
 * the newest one. A rerun names the turn it sends again.
 */
export const sessionForkPreviewParametersEffectSchema = Schema.Struct({
  commandId: sessionSuccessorCommandIdEffectSchema,
  rerun: Schema.optional(sessionForkRerunEffectSchema),
  sessionId: protocolIdentifierEffectSchema,
  turnId: Schema.optional(protocolIdentifierEffectSchema),
}).check(
  Schema.makeFilter(
    (value) => value.rerun === undefined || value.turnId !== undefined,
    { expected: "a rerun that names its turn" },
  ),
);
export const sessionForkConfirmParametersEffectSchema = Schema.Struct(
  sessionForkConfirmation,
);

/**
 * What a switch moves a Session to: an executor, a connection, a model or any
 * mix. What the target leaves out stays as the Session has it, except that a
 * new executor takes the Node's pick of its accounts, not the old account.
 */
const sessionSwitchTargetEffectSchema = Schema.Struct({
  connectionId: Schema.optional(protocolIdentifierEffectSchema),
  executor: Schema.optional(sessionExecutorKindEffectSchema),
  model: Schema.optional(connectionModelIdEffectSchema),
}).check(
  Schema.makeFilter(
    (value) =>
      value.connectionId !== undefined ||
      value.executor !== undefined ||
      value.model !== undefined,
    { expected: "an executor, a connection or a model to switch to" },
  ),
);

/** What a person repeats to confirm a switch: the preview's digest and proof, bound to the Session revision it saw. */
const sessionSwitchConfirmation = {
  commandId: sessionSuccessorCommandIdEffectSchema,
  expectedRevision: revisionEffectSchema,
  ...sessionPreviewProof,
  sessionId: protocolIdentifierEffectSchema,
  target: sessionSwitchTargetEffectSchema,
};

export const sessionSwitchPreviewParametersEffectSchema = Schema.Struct({
  commandId: sessionSwitchConfirmation.commandId,
  sessionId: protocolIdentifierEffectSchema,
  target: sessionSwitchTargetEffectSchema,
});
export const sessionSwitchConfirmParametersEffectSchema = Schema.Struct(
  sessionSwitchConfirmation,
);

const sha256HexEffectSchema = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{64}$/u),
);

/**
 * What a person repeats to confirm a Project setup script: the preview's
 * digest and proof, bound to the Session revision it saw and to the digest of
 * the script as the worktree holds it.
 */
const sessionSetupConfirmation = {
  commandId: protocolIdentifierEffectSchema,
  expectedRevision: revisionEffectSchema,
  ...sessionPreviewProof,
  sessionId: protocolIdentifierEffectSchema,
  setupDigest: sha256HexEffectSchema,
};

/** The script a coding Session's worktree would run: its command and the digest of each worktree file the command names. */
const sessionSetupScriptEffectSchema = Schema.Struct({
  command: Schema.Array(Schema.String.check(Schema.isMaxLength(1024))).check(
    Schema.isBetweenLength(1, 32),
  ),
  files: Schema.Array(
    Schema.Struct({
      path: Schema.String.check(Schema.isMaxLength(1024)),
      sha256: sha256HexEffectSchema,
    }),
  ).check(Schema.isMaxLength(32)),
});

export const sessionSetupPreviewParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
});
export const sessionSetupConfirmParametersEffectSchema = Schema.Struct(
  sessionSetupConfirmation,
);

const spawnCapBounded = (bounds: {
  readonly maximum: number;
  readonly minimum: number;
}) => Schema.Int.check(Schema.isBetween(bounds));

/** The three numbers a Node holds every spawned child to (CAP). */
export const sessionSpawnCapsEffectSchema = Schema.Struct({
  concurrency: spawnCapBounded(SESSION_SPAWN_CAP_BOUNDS.concurrency),
  depth: spawnCapBounded(SESSION_SPAWN_CAP_BOUNDS.depth),
  fanOut: spawnCapBounded(SESSION_SPAWN_CAP_BOUNDS.fanOut),
});

/** Revision `0` is the defaults of a Node whose caps no person has changed. */
export const sessionSpawnCapsRecordEffectSchema = Schema.Struct({
  caps: sessionSpawnCapsEffectSchema,
  revision: aggregateRevisionEffectSchema,
  source: Schema.Literals(["default", "node"]),
  updatedAt: Schema.optional(recordedAtEffectSchema),
}).check(
  Schema.makeFilter(
    (value) =>
      value.source === "default"
        ? value.revision === "0" &&
          value.updatedAt === undefined &&
          value.caps.concurrency === DEFAULT_SESSION_SPAWN_CAPS.concurrency &&
          value.caps.depth === DEFAULT_SESSION_SPAWN_CAPS.depth &&
          value.caps.fanOut === DEFAULT_SESSION_SPAWN_CAPS.fanOut
        : value.revision !== "0" && value.updatedAt !== undefined,
    {
      expected:
        "the default caps at revision 0 without updatedAt, or changed caps with both",
    },
  ),
);

const childCount = Schema.Int.check(
  Schema.isBetween({ maximum: MAX_SESSION_SPAWN_CHILD_COUNT, minimum: 0 }),
);

/** A parent's children: every one it spawned (`total`), and those that have not ended (`live`). */
export const sessionSpawnChildrenEffectSchema = Schema.Struct({
  live: childCount,
  total: childCount,
}).check(
  Schema.makeFilter((value) => value.live <= value.total, {
    expected: "no more live children than children",
  }),
);

/** A Session's spawn depth: the spawns between it and the Session at the root of its tree, which has depth 0. */
export const sessionSpawnDepthEffectSchema = Schema.Int.check(
  Schema.isBetween({ maximum: MAX_SESSION_SPAWN_DEPTH, minimum: 0 }),
);

export const sessionSpawnCapsShowParametersEffectSchema = Schema.Struct({
  sessionId: Schema.optional(protocolIdentifierEffectSchema),
});

/**
 * What one Session uses of the caps on this Node: its children here, and its
 * depth and role when this Node holds it. A client adds the children of every
 * Node; an orchestrator's children all live on its own Node (D-346).
 */
export const sessionSpawnStandingEffectSchema = Schema.Struct({
  children: sessionSpawnChildrenEffectSchema,
  depth: Schema.optional(sessionSpawnDepthEffectSchema),
  role: Schema.optional(sessionRoleEffectSchema),
  sessionId: protocolIdentifierEffectSchema,
});

export const sessionSpawnCapsShowResultEffectSchema = Schema.Struct({
  caps: sessionSpawnCapsRecordEffectSchema,
  method: Schema.Literal("session.spawn-caps.show"),
  standing: Schema.optional(sessionSpawnStandingEffectSchema),
});

const spawnCapsChange = {
  caps: sessionSpawnCapsEffectSchema,
  commandId: protocolIdentifierEffectSchema,
  expectedRevision: aggregateRevisionEffectSchema,
};

/** What a caps preview seals and its confirmation repeats. */
const spawnCapsConfirmation = {
  inputDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  proof: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  validUntil: recordedAtEffectSchema,
};

/** A person previews new caps at the revision they read, then confirms that exact preview. */
export const sessionSpawnCapsPreviewParametersEffectSchema =
  Schema.Struct(spawnCapsChange);
export const sessionSpawnCapsConfirmParametersEffectSchema = Schema.Struct({
  ...spawnCapsChange,
  ...spawnCapsConfirmation,
});

/** The caps now and the caps the confirmation would leave, sealed for it. */
export const sessionSpawnCapsPreviewResultEffectSchema = Schema.Struct({
  ...spawnCapsChange,
  ...spawnCapsConfirmation,
  current: sessionSpawnCapsRecordEffectSchema,
  method: Schema.Literal("session.spawn-caps.preview"),
});

export const sessionSpawnCapsConfirmResultEffectSchema = Schema.Struct({
  caps: sessionSpawnCapsRecordEffectSchema,
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("session.spawn-caps.confirm"),
  receipt: commandReceiptEffectSchema,
}).check(
  Schema.makeFilter(
    (result) =>
      result.caps.source === "node" &&
      result.receipt.method === result.method &&
      result.receipt.target.type === SESSION_SPAWN_CAPS_TARGET.type &&
      result.receipt.target.id === SESSION_SPAWN_CAPS_TARGET.id &&
      result.receipt.aggregateRevision === result.caps.revision,
    { expected: "changed caps under their own receipt" },
  ),
);

export const sessionSpawnCapsRequestEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("session.spawn-caps.show"),
    parameters: sessionSpawnCapsShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.spawn-caps.preview"),
    parameters: sessionSpawnCapsPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.spawn-caps.confirm"),
    parameters: sessionSpawnCapsConfirmParametersEffectSchema,
  }),
]);

export const sessionSpawnCapsResultEffectSchema = Schema.Union([
  sessionSpawnCapsShowResultEffectSchema,
  sessionSpawnCapsPreviewResultEffectSchema,
  sessionSpawnCapsConfirmResultEffectSchema,
]);

/**
 * The grant a child's parent holds: host authority and the permission mode it
 * passes to its vendor CLI. The caller read it from the parent's own Node. A
 * Node that holds the parent checks it against the parent's record, and one
 * that does not cannot, so it applies the grant as given. The parent's spawn
 * depth and its children on every other Node come the same way, for the caps
 * (CAP): a Node adds its own children of the parent to the claimed ones, and
 * holds the depth to the larger of the claim and its own (D-329). The role
 * comes from the parent's Node too: a Node that does not hold an orchestrator
 * parent refuses its child, since an orchestrator's own Node counts every
 * child it has (D-346).
 */
const sessionSpawnParentEffectSchema = Schema.Struct({
  children: sessionSpawnChildrenEffectSchema,
  depth: sessionSpawnDepthEffectSchema,
  hostAuthority: Schema.optional(Schema.Literal(true)),
  permission: Schema.optional(sessionPermissionEffectSchema),
  role: sessionRoleEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
}).check(
  Schema.makeFilter(
    (value) => value.permission === undefined || value.hostAuthority === true,
    { expected: "a permission mode only with host authority" },
  ),
);

/**
 * An executor Session spawned under a parent that may live on another Node:
 * the Workspace on this Node, the executor kind, the account it runs on
 * (`connectionId`, else the one the Node picks for the kind; a gateway serves
 * the kind named), and the grant the child asks for, which may not be wider
 * than the parent's.
 */
const sessionSpawnChild = {
  commandId: sessionSuccessorCommandIdEffectSchema,
  connectionId: Schema.optional(protocolIdentifierEffectSchema),
  executor: sessionExecutorKindEffectSchema,
  hostAuthority: Schema.optional(Schema.Literal(true)),
  parent: sessionSpawnParentEffectSchema,
  permission: Schema.optional(sessionPermissionEffectSchema),
  workspaceId: protocolIdentifierEffectSchema,
};

const sessionSpawnGrantAllowed = (value: {
  readonly executor: string;
  readonly hostAuthority?: true;
  readonly permission?: string;
}): boolean =>
  value.permission === undefined ||
  (value.hostAuthority === true &&
    supportsPermission(value.executor, value.permission));

const sessionSpawnGrantFilter = Schema.makeFilter(sessionSpawnGrantAllowed, {
  expected:
    "a permission mode only with host authority, at a value the executor kind supports",
});

/** What a person repeats to confirm a spawn: the preview's digest and proof, bound to the child, its grant and its parent. */
const sessionSpawnConfirmation = {
  ...sessionSpawnChild,
  expectedRevision: Schema.Literal("0"),
  ...sessionPreviewProof,
};

export const sessionSpawnPreviewParametersEffectSchema = Schema.Struct(
  sessionSpawnChild,
).check(sessionSpawnGrantFilter);
export const sessionSpawnConfirmParametersEffectSchema = Schema.Struct(
  sessionSpawnConfirmation,
).check(sessionSpawnGrantFilter);

export const sessionToolsSetConfirmResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("session.tools.set.confirm"),
  receipt: commandReceiptEffectSchema,
  session: sessionEffectSchema,
}).check(
  Schema.makeFilter(
    (result) =>
      result.receipt.method === result.method &&
      result.receipt.target.type === "session" &&
      result.receipt.target.id === result.session.id &&
      result.receipt.aggregateRevision === result.session.revision,
    { expected: "a Session matching its tool set receipt" },
  ),
);

/** A new title at the Session's current revision. */
export const sessionRenameParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  expectedRevision: revisionEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
  title: sessionTitleEffectSchema,
});

/**
 * The model, the effort or both that a running Session's next turn takes, at
 * its current revision; a field left out keeps its value. The Node checks the
 * effort against the Session's executor kind.
 */
export const sessionSettingsSetParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  /** Null restores the model's default; omission keeps the current level. */
  effort: Schema.optional(Schema.NullOr(sessionEffortEffectSchema)),
  expectedRevision: revisionEffectSchema,
  model: Schema.optional(connectionModelIdEffectSchema),
  sessionId: protocolIdentifierEffectSchema,
}).check(
  Schema.makeFilter(
    (value) => value.effort !== undefined || value.model !== undefined,
    { expected: "a model, an effort or both" },
  ),
);

/** Pins (`pinned: true`) or unpins the Session at its current revision. */
export const sessionPinParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  expectedRevision: revisionEffectSchema,
  pinned: Schema.Boolean,
  sessionId: protocolIdentifierEffectSchema,
});

/** Stop takes the same compare-and-set input as start. */
export const sessionStopParametersEffectSchema =
  sessionStartParametersEffectSchema;

/**
 * A stopped or failed child that resumes is live again, so it counts against
 * its parent's concurrency cap (D-336). The caller reads the parent's children
 * on every Node but the one that holds the child, as a spawn does, and the
 * Node adds the live children it holds. The Node refuses a child without this
 * claim; a Session with no parent needs none.
 */
const sessionResumeParentEffectSchema = Schema.Struct({
  children: sessionSpawnChildrenEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
});

/** Resume takes the compare-and-set input of start, and the parent claim of a child. */
export const sessionResumeParametersEffectSchema = Schema.Struct({
  ...sessionStartParametersEffectSchema.fields,
  parent: Schema.optional(sessionResumeParentEffectSchema),
});

export const sessionCreateResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("session.create"),
  receipt: commandReceiptEffectSchema,
  session: sessionEffectSchema,
});

/** What a fork will do: the Session revision and turn it starts from, the commit a coding Session's worktree starts at, and the path that carries the context over. */
/**
 * A Session's preview is a proposal: the inbox item a person confirms it
 * from, the digest that person repeats, and its expiry. Nothing ran.
 */
const sessionChangeProposal = Schema.optional(
  Schema.Struct({
    by: Schema.Literal("person"),
    expiresAt: recordedAtEffectSchema,
    itemId: protocolIdentifierEffectSchema,
    requestDigest: Schema.String,
  }),
);

export const sessionForkPreviewResultEffectSchema = Schema.Struct({
  ...sessionForkConfirmation,
  method: Schema.Literal("session.fork.preview"),
  path: Schema.Literal("context-handoff"),
  proposal: sessionChangeProposal,
});

/**
 * The new Session under its create receipt. A fork that reruns a turn names
 * `handoff`, the text of its first turn; any other fork or switch starts idle
 * and takes the source's turns with its first message.
 */
const sessionSuccessorEffectFields = {
  delivery: Schema.Literals(["new", "duplicate"]),
  handoff: Schema.optional(Schema.String),
  path: Schema.Literal("context-handoff"),
  receipt: commandReceiptEffectSchema,
  session: sessionEffectSchema,
  sourceSessionId: protocolIdentifierEffectSchema,
};

/** The fork's Session: the source keeps its binding, its worktree and its history. */
export const sessionForkConfirmResultEffectSchema = Schema.Struct({
  ...sessionSuccessorEffectFields,
  method: Schema.Literal("session.fork.confirm"),
});

/** What a switch will do: the Session revision it starts from, and the path that carries the context over. */
export const sessionSwitchPreviewResultEffectSchema = Schema.Struct({
  ...sessionSwitchConfirmation,
  method: Schema.Literal("session.switch.preview"),
  path: Schema.Literal("context-handoff"),
  proposal: sessionChangeProposal,
});

/** The successor Session, shaped as a fork's result: the source keeps its binding and its history. */
export const sessionSwitchConfirmResultEffectSchema = Schema.Struct({
  ...sessionSuccessorEffectFields,
  method: Schema.Literal("session.switch.confirm"),
});

/** What confirming will approve: the script and its digest, and whether the Project has approved that digest already. */
export const sessionSetupPreviewResultEffectSchema = Schema.Struct({
  ...sessionSetupConfirmation,
  approved: Schema.Boolean,
  method: Schema.Literal("session.setup.preview"),
  setup: sessionSetupScriptEffectSchema,
});

/** The approval under its receipt: the Project runs a script with this digest without asking again. */
export const sessionSetupConfirmResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("session.setup.confirm"),
  receipt: commandReceiptEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
  setupDigest: sha256HexEffectSchema,
}).check(
  Schema.makeFilter(
    (result) =>
      result.receipt.state === "succeeded" &&
      result.receipt.method === result.method &&
      result.receipt.target.type === "session" &&
      result.receipt.target.id === result.sessionId,
    { expected: "a setup approval matching its receipt" },
  ),
);

/** What a spawn will do: the child, its grant and its parent, sealed for the confirmation. */
export const sessionSpawnPreviewResultEffectSchema = Schema.Struct({
  ...sessionSpawnConfirmation,
  method: Schema.Literal("session.spawn.preview"),
}).check(sessionSpawnGrantFilter);

/** The child Session, created under a create receipt, and the parent it names. */
export const sessionSpawnConfirmResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("session.spawn.confirm"),
  parentSessionId: protocolIdentifierEffectSchema,
  receipt: commandReceiptEffectSchema,
  session: sessionEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      value.receipt.method === "session.create" &&
      value.receipt.state === "succeeded" &&
      value.receipt.target.type === "session" &&
      value.receipt.target.id === value.session.id &&
      value.session.executor !== undefined &&
      value.session.parentSessionId === value.parentSessionId,
    {
      expected:
        "a spawned executor Session whose create receipt and parent match",
    },
  ),
);

/** Why a listed Session needs a person now; a listed Session that needs nothing is absent. */
const sessionListAttentionEffectSchema = Schema.Struct({
  attention: Schema.Literals(SESSION_ATTENTION_VALUES),
  sessionId: protocolIdentifierEffectSchema,
});

/**
 * A listed Session's open goal: its state and the start of its text, for a
 * marker beside the Session; `goal.show` reads the whole goal.
 */
const sessionListGoalEffectSchema = Schema.Struct({
  sessionId: protocolIdentifierEffectSchema,
  state: Schema.Literals(OPEN_GOAL_STATES),
  text: Schema.String.check(
    Schema.isBetweenLength(1, SESSION_LIST_GOAL_PREVIEW_LENGTH),
  ),
});

export const sessionListResultEffectSchema = Schema.Struct({
  attention: Schema.optional(
    Schema.Array(sessionListAttentionEffectSchema).check(
      Schema.isMaxLength(MAX_PAGE_SIZE),
    ),
  ),
  /** The open goal of each listed Session that has one. */
  goals: Schema.optional(
    Schema.Array(sessionListGoalEffectSchema).check(
      Schema.isMaxLength(MAX_PAGE_SIZE),
    ),
  ),
  items: Schema.Array(sessionEffectSchema).check(
    Schema.isMaxLength(MAX_PAGE_SIZE),
  ),
  method: Schema.Literal("session.list"),
  nextCursor: Schema.optional(revisionEffectSchema),
}).check(
  Schema.makeFilter(
    (value) => {
      const listed = new Set(value.items.map((item) => item.id));
      return [value.attention ?? [], value.goals ?? []].every((side) => {
        const ids = side.map((item) => item.sessionId);
        return (
          new Set(ids).size === ids.length && ids.every((id) => listed.has(id))
        );
      });
    },
    { expected: "attention and goals only for listed Sessions, once each" },
  ),
);

/**
 * A child on another Node, as the Node that holds its parent records it
 * (D-SPAWN, D-236). The client that created the child links it; a cancel its
 * Node did not answer by the fleet ask deadline marks it `orphaned`, never
 * stopped; a client that reached its Node again reconciles it, recording the
 * state that Node reported. `observedState` is always a state the child's own
 * Node reported. `unreachable` says this Node has no ready registered Node of
 * that name, so it cannot read the child and its parent takes no wakes from
 * it; the Node reads it from its registry each time, so registering that Node
 * here clears it.
 */
export const sessionRemoteChildEffectSchema = Schema.Struct({
  linkedAt: recordedAtEffectSchema,
  node: remoteNodeNameEffectSchema,
  observedState: Schema.optional(sessionStateEffectSchema),
  orphanedAt: Schema.optional(recordedAtEffectSchema),
  sessionId: protocolIdentifierEffectSchema,
  state: Schema.Literals(["linked", "orphaned"]),
  unreachable: Schema.optional(Schema.Literal(true)),
}).check(
  Schema.makeFilter(
    (value) =>
      (value.state === "orphaned") === (value.orphanedAt !== undefined),
    {
      expected:
        "an orphaned child with the instant it was orphaned, and only then",
    },
  ),
);

/** The most children on other Nodes one parent records: the highest fan-out cap. */
const MAX_REMOTE_CHILDREN = SESSION_SPAWN_CAP_BOUNDS.fanOut.maximum;

const shownSessionEffectSchema = sessionEffectSchema.mapFields(
  (fields) => ({
    ...fields,
    worktree: Schema.optional(shownWorktreeEffectSchema),
  }),
  { unsafePreserveChecks: true },
);

/** `remoteChildren`: the parent's children on other Nodes this Node recorded, oldest link first; absent when there are none. */
export const sessionShowResultEffectSchema = Schema.Struct({
  method: Schema.Literal("session.show"),
  remoteChildren: Schema.optional(
    Schema.Array(sessionRemoteChildEffectSchema).check(
      Schema.isBetweenLength(1, MAX_REMOTE_CHILDREN),
    ),
  ),
  session: shownSessionEffectSchema,
});

/**
 * What a client records of a child on another Node on the Node that holds
 * its parent: `linked` after it created the child, `orphaned` when the
 * child's Node gave no reply to a cancel by the fleet ask deadline, and
 * `reconciled` with the state the child's Node reported once it answered
 * again. `reconciled` must carry a state and `linked` may, each a state the
 * child's Node reported; `orphaned` carries none.
 */
export const sessionSpawnRecordParametersEffectSchema = Schema.Struct({
  childSessionId: protocolIdentifierEffectSchema,
  commandId: protocolIdentifierEffectSchema,
  node: remoteNodeNameEffectSchema,
  outcome: Schema.Literals(["linked", "orphaned", "reconciled"]),
  parentSessionId: protocolIdentifierEffectSchema,
  state: Schema.optional(sessionStateEffectSchema),
}).check(
  Schema.makeFilter(
    (value) =>
      value.childSessionId !== value.parentSessionId &&
      (value.outcome === "reconciled"
        ? value.state !== undefined
        : value.outcome === "linked" || value.state === undefined),
    {
      expected:
        "a child other than its parent; a state with reconciled, none with orphaned",
    },
  ),
);

/** The child record after the change, under its own receipt on the child. */
export const sessionSpawnRecordResultEffectSchema = Schema.Struct({
  child: sessionRemoteChildEffectSchema,
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("session.spawn.record"),
  parentSessionId: protocolIdentifierEffectSchema,
  receipt: commandReceiptEffectSchema,
}).check(
  Schema.makeFilter(
    (value) =>
      value.receipt.state === "succeeded" &&
      value.receipt.method === value.method &&
      value.receipt.target.type === SESSION_CHILD_TARGET_TYPE &&
      value.receipt.target.id === value.child.sessionId,
    { expected: "a child record under its own receipt" },
  ),
);

export const sessionSpawnRecordRequestEffectSchema = Schema.Struct({
  method: Schema.Literal("session.spawn.record"),
  parameters: sessionSpawnRecordParametersEffectSchema,
});

/** `satisfied` is false when the bounded wait ended first; `session` is then its last read. */
export const sessionWaitResultEffectSchema = Schema.Struct({
  method: Schema.Literal("session.wait"),
  satisfied: Schema.Boolean,
  session: sessionEffectSchema,
});

export const sessionEventsListResultEffectSchema = Schema.Struct({
  headSessionCursor: revisionEffectSchema,
  items: Schema.Array(sessionEventEffectSchema).check(
    Schema.isMaxLength(MAX_EVENT_PAGE_SIZE),
  ),
  method: Schema.Literal("session.events.list"),
  nextSessionCursor: Schema.optional(revisionEffectSchema),
  /** Set when a prune removed events after the caller's cursor. Send `nextSessionCursor` as `afterSessionCursor`; with none, send the last item's cursor. On an empty page keep the cursor you sent, and send "0" if you have none. Never send this marker. */
  oldestRetainedCursor: Schema.optional(revisionEffectSchema),
  sessionId: protocolIdentifierEffectSchema,
});

export const sessionStartResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("session.start"),
  receipt: commandReceiptEffectSchema,
  session: sessionEffectSchema,
});

export const sessionStopResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("session.stop"),
  receipt: commandReceiptEffectSchema,
  session: sessionEffectSchema,
});

export const sessionResumeResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("session.resume"),
  receipt: commandReceiptEffectSchema,
  session: sessionEffectSchema,
});

export const sessionRenameResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("session.rename"),
  receipt: commandReceiptEffectSchema,
  session: sessionEffectSchema,
}).check(
  Schema.makeFilter(
    (result) =>
      result.receipt.method === result.method &&
      result.receipt.target.type === "session" &&
      result.receipt.target.id === result.session.id &&
      result.session.title !== undefined,
    { expected: "a titled Session matching its rename receipt" },
  ),
);

export const sessionSettingsSetResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("session.settings.set"),
  receipt: commandReceiptEffectSchema,
  session: sessionEffectSchema,
}).check(
  Schema.makeFilter(
    (result) =>
      result.receipt.method === result.method &&
      result.receipt.target.type === "session" &&
      result.receipt.target.id === result.session.id &&
      result.session.executor !== undefined,
    { expected: "an executor Session matching its settings receipt" },
  ),
);

export const sessionPinResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("session.pin"),
  receipt: commandReceiptEffectSchema,
  session: sessionEffectSchema,
}).check(
  Schema.makeFilter(
    (result) =>
      result.receipt.method === result.method &&
      result.receipt.target.type === "session" &&
      result.receipt.target.id === result.session.id,
    { expected: "a Session matching its pin receipt" },
  ),
);

/**
 * A coding Session's archive keeps its work on the branch (`archive`). A
 * Session without a worktree has nothing to keep: archiving retires it,
 * stopped, and `archive` is absent.
 */
export const sessionArchiveResultEffectSchema = Schema.Struct({
  archive: Schema.optional(sessionArchiveEffectSchema),
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("session.archive"),
  receipt: commandReceiptEffectSchema,
  session: sessionEffectSchema,
  /** The caller's summary and transcript path, as the archive recorded them. */
  summary: Schema.optional(sessionArchiveSummaryEffectSchema),
  transcriptPath: Schema.optional(sessionTranscriptPathEffectSchema),
}).check(
  Schema.makeFilter(
    ({ archive, receipt, session }) =>
      receipt.method === "session.archive" &&
      receipt.target.type === "session" &&
      receipt.target.id === session.id &&
      (session.worktree === undefined
        ? archive === undefined && session.state === "stopped"
        : session.worktree.state !== "active" &&
          session.worktree.branch === archive?.branch),
    {
      expected:
        "an archived coding Session matching its receipt and branch, or a stopped Session without a worktree",
    },
  ),
);

export const sessionRequestPayloadEffectSchema = Schema.Union([
  Schema.Struct({
    method: Schema.Literal("session.create"),
    parameters: sessionCreateParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.list"),
    parameters: sessionListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.show"),
    parameters: sessionShowParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.wait"),
    parameters: sessionWaitParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.events.list"),
    parameters: sessionEventsListParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.inbox.ack"),
    parameters: sessionInboxAckParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.inbox.check"),
    parameters: sessionInboxCheckParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.message.send"),
    parameters: sessionMessageSendParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.observe"),
    parameters: sessionObserveParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.start"),
    parameters: sessionStartParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.stop"),
    parameters: sessionStopParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.resume"),
    parameters: sessionResumeParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.diff"),
    parameters: sessionDiffParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.git.status"),
    parameters: sessionGitStatusParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.archive"),
    parameters: sessionArchiveParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.rename"),
    parameters: sessionRenameParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.tools.set.preview"),
    parameters: sessionToolsSetPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.tools.set.confirm"),
    parameters: sessionToolsSetConfirmParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.settings.set"),
    parameters: sessionSettingsSetParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.pin"),
    parameters: sessionPinParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.usage-limit.set"),
    parameters: sessionUsageLimitSetParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.fork.preview"),
    parameters: sessionForkPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.fork.confirm"),
    parameters: sessionForkConfirmParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.switch.preview"),
    parameters: sessionSwitchPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.switch.confirm"),
    parameters: sessionSwitchConfirmParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.setup.preview"),
    parameters: sessionSetupPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.setup.confirm"),
    parameters: sessionSetupConfirmParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.spawn.preview"),
    parameters: sessionSpawnPreviewParametersEffectSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("session.spawn.confirm"),
    parameters: sessionSpawnConfirmParametersEffectSchema,
  }),
]);

export const sessionSuccessResultEffectSchema = Schema.Union([
  sessionCreateResultEffectSchema,
  sessionInboxAckResultEffectSchema,
  sessionInboxCheckResultEffectSchema,
  sessionListResultEffectSchema,
  sessionMessageSendResultEffectSchema,
  sessionObserveResultEffectSchema,
  sessionShowResultEffectSchema,
  sessionWaitResultEffectSchema,
  sessionEventsListResultEffectSchema,
  sessionStartResultEffectSchema,
  sessionStopResultEffectSchema,
  sessionResumeResultEffectSchema,
  sessionDiffResultEffectSchema,
  sessionGitStatusResultEffectSchema,
  sessionArchiveResultEffectSchema,
  sessionRenameResultEffectSchema,
  sessionSettingsSetResultEffectSchema,
  sessionToolsSetConfirmResultEffectSchema,
  sessionToolsSetPreviewResultEffectSchema,
  sessionPinResultEffectSchema,
  sessionUsageLimitSetResultEffectSchema,
  sessionForkPreviewResultEffectSchema,
  sessionForkConfirmResultEffectSchema,
  sessionSwitchPreviewResultEffectSchema,
  sessionSwitchConfirmResultEffectSchema,
  sessionSetupPreviewResultEffectSchema,
  sessionSetupConfirmResultEffectSchema,
  sessionSpawnPreviewResultEffectSchema,
  sessionSpawnConfirmResultEffectSchema,
]);

export {
  agentPermissionRequestEffectSchema,
  agentPermissionResultEffectSchema,
} from "./agent-permission-effect-schema.js";
export {
  sessionLabelsEffectSchema,
  sessionTitleEffectSchema,
} from "./fields/effect-schema.js";
export {
  sessionDeliveryEffectSchema,
  sessionInboxAckParametersEffectSchema,
  sessionInboxAckResultEffectSchema,
  sessionInboxCheckParametersEffectSchema,
  sessionInboxCheckResultEffectSchema,
  sessionMailboxEffectSchema,
  sessionMessageEffectSchema,
  sessionMessageSendParametersEffectSchema,
  sessionMessageSendResultEffectSchema,
} from "./mailbox/effect-schema.js";
export {
  sessionExecutorKindEffectSchema,
  sessionObservationEffectSchema,
  sessionObserveResultEffectSchema,
} from "./observation-effect-schema.js";
export {
  sessionArchiveParametersEffectSchema,
  sessionDiffParametersEffectSchema,
  sessionDiffResultEffectSchema,
  sessionGitStatusParametersEffectSchema,
  sessionGitStatusResultEffectSchema,
  sessionShowParametersEffectSchema,
} from "./worktree-effect-schema.js";
