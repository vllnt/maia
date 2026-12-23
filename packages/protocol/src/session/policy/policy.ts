import { EXECUTOR_IDS } from "../../executor/index.js";
import {
  SESSION_ROLE_OPERATIONS,
  type SessionRole,
} from "../../session-guard/index.js";
import * as FieldLimits from "../fields/index.js";

export {
  MAX_SESSION_INBOX_CHECK_LIMIT,
  MAX_SESSION_MESSAGE_BODY_BYTES,
  MAX_SESSION_MESSAGE_SUBJECT_BYTES,
} from "../mailbox/index.js";
export const MAX_SESSION_MAILBOX_DELIVERIES = 256;
export const MAX_SESSION_MAILBOX_CONTENT_BYTES = 1024 * 1024;
export const DEFAULT_SESSION_INBOX_CHECK_LIMIT = 8;
/** The page size of a Session list that does not ask for one. */
export const DEFAULT_SESSION_LIST_PAGE_SIZE = 20;
export const MAX_SESSION_INBOX_CHECK_RESULT_BYTES = 64 * 1024;
export const MAX_SESSION_OBSERVE_IDS = 32;
export const MAX_SESSION_OBSERVE_ITEMS = 64;
export const DEFAULT_SESSION_STALL_AFTER_SECONDS = 180;
export const MIN_SESSION_STALL_AFTER_SECONDS = 10;
export const MAX_SESSION_STALL_AFTER_SECONDS = 86_400;
/** A caller-written archive summary, in UTF-8 bytes. */
export const MAX_SESSION_ARCHIVE_SUMMARY_BYTES = 2048;
/** A transcript path an archive records, in UTF-8 bytes. */
export const MAX_SESSION_TRANSCRIPT_PATH_BYTES = 4096;
/** `session.list` `settled`: an idle Session counts as settled after this long, by default. */
export const DEFAULT_SESSION_SETTLED_IDLE_SECONDS = 86_400;
export const MAX_SESSION_SETTLED_IDLE_SECONDS = 2_592_000;
export const MAX_SESSION_BASE_REF_BYTES = 255;
export const MAX_SESSION_DIFF_FILES = 256;
export const MAX_SESSION_DIFF_PATCH_BYTES = 48 * 1024;
export const MAX_SESSION_DIFF_PATH_BYTES = 4096;
/** A Session's start directory, in UTF-8 bytes. */
export const MAX_SESSION_START_DIRECTORY_BYTES = 4096;
/** A Session title's length in UTF-16 code units. */
export const MAX_SESSION_TITLE_LENGTH = FieldLimits.MAX_SESSION_TITLE_LENGTH;
/** The most labels one Session carries. */
export const MAX_SESSION_LABELS = FieldLimits.MAX_SESSION_LABELS;
/** A Session label key's length: a lower-case name. */
export const MAX_SESSION_LABEL_KEY_LENGTH =
  FieldLimits.MAX_SESSION_LABEL_KEY_LENGTH;
/** A Session label value's length in printable ASCII characters. */
export const MAX_SESSION_LABEL_VALUE_LENGTH =
  FieldLimits.MAX_SESSION_LABEL_VALUE_LENGTH;

/**
 * Why an orchestrator should look at a Session now, most urgent first; a
 * Session that needs nothing carries no attention value.
 */
export const SESSION_ATTENTION_VALUES = [
  "failed",
  "approval_pending",
  "question",
  "turn_failed",
  "stalled",
  "settled_unreviewed",
] as const;

/**
 * What a Linux Node's host lacks for a vendor executor's own sandbox.
 * `session.create` refuses with one of them before it records anything:
 * Codex needs bubblewrap and user namespaces at any access, and a coding
 * Claude Code Session needs bubblewrap, socat and nested user namespaces with
 * capabilities. A sandboxed Codex Session also needs the Node's read denials
 * outside `/tmp`, which Codex's sandbox hides before it mounts them. The owner
 * applies the fix; Maia never changes the host.
 */
