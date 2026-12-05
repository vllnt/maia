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
import { hasControlCharacter } from "../envelope/index.js";
import {
  sessionActivityEffectSchema,
  sessionStatusEffectSchema,
} from "../event/effect-schema.js";
import { EXECUTOR_IDS } from "../executor/index.js";
import { holdIdentifierEffectSchema } from "../hold/effect-schema.js";
import { remoteNodeNameEffectSchema } from "../remote-node/effect-schema.js";
import { sessionRoleEffectSchema } from "../session-guard/effect-schema.js";
import { sessionSyncedSkillsEffectSchema } from "../skills-sync/effect-schema.js";
import {
  turnInputTextEffectSchema,
  turnStateEffectSchema,
} from "../turn/effect-schema.js";

import {
  sessionExecutorKindEffectSchema,
  sessionObserveParametersEffectSchema,
  sessionObserveResultEffectSchema,
} from "./observation-effect-schema.js";
import {
  DEFAULT_SESSION_SPAWN_CAPS,
  MAX_SESSION_INBOX_CHECK_LIMIT,
  MAX_SESSION_LABEL_KEY_LENGTH,
  MAX_SESSION_LABEL_VALUE_LENGTH,
  MAX_SESSION_LABELS,
  MAX_SESSION_MESSAGE_BODY_BYTES,
  MAX_SESSION_MESSAGE_SUBJECT_BYTES,
  MAX_SESSION_SETTLED_IDLE_SECONDS,
  MAX_SESSION_SPAWN_CHILD_COUNT,
  MAX_SESSION_SPAWN_DEPTH,
  MAX_SESSION_TITLE_LENGTH,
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
import { sessionTurnEventEffectSchema } from "./turn-event-effect-schema.js";
import {
  SESSION_EVENT_SCHEMA_VERSION,
  SESSION_SCHEMA_VERSION,
} from "./version.js";
import {
  gitRevisionEffectSchema,
  sessionArchiveEffectSchema,
  sessionArchiveParametersEffectSchema,
  sessionArchiveSummaryEffectSchema,
  sessionDiffParametersEffectSchema,
  sessionDiffResultEffectSchema,
  sessionGitStatusParametersEffectSchema,
  sessionGitStatusResultEffectSchema,
  sessionStartDirectoryEffectSchema,
  sessionTranscriptPathEffectSchema,
  sessionWorktreeCreatedEffectSchema,
  sessionWorktreeEffectSchema,
  sessionWorktreeRemovedEffectSchema,
  sessionWorktreeRequestEffectSchema,
} from "./worktree-effect-schema.js";

const MAX_PAGE_SIZE = 100;
const MAX_EVENT_PAGE_SIZE = 32;
const utf8 = new TextEncoder();
const mailboxTextEffectSchema = (maximum: number, expected: string) =>
  Schema.String.check(
    Schema.makeFilter(
      (value) =>
        !value.includes("\0") &&
        utf8.encode(value).byteLength >= 1 &&
        utf8.encode(value).byteLength <= maximum,
      { expected },
    ),
  );
const mailboxSubjectEffectSchema = mailboxTextEffectSchema(
  MAX_SESSION_MESSAGE_SUBJECT_BYTES,
  "a non-NUL subject encoded as 1 to 128 UTF-8 bytes",
);
const mailboxBodyEffectSchema = mailboxTextEffectSchema(
  MAX_SESSION_MESSAGE_BODY_BYTES,
  "a non-NUL body encoded as 1 to 4096 UTF-8 bytes",
);

const revisionEffectSchema = aggregateRevisionEffectSchema;

/**
 * A person-readable Session name: one line of 1 to 80 characters without
 * surrounding spaces. Titles need not be unique; a reference to one fails
 * when it matches more than one Session.
 */
export const sessionTitleEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, MAX_SESSION_TITLE_LENGTH),
  Schema.makeFilter(
    (value) => value.trim() === value && !hasControlCharacter(value),
    {
      expected:
        "a one-line title of 1 to 80 characters without surrounding spaces",
    },
  ),
);

/**
 * Up to 8 labels that tell a person or a bot which lane a Session belongs to
 * (owner, lane, goal). A key is a lower-case name of up to 32 characters; a
 * value is 1 to 64 printable ASCII characters without spaces or commas. A
 * label is not a place for secrets: it shows in every Session list.
 */
