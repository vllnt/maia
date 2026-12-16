import type { LocalNodeRequestMethod } from "../local-node/node-api/index.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  approvalGrantsEffectSchema,
  COORDINATOR_APPROVAL_GRANTS as coordinatorGrants,
  DEFAULT_APPROVAL_GRANTS as defaultApprovalGrants,
  DEFAULT_BROWSER_NETWORK as defaultBrowserNetwork,
  DEFAULT_SESSION_GUARD_LIMITS as defaultLimits,
  projectGuardConfirmParametersEffectSchema,
  projectGuardEffectSchema,
  projectGuardPreviewParametersEffectSchema,
  projectGuardShowParametersEffectSchema,
  SESSION_GUARD_BOUNDS as bounds,
  SESSION_GUARD_SCHEMA_VERSION as schemaVersion,
  SESSION_ROLES as roles,
  sessionGuardLimitsEffectSchema,
  sessionRoleEffectSchema,
} from "./request-effect-schema.js";
import {
  PROJECT_GUARD_AGGREGATE_TYPE as aggregateType,
  projectGuardConfirmResultEffectSchema,
  projectGuardPreviewResultEffectSchema,
  projectGuardShowResultEffectSchema,
} from "./result-effect-schema.js";

export const sessionRoleSchema = makeEffectRuntimeSchema(
  sessionRoleEffectSchema,
);
export type SessionRole = InferRuntimeSchema<typeof sessionRoleSchema>;
export const approvalGrantsSchema = makeEffectRuntimeSchema(
  approvalGrantsEffectSchema,
);
export type ApprovalGrants = InferRuntimeSchema<typeof approvalGrantsSchema>;
export const sessionGuardLimitsSchema = makeEffectRuntimeSchema(
  sessionGuardLimitsEffectSchema,
);
export type SessionGuardLimits = InferRuntimeSchema<
  typeof sessionGuardLimitsSchema
>;
export const projectGuardSchema = makeEffectRuntimeSchema(
  projectGuardEffectSchema,
);
export type ProjectGuard = InferRuntimeSchema<typeof projectGuardSchema>;
export const projectGuardShowParametersSchema = makeEffectRuntimeSchema(
  projectGuardShowParametersEffectSchema,
);
export type ProjectGuardShowParameters = InferRuntimeSchema<
  typeof projectGuardShowParametersSchema
>;
export const projectGuardPreviewParametersSchema = makeEffectRuntimeSchema(
  projectGuardPreviewParametersEffectSchema,
);
export type ProjectGuardPreviewParameters = InferRuntimeSchema<
  typeof projectGuardPreviewParametersSchema
>;
export const projectGuardConfirmParametersSchema = makeEffectRuntimeSchema(
  projectGuardConfirmParametersEffectSchema,
);
export type ProjectGuardConfirmParameters = InferRuntimeSchema<
  typeof projectGuardConfirmParametersSchema
>;
export const projectGuardShowResultSchema = makeEffectRuntimeSchema(
  projectGuardShowResultEffectSchema,
);
export type ProjectGuardShowResult = InferRuntimeSchema<
  typeof projectGuardShowResultSchema
>;
export const projectGuardPreviewResultSchema = makeEffectRuntimeSchema(
  projectGuardPreviewResultEffectSchema,
);
export type ProjectGuardPreviewResult = InferRuntimeSchema<
  typeof projectGuardPreviewResultSchema
>;
export const projectGuardConfirmResultSchema = makeEffectRuntimeSchema(
  projectGuardConfirmResultEffectSchema,
);
export type ProjectGuardConfirmResult = InferRuntimeSchema<
  typeof projectGuardConfirmResultSchema
>;

// Keep public declarations independent of the private Effect schema module.
export const SESSION_GUARD_SCHEMA_VERSION: "maia.session-guard/v1" =
  schemaVersion;
export const PROJECT_GUARD_AGGREGATE_TYPE: "project_guard" = aggregateType;
export const SESSION_ROLES: readonly SessionRole[] = roles;
export const COORDINATOR_APPROVAL_GRANTS: readonly ApprovalGrants["coordinator"][] =
  coordinatorGrants;
export const DEFAULT_APPROVAL_GRANTS: ApprovalGrants = defaultApprovalGrants;
/** A Project that never set its guard lets its Session browsers reach public addresses alone. */
export const DEFAULT_BROWSER_NETWORK: ProjectGuard["browserNetwork"] =
  defaultBrowserNetwork;
export const DEFAULT_SESSION_GUARD_LIMITS: SessionGuardLimits = defaultLimits;
export const SESSION_GUARD_BOUNDS: Readonly<
  Record<
    keyof SessionGuardLimits,
    { readonly maximum: number; readonly minimum: number }
  >