export const EXECUTOR_HOST_ERROR_CODES = {
  bubblewrap: "host_bubblewrap_missing",
  readDenials: "host_read_denial_in_tmp",
  socat: "host_socat_missing",
  userNamespaces: "host_user_namespaces_restricted",
} as const;

/**
 * A Node refuses to create, start or resume a host-authority Session
 * ([D-198](https://maia-os.vllnt.com/en/docs/decisions#d-198)) while its owner has not
 * enabled the mode; the Node's own setting, never the caller's, decides.
 */
export const HOST_AUTHORITY_DISABLED_ERROR_CODE =
  "host_authority_disabled" as const;

/**
 * A Node refuses to create a top-level orchestrator Session while another
 * one of the same Project and `owner` label is not archived
 * ([D-201](https://maia-os.vllnt.com/en/docs/decisions#d-201)). The refusal names the
 * existing Session; the caller reattaches to it or resumes it instead.
 */
export const MANAGER_EXISTS_ERROR_CODE = "manager_exists" as const;

/**
 * A send resumes a Session that does not run, and refuses when it
 * cannot: `archived` (unarchive it) or `harness` (enable it on this Node).
 */
export const SESSION_RESUME_REFUSED_ERROR_CODES = {
  archived: "session_archived",
  harness: "session_harness_unavailable",
} as const;

/**
 * `session.defaults.show` refuses a stale default (UXF-8-r1): the person's
 * last-used account in the Project no longer exists or no longer takes
 * Sessions. The refusal names the account; the Node never picks another one
 * in its place.
 */
export const SESSION_DEFAULT_STALE_ERROR_CODE =
  "session_default_stale" as const;

/**
 * The permission modes a host-authority Session passes through to its vendor
 * CLI unchanged: Claude Code's `--permission-mode` and Codex's approval
 * policy. Maia never maps one kind's value to another's. Codex 0.163's
 * app-server rejects `on-failure` (observed), so the list omits it.
 */
export const SESSION_PERMISSION_MODES = {
  [EXECUTOR_IDS.claudeCode]: [
    "default",
    "acceptEdits",
    "plan",
    "dontAsk",
    "bypassPermissions",
  ],
  [EXECUTOR_IDS.codex]: ["untrusted", "on-request", "never"],
} as const;

type SessionPermissionMode =
  (typeof SESSION_PERMISSION_MODES)[keyof typeof SESSION_PERMISSION_MODES][number];

/**
 * Permission modes grouped by how little they ask a person: the first group
 * asks for the most, the last for the least. A delegated child's mode may not
 * rank above its parent's, even when the two run on different executors. Maia
 * ranks a vendor mode to compare it and never translates one kind's value into
 * another's. A mode whose vendor behavior is ambiguous takes the higher tier,
 * so the comparison errs toward a refusal. The tiers are Maia's own reading,
 * not an observation of either CLI.
 */
export const SESSION_PERMISSION_TIERS: readonly (readonly SessionPermissionMode[])[] =
  [
    ["plan"],
    ["default", "untrusted"],
    ["acceptEdits", "on-request"],
    ["dontAsk", "never"],
    ["bypassPermissions"],
  ];

const HIGHEST_PERMISSION_TIER = SESSION_PERMISSION_TIERS.length - 1;

const permissionTier = (mode: SessionPermissionMode): number =>
  SESSION_PERMISSION_TIERS.findIndex((modes) => modes.includes(mode));

/**
 * What a Session holds beyond the Maia sandbox: host authority, the
 * permission mode it passes to its vendor CLI and the role whose operations
 * its credential reaches. A grant that names no role is a principal's.
 */
export type SessionGrant = {
  readonly hostAuthority: boolean;
  readonly permission?: SessionPermissionMode;
  readonly role?: SessionRole;
};

const ROLE_OPERATIONS: ReadonlyMap<string, readonly string[]> = new Map(
  Object.entries(SESSION_ROLE_OPERATIONS),
);

/**
 * Whether a child's role reaches no operation its parent's role lacks. A
 * parent that names no role bounds none; under a parent that names one, a
 * child role missing from the table fails closed.
 */