export const sessionLabelsEffectSchema = Schema.Record(
  Schema.String.check(
    Schema.isPattern(
      new RegExp(
        `^[a-z][a-z0-9_-]{0,${String(MAX_SESSION_LABEL_KEY_LENGTH - 1)}}$`,
        "u",
      ),
    ),
  ),
  Schema.String.check(
    Schema.isPattern(
      new RegExp(
        `^[\\x21-\\x2b\\x2d-\\x7e]{1,${String(MAX_SESSION_LABEL_VALUE_LENGTH)}}$`,
        "u",
      ),
    ),
  ),
).check(
  Schema.makeFilter(
    (value) => Object.keys(value).length <= MAX_SESSION_LABELS,
    { expected: "at most 8 labels" },
  ),
);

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
  /** What the Session is doing; present on `session.list` and `session.show`. */
  status: Schema.optional(sessionStatusEffectSchema),
  /**
   * The synced Skills its latest launch got and skipped (D-234); absent
   * before a launch and while the Node holds no synced set.
   */
  syncedSkills: Schema.optional(sessionSyncedSkillsEffectSchema),
  /** Set at creation or by a rename; otherwise the first line of the first turn. */
  title: Schema.optional(sessionTitleEffectSchema),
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

const sessionEventWithPayloadEffectSchema = <
  const TEventType extends string,
  TPayload extends Schema.Top,