> = bounds;

/**
 * Each guard trips with its own code, so the error names the limit: depth
 * of a new child, live children of its parent, messages a Session sends per
 * minute and leases a Session holds.
 */
export const SESSION_GUARD_ERROR_CODES = {
  maxDepth: "guard_depth_exceeded",
  maxLeasesPerSession: "guard_leases_per_session_exceeded",
  maxLiveChildren: "guard_live_children_exceeded",
  maxMessagesPerMinute: "guard_messages_per_minute_exceeded",
} as const satisfies Record<keyof SessionGuardLimits, string>;
export type SessionGuardErrorCode =
  (typeof SESSION_GUARD_ERROR_CODES)[keyof SessionGuardLimits];

/** A Session credential asked for an operation its role does not allow. */
export const SESSION_ROLE_DENIED_ERROR_CODE = "role_denied" as const;

const workerOperations = [
  "board.message.post",
  "board.message.reply",
  "board.path.read",
  "board.task.claim",
  "board.task.complete",
  "board.task.create",
  "board.task.fail",
  "board.task.list",
  "board.task.release",
  "board.task.renew",
  "board.task.show",
  "board.thread.show",
  "browser.act",
  "browser.close",
  "browser.navigate",
  "browser.open",
  "browser.preview.start",
  "browser.preview.stop",
  "browser.screenshot",
  "browser.snapshot",
  "context.show",
  "goal.list",
  "inbox.post",
  "node.status",
  "port.lease.acquire",
  "port.lease.list",
  "port.lease.release",
  "port.lease.renew",
  "pr.checks.log.read",
  "pr.checks.rerun.preview",
  "pr.link",
  "pr.merge.preview",
  "pr.status",
  "pr.unlink",
  "project.knowledge.search",
  "project.page.history",
  "project.page.list",
  "project.page.patch",
  "project.page.restore",
  "project.page.show",
  "routine.list",
  "routine.runs",
  "routine.show",
  "secret.http",
  "secret.reference",
  "secret.request",
  "session.background.list",
  "session.background.mark",
  "session.fork.preview",
  "session.git.ship.preview",
  "session.inbox.ack",
  "session.inbox.check",
  "session.list",
  "session.message.send",
  "session.search",
  "session.switch.preview",
  "session.tools.show",
  "trigger.cancel",
  "trigger.create",
  "trigger.list",
  "trigger.show",
  "turn.show",
] as const satisfies readonly LocalNodeRequestMethod[];

/**
 * The operations a Session-bound credential reaches, per role; the Node
 * scopes each to the Session itself (its own leases and mailbox, its own
 * Project's guards, Session list, knowledge search, Pages and routines, messages, secret
 * requests by name, must-read texts for its person, the board's tasks and threads in its own Workspace, and
 * fork and switch proposals a person confirms, for itself or a child, ship
 * proposals of its own worktree and merge proposals a person confirms, the
 * turns of its own children, which wake it, and the triggers it arms
 * on itself, beside a read of its own Project's) and, for an orchestrator, to its own child Sessions (D-151): it
 * creates, starts, steers, shows and stops those, stops one of their background jobs, reads their turns, lists,
 * cancels and promotes their queued messages and edits the ones it queued, and
 * sets, marks and moves their goals (D-334), and no other Session. It also lists and shows its children's approvals and answers
 * their questions, never an approval or a denial (D-186). Everything else is
 * `role_denied`.
 */
export const SESSION_ROLE_OPERATIONS: Readonly<
  Record<SessionRole, readonly LocalNodeRequestMethod[]>
> = Object.freeze({
  orchestrator: Object.freeze([
    ...workerOperations,
    "approval.list",
    "approval.respond",
    "approval.show",
    "goal.clear",
    "goal.mark",
    "goal.set",
    "goal.show",
    "goal.transition",
    "goal.update",
    "project.guard.show",
    "project.page.archive",
    "project.page.create",
    "project.page.move",
    "session.background.cancel.confirm",
    "session.background.cancel.preview",
    "session.create",
    "session.show",
    "session.start",
    "session.stop",
    "turn.cancel",
    "turn.queue.edit",
    "turn.queue.list",
    "turn.queue.promote",
    "turn.send",
  ] as const satisfies readonly LocalNodeRequestMethod[]),
  worker: Object.freeze(workerOperations),
});

/**
 * The launch environment of a vendor executor Session carries its own
 * credential and the Node's exact loopback origin, never the operator's
 * bearer or the runtime directory.
 */
export const SESSION_CREDENTIAL_VARIABLE = "MAIA_SESSION_CREDENTIAL" as const;
export const SESSION_NODE_ORIGIN_VARIABLE = "MAIA_NODE_ORIGIN" as const;
