/**
 * The executor ids. This file and the Node's executor registry spell them;
 * every other module imports one of these names, so the harness-literal lint
 * (docs/effect.md#harness-literals) stays at zero.
 */
export const EXECUTOR_IDS = {
  claudeCode: "claude-code",
  codex: "codex-cli",
  maiaAgent: "maia-agent",
  pi: "pi",
} as const;

/** The vendor CLIs Maia launches as executors. */
export const VENDOR_EXECUTOR_IDS = [
  EXECUTOR_IDS.claudeCode,
  EXECUTOR_IDS.codex,
] as const;

export type VendorExecutorId = (typeof VENDOR_EXECUTOR_IDS)[number];

/** The harnesses `session.spawn` runs through the Pi runtime, not an executor adapter. */
export const SESSION_SPAWN_HARNESSES = [
  EXECUTOR_IDS.maiaAgent,
  EXECUTOR_IDS.pi,
] as const;

export const MAX_SESSION_MAILBOX_DELIVERIES = 256;
export const MAX_SESSION_MESSAGE_BODY_BYTES = 4096;
export const MAX_SESSION_MESSAGE_SUBJECT_BYTES = 128;
export const MAX_SESSION_MAILBOX_CONTENT_BYTES = 1024 * 1024;
export const DEFAULT_SESSION_INBOX_CHECK_LIMIT = 8;
/** The page size of a Session list that does not ask for one. */
export const DEFAULT_SESSION_LIST_PAGE_SIZE = 20;
export const MAX_SESSION_INBOX_CHECK_LIMIT = 16;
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
export const MAX_SESSION_TITLE_LENGTH = 80;
/** The most labels one Session carries. */
export const MAX_SESSION_LABELS = 8;
/** A Session label key's length: a lower-case name. */
export const MAX_SESSION_LABEL_KEY_LENGTH = 32;
/** A Session label value's length in printable ASCII characters. */
export const MAX_SESSION_LABEL_VALUE_LENGTH = 64;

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
 * capabilities. The owner applies the fix; Maia never changes the host.
 */
export const EXECUTOR_HOST_ERROR_CODES = {
  bubblewrap: "host_bubblewrap_missing",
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