>(
  eventType: TEventType,
  payload: TPayload,
) =>
  Schema.Struct({
    commandId: protocolIdentifierEffectSchema,
    eventType: Schema.Literal(eventType),
    globalCursor: revisionEffectSchema,
    payload,
    recordedAt: recordedAtEffectSchema,
    schemaVersion: Schema.Literal(SESSION_EVENT_SCHEMA_VERSION),
    sessionCursor: revisionEffectSchema,
    sessionId: protocolIdentifierEffectSchema,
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

/** A person or coordinator renamed the Session. */
const sessionRenamedEventEffectSchema = sessionEventWithPayloadEffectSchema(
  "session.renamed",
  Schema.Struct({ title: sessionTitleEffectSchema }),
);

/** A person pinned or unpinned the Session. */
const sessionPinnedEventEffectSchema = sessionEventWithPayloadEffectSchema(
  "session.pinned",
  Schema.Struct({ pinned: Schema.Boolean }),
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
  sessionPinnedEventEffectSchema,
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
  hostAuthority: Schema.optional(Schema.Literal(true)),
  labels: Schema.optional(sessionLabelsEffectSchema),
  model: Schema.optional(connectionModelIdEffectSchema),
  permission: Schema.optional(sessionPermissionEffectSchema),
  role: Schema.optional(sessionRoleEffectSchema),
  title: Schema.optional(sessionTitleEffectSchema),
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

export const sessionShowParametersEffectSchema = Schema.Struct({
  sessionId: protocolIdentifierEffectSchema,
});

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

/** What a preview seals and its confirmation repeats: the input digest, its proof and the instant the proof expires. */
const sessionPreviewProof = {
  inputDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  proof: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  validUntil: recordedAtEffectSchema,
};

/**
 * What a person repeats to confirm a fork: the preview's digest and proof,
 * bound to the Session revision it saw, the turn the fork stops at and, for a
 * coding Session, the commit its new worktree starts from.
 */
/**
 * A resend of the fork's turn: the fork stops before it, and its first
 * turn ends with that turn's prompt again (a retry) or with `text` (an edit).
 */
const sessionForkResendEffectSchema = Schema.Struct({
  text: Schema.optional(turnInputTextEffectSchema),
});

const sessionForkConfirmation = {
  checkpoint: Schema.optional(gitRevisionEffectSchema),
  commandId: sessionSuccessorCommandIdEffectSchema,
  expectedRevision: revisionEffectSchema,
  ...sessionPreviewProof,
  resend: Schema.optional(sessionForkResendEffectSchema),
  sessionId: protocolIdentifierEffectSchema,
  turnId: protocolIdentifierEffectSchema,
};

/**
 * A fork stops at a completed turn of the Session; without `turnId` it takes
 * the newest one. A resend names the turn it sends again.
 */
export const sessionForkPreviewParametersEffectSchema = Schema.Struct({
  commandId: sessionSuccessorCommandIdEffectSchema,
  resend: Schema.optional(sessionForkResendEffectSchema),
  sessionId: protocolIdentifierEffectSchema,
  turnId: Schema.optional(protocolIdentifierEffectSchema),
}).check(
  Schema.makeFilter(
    (value) => value.resend === undefined || value.turnId !== undefined,
    { expected: "a resend that names its turn" },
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
 * the Workspace on this Node, the executor kind, and the grant the child asks
 * for, which may not be wider than the parent's.
 */
const sessionSpawnChild = {
  commandId: sessionSuccessorCommandIdEffectSchema,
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

/** A new title at the Session's current revision. */
export const sessionRenameParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  expectedRevision: revisionEffectSchema,
  sessionId: protocolIdentifierEffectSchema,
  title: sessionTitleEffectSchema,
});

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

export const sessionMessageSendParametersEffectSchema = Schema.Struct({
  body: mailboxBodyEffectSchema,
  commandId: protocolIdentifierEffectSchema,
  recipientSessionId: protocolIdentifierEffectSchema,
  subject: mailboxSubjectEffectSchema,
});

export const sessionInboxCheckParametersEffectSchema = Schema.Struct({
  limit: Schema.optional(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(MAX_SESSION_INBOX_CHECK_LIMIT),
    ),
  ),
});

export const sessionInboxAckParametersEffectSchema = Schema.Struct({
  commandId: protocolIdentifierEffectSchema,
  deliveryId: protocolIdentifierEffectSchema,
  expectedMailboxRevision: revisionEffectSchema,
});

export const sessionMailboxEffectSchema = Schema.Struct({
  contentBytes: revisionEffectSchema,
  createdAt: recordedAtEffectSchema,
  deliveryCount: revisionEffectSchema,
  id: protocolIdentifierEffectSchema,
  revision: revisionEffectSchema,
  schemaVersion: Schema.Literal(1),
  sessionId: protocolIdentifierEffectSchema,
  updatedAt: recordedAtEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
}).check(
  Schema.makeFilter(
    (mailbox) =>
      BigInt(mailbox.contentBytes) <= 1_048_576n &&
      BigInt(mailbox.deliveryCount) <= 256n,
    { expected: "a Session mailbox within durable record and byte quotas" },
  ),
);

const sessionMessageStructEffectSchema = Schema.Struct({
  body: mailboxBodyEffectSchema,
  createdAt: recordedAtEffectSchema,
  digest: Schema.String.check(
    Schema.isBetweenLength(64, 64),
    Schema.isPattern(/^[a-f0-9]{64}$/u),
  ),
  id: protocolIdentifierEffectSchema,
  recipientSessionId: protocolIdentifierEffectSchema,
  schemaVersion: Schema.Literal(1),
  senderSessionId: protocolIdentifierEffectSchema,
  subject: mailboxSubjectEffectSchema,
  workspaceId: protocolIdentifierEffectSchema,
});
export const sessionMessageEffectSchema =
  sessionMessageStructEffectSchema.check(
    Schema.makeFilter(
      (message) => message.senderSessionId !== message.recipientSessionId,
      { expected: "a direct Message between distinct Sessions" },
    ),
  );

const sessionDeliveryBaseFields = {
  attemptCount: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(65_535),
  ),
  createdAt: recordedAtEffectSchema,
  firstCheckedAt: Schema.optional(recordedAtEffectSchema),
  id: protocolIdentifierEffectSchema,
  lastCheckedAt: Schema.optional(recordedAtEffectSchema),
  mailboxId: protocolIdentifierEffectSchema,
  message: sessionMessageEffectSchema,
  sequence: revisionEffectSchema,
} as const;
const pendingSessionDeliveryEffectSchema = Schema.Struct({
  ...sessionDeliveryBaseFields,
  state: Schema.Literal("pending"),
});
const acknowledgedSessionDeliveryEffectSchema = Schema.Struct({
  ...sessionDeliveryBaseFields,
  acknowledgedAt: recordedAtEffectSchema,
  acknowledgingSessionId: protocolIdentifierEffectSchema,
  state: Schema.Literal("acknowledged"),
});
export const sessionDeliveryEffectSchema = Schema.Union([
  pendingSessionDeliveryEffectSchema,
  acknowledgedSessionDeliveryEffectSchema,
]);

const hasStrictFifoSequences = (
  deliveries: readonly { readonly id: string; readonly sequence: string }[],
): boolean =>
  deliveries.every(
    (delivery, index) =>
      deliveries.findIndex((other) => other.id === delivery.id) === index &&
      (index === 0 ||
        BigInt(deliveries[index - 1]?.sequence ?? "0") <
          BigInt(delivery.sequence)),
  );

const deliveryMatchesMailbox = (
  delivery: typeof sessionDeliveryEffectSchema.Type,
  mailbox: typeof sessionMailboxEffectSchema.Type,
): boolean =>
  delivery.mailboxId === mailbox.id &&
  delivery.message.recipientSessionId === mailbox.sessionId &&
  delivery.message.workspaceId === mailbox.workspaceId;

export const sessionInboxCheckResultEffectSchema = Schema.Struct({
  content: Schema.Literal("untrusted_peer"),
  deliveries: Schema.Array(pendingSessionDeliveryEffectSchema).check(
    Schema.isMaxLength(MAX_SESSION_INBOX_CHECK_LIMIT),
  ),
  mailbox: sessionMailboxEffectSchema,
  method: Schema.Literal("session.inbox.check"),
}).check(
  Schema.makeFilter(
    (result) =>
      hasStrictFifoSequences(result.deliveries) &&
      result.deliveries.every((delivery) =>
        deliveryMatchesMailbox(delivery, result.mailbox),
      ),
    { expected: "pending Session deliveries matching their mailbox" },
  ),
);

export const sessionMessageSendResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  deliveryId: protocolIdentifierEffectSchema,
  mailboxId: protocolIdentifierEffectSchema,
  message: sessionMessageEffectSchema,
  method: Schema.Literal("session.message.send"),
  receipt: commandReceiptEffectSchema,
  sequence: revisionEffectSchema,
}).check(
  Schema.makeFilter(
    (result) =>
      result.receipt.method === result.method &&
      result.receipt.target.type === "session-mailbox" &&
      result.receipt.target.id === result.mailboxId,
    { expected: "a Session send receipt matching its mailbox" },
  ),
);