const roleWithin = (child?: string, parent?: string): boolean => {
  if (parent === undefined) return true;
  const ceiling = ROLE_OPERATIONS.get(parent);
  const asked = child === undefined ? undefined : ROLE_OPERATIONS.get(child);
  if (ceiling === undefined || asked === undefined) return false;
  return asked.every((operation) => ceiling.includes(operation));
};

/**
 * Whether a child's grant stays inside its parent's (D-363), the one check
 * every child-creation path asks. The child's role reaches no operation the
 * parent's lacks. A sandboxed child is inside any parent's host authority. A
 * host-authority child needs a parent with host authority, and a mode ranked
 * no higher than the parent's. A mode left unnamed is the vendor default,
 * which Maia does not rank: in a child it counts as the highest tier, and as
 * the lowest in the parent that bounds it.
 */
export const sessionGrantWithin = (
  child: SessionGrant,
  parent: SessionGrant,
): boolean => {
  if (!roleWithin(child.role, parent.role)) return false;
  if (!child.hostAuthority) return true;
  if (!parent.hostAuthority) return false;
  const ceiling =
    parent.permission === undefined ? 0 : permissionTier(parent.permission);
  const asked =
    child.permission === undefined
      ? HIGHEST_PERMISSION_TIER
      : permissionTier(child.permission);
  return asked <= ceiling;
};

/**
 * A Node refuses to spawn a child whose grant is wider than its parent's
 * ([D-236](https://maia-os.vllnt.com/en/docs/decisions#d-236)): see `sessionGrantWithin`.
 */
export const SESSION_SPAWN_WIDER_ERROR_CODE = "session_spawn_wider" as const;

/**
 * A Session messages the Sessions of its own Project alone: a recipient in
 * another Project refuses the message.
 */
export const SESSION_MESSAGE_CROSS_PROJECT_ERROR_CODE =
  "session_message_cross_project" as const;

/**
 * Whether a goal budget a parent sets on its child stays inside the turns the
 * parent has left (D-363). A parent without a budget bounds none. Under a
 * parent with one, a child without a budget is wider than any finite one, and
 * a parent with 0 turns left admits no child budget.
 */
export const goalBudgetWithin = (
  childLimit?: number,
  parentRemaining?: number,
): boolean =>
  parentRemaining === undefined ||
  (childLimit !== undefined && childLimit <= parentRemaining);

/**
 * The caps a Node holds every spawned child to (CAP, D-320), counted across
 * Nodes: `depth` spawns below the root Session of a tree, `fanOut` children
 * of one parent in any state, and `concurrency` children of one parent that
 * have not ended. No decision names a concurrency number; 4 is the stated
 * default.
 */
export const DEFAULT_SESSION_SPAWN_CAPS = {
  concurrency: 4,
  depth: 3,
  fanOut: 8,
} as const;

/**
 * Node-scoped descendant caps for one root Session's tree on this Node,
 * excluding the root itself. They bound geometric fan-out across generations
 * while preserving multi-lead coordinator trees on one Node; they do not count
 * descendants held on other Nodes.
 */
export const DEFAULT_MAX_SESSION_TREE_DESCENDANTS = 64;
export const DEFAULT_MAX_SESSION_TREE_LIVE_DESCENDANTS = 32;

/** Inclusive bounds of each cap; a Node never accepts a cap outside them. */
export const SESSION_SPAWN_CAP_BOUNDS = {
  concurrency: { maximum: 64, minimum: 1 },
  depth: { maximum: 8, minimum: 1 },
  fanOut: { maximum: 64, minimum: 1 },
} as const;

/** Each cap refuses the next child with its own code, so the error names the cap. */
export const SESSION_SPAWN_CAP_ERROR_CODES = {
  concurrency: "spawn_concurrency_exceeded",
  depth: "spawn_depth_exceeded",
  fanOut: "spawn_fan_out_exceeded",
} as const;