export const sessionInboxAckResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  deliveryRecord: acknowledgedSessionDeliveryEffectSchema,
  mailboxId: protocolIdentifierEffectSchema,
  mailboxRevision: revisionEffectSchema,
  method: Schema.Literal("session.inbox.ack"),
  receipt: commandReceiptEffectSchema,
}).check(
  Schema.makeFilter(
    (result) =>
      result.deliveryRecord.mailboxId === result.mailboxId &&
      result.receipt.aggregateRevision === result.mailboxRevision &&
      result.receipt.method === result.method &&
      result.receipt.target.type === "session-mailbox" &&
      result.receipt.target.id === result.mailboxId,
    { expected: "an acknowledged Session delivery matching its receipt" },
  ),
);

export const sessionCreateResultEffectSchema = Schema.Struct({
  delivery: Schema.Literals(["new", "duplicate"]),
  method: Schema.Literal("session.create"),
  receipt: commandReceiptEffectSchema,
  session: sessionEffectSchema,
});

/** What a fork will do: the Session revision and turn it starts from, the commit a coding Session's worktree starts at, and the path that carries the context over. */
export const sessionForkPreviewResultEffectSchema = Schema.Struct({
  ...sessionForkConfirmation,
  method: Schema.Literal("session.fork.preview"),
  path: Schema.Literal("context-handoff"),
});

/** The new Session under its create receipt, and `handoff`, the text of its first turn. */
const sessionSuccessorEffectFields = {
  delivery: Schema.Literals(["new", "duplicate"]),
  handoff: Schema.String,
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

export const sessionListResultEffectSchema = Schema.Struct({
  attention: Schema.optional(
    Schema.Array(sessionListAttentionEffectSchema).check(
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
      const flagged = (value.attention ?? []).map((item) => item.sessionId);
      return (
        new Set(flagged).size === flagged.length &&
        flagged.every((id) => listed.has(id))
      );
    },
    { expected: "attention only for listed Sessions, once each" },
  ),
);

/**
 * A child on another Node, as the Node that holds its parent records it
 * (D-SPAWN, D-236). The client that created the child links it; a cancel its
 * Node did not answer by the fleet ask deadline marks it `orphaned`, never
 * stopped; a client that reached its Node again reconciles it, recording the
 * state that Node reported. `observedState` is always a state the child's own
 * Node reported.
 */
export const sessionRemoteChildEffectSchema = Schema.Struct({
  linkedAt: recordedAtEffectSchema,
  node: remoteNodeNameEffectSchema,
  observedState: Schema.optional(sessionStateEffectSchema),
  orphanedAt: Schema.optional(recordedAtEffectSchema),
  sessionId: protocolIdentifierEffectSchema,
  state: Schema.Literals(["linked", "orphaned"]),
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

/** `remoteChildren`: the parent's children on other Nodes this Node recorded, oldest link first; absent when there are none. */
export const sessionShowResultEffectSchema = Schema.Struct({
  method: Schema.Literal("session.show"),
  remoteChildren: Schema.optional(
    Schema.Array(sessionRemoteChildEffectSchema).check(
      Schema.isBetweenLength(1, MAX_REMOTE_CHILDREN),
    ),
  ),
  session: sessionEffectSchema,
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
    method: Schema.Literal("session.pin"),
    parameters: sessionPinParametersEffectSchema,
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
  sessionPinResultEffectSchema,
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
} from "./worktree-effect-schema.js";