/** The deepest a carried parent depth may claim and the most children a carried count may claim: past either, a cap refuses anyway. */
export const MAX_SESSION_SPAWN_DEPTH = 64;
export const MAX_SESSION_SPAWN_CHILD_COUNT = 100_000;

/** The receipt target of a caps change: the Node's one caps stream, which a request names by method alone. */
export const SESSION_SPAWN_CAPS_TARGET = {
  id: "node",
  type: "session-spawn-caps",
} as const;

/**
 * The receipt target of a child supervision record (D-SPAWN, D-236): the
 * child on another Node, named by its id, on the Node that holds its parent.
 */
export const SESSION_CHILD_TARGET_TYPE = "session-child" as const;

/**
 * The parent's Node marks a child on another Node orphaned when that Node gave
 * no reply to a cancel by the fleet ask deadline, and never assumes it
 * stopped. The child takes no resume on its parent's behalf until a client
 * reaches its Node and reconciles it.
 */
export const SESSION_CHILD_ORPHANED_ERROR_CODE =
  "session_child_orphaned" as const;

/**
 * The effort levels each vendor CLI documents for an executor Session: Claude
 * Code 2.1.309 (`--effort`) and the Codex 0.163.0 model catalog (the union of
 * its models' `reasoning` levels; a model may support fewer). Maia passes a
 * level through unchanged or rejects it, and never maps one kind's level to
 * another's.
 */
export const SESSION_EFFORT_LEVELS = {
  [EXECUTOR_IDS.claudeCode]: ["low", "medium", "high", "xhigh", "max"],
  [EXECUTOR_IDS.codex]: ["low", "medium", "high", "xhigh", "max", "ultra"],
} as const;

/**
 * How each vendor CLI takes the model a Session names: `launch-flag` on its
 * worker's command line, `config-option` as an ACP session configuration
 * option. Maia checks a model id's shape and the vendor CLI decides whether
 * it serves it. A kind without an entry takes a model from a gateway
 * Connection alone.
 */
export const SESSION_MODEL_PASSING: Readonly<
  Record<string, "config-option" | "launch-flag">
> = {
  [EXECUTOR_IDS.claudeCode]: "launch-flag",
  [EXECUTOR_IDS.codex]: "launch-flag",
};

/** Whether a Session of this executor kind may name its own model. */
export const sessionAcceptsModel = (kind: string): boolean =>
  Object.hasOwn(SESSION_MODEL_PASSING, kind);

/**
 * The executor kinds whose running Session takes a new model and effort at
 * its next turn, coding Sessions included: Claude Code through the Agent
 * SDK's `setModel` and `applyFlagSettings`, Codex through `turn/start`'s
 * `model` and `effort`. Any other kind changes them by a switch to a new
 * Session.
 */
export const SESSION_SETTINGS_IN_PLACE: readonly string[] = [
  EXECUTOR_IDS.claudeCode,
  EXECUTOR_IDS.codex,
];

/** Whether `session.settings.set` may change this executor kind's Session. */
export const sessionSettingsChangeInPlace = (kind: string): boolean =>
  SESSION_SETTINGS_IN_PLACE.includes(kind);

const levelsOf = (
  table: Readonly<Record<string, readonly string[]>>,
  kind: string,
): readonly string[] => (Object.hasOwn(table, kind) ? (table[kind] ?? []) : []);

/** The effort levels of an executor kind; a registered id without a vendor CLI table defines none. */
export const sessionEffortLevels = (kind: string): readonly string[] =>
  levelsOf(SESSION_EFFORT_LEVELS, kind);

/** The permission modes of an executor kind; a registered id without a vendor CLI table defines none. */
export const sessionPermissionModes = (kind: string): readonly string[] =>
  levelsOf(SESSION_PERMISSION_MODES, kind);

/**
 * The longest one `session.wait` holds a request, the same bound as a turn
 * wait: one call stays inside the SDK's 5-second request deadline. The caller
 * repeats the wait to wait longer.
 */
export const MAX_SESSION_WAIT_MILLISECONDS = 4000;

/** The most states one `session.wait` names: one per Session state. */
export const MAX_SESSION_WAIT_STATES = 9;
