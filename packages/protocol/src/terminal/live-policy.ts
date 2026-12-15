export const MAX_LIVE_TERMINALS = 16;
export const MIN_TERMINAL_COLUMNS = 2;
export const MAX_TERMINAL_COLUMNS = 500;
export const MIN_TERMINAL_ROWS = 2;
export const MAX_TERMINAL_ROWS = 300;

export const MAX_TERMINAL_INPUT_CHUNK_BYTES = 32 * 1024;
export const MAX_TERMINAL_OUTPUT_CHUNK_BYTES = 32 * 1024;
export const MAX_TERMINAL_INPUT_SEQUENCE = 2_147_483_647;
export const MAX_TERMINAL_MUTATION_SEQUENCE = 2_147_483_647;
export const MAX_TERMINAL_NATIVE_OPERATION_SEQUENCE = 2_147_483_647;
export const MAX_TERMINAL_GENERATION = 65_535;

/**
 * The longest reason a Terminal keeps for a launch or helper failure, in
 * characters: enough for the host's own words, never a whole log.
 */
export const MAX_TERMINAL_FAILURE_MESSAGE_LENGTH = 512;

/**
 * A program that runs in place of the login shell: a name the Node's Terminal
 * policy lists, and argv items that no shell parses. At most 32 KiB in all,
 * half the Node's 64 KiB launch argument budget.
 */
export const MAX_TERMINAL_PROGRAM_ARGUMENTS = 32;
export const MAX_TERMINAL_PROGRAM_ARGUMENT_BYTES = 1024;
/** The Node refuses a login shell or program its Terminal policy does not list. */
export const TERMINAL_PROGRAM_NOT_ADMITTED_ERROR_CODE =
  "terminal_program_not_admitted" as const;

/**
 * Durable same-generation edges admitted by the public decoder. The node's
 * XState machine consumes this same policy; this table is not a second reducer.
 */
export const LIVE_TERMINAL_STATE_CHANGED_EDGES = [
  ["creating", "running"],
  ["creating", "disconnected"],
  ["running", "closing"],
  ["running", "exited"],
  ["running", "disconnected"],
  ["closing", "exited"],
  ["closing", "disconnected"],
  ["restarting", "disconnected"],
] as const;
export const LIVE_TERMINAL_CREATE_FAILURE_CLEANUP_POLICY = {
  from: "creating",
  previousCleanup: "pending",
  resultingCleanup: "known_identity_members_complete",
  to: "exited",
} as const;
export const LIVE_TERMINAL_RESTART_POLICY = {
  generationOutcomeUnknown: {
    from: "restarting",
    previousCleanup: "known_identity_members_complete",
    resultingCleanup: "unknown",
    to: "disconnected",
  },
  generationStarted: {
    from: "restarting",
    previousCleanup: "known_identity_members_complete",
    resultingCleanup: "pending",
    to: "running",
  },
  stateChanged: [
    {
      from: "running",
      previousCleanup: "pending",
      resultingCleanup: "pending",
      to: "restarting",
    },
    {
      from: "exited",
      previousCleanup: "known_identity_members_complete",
      resultingCleanup: "known_identity_members_complete",
      to: "restarting",
    },
  ],
} as const;

export const MIN_TERMINAL_CONTROLLER_LEASE_MS = 1000;
export const MAX_TERMINAL_CONTROLLER_LEASE_MS = 30_000;
export const TERMINAL_CONTROLLER_REQUEST_EXPIRY_MS = 30_000;
export const MAX_TERMINAL_CONTROLLER_REQUESTS_PER_TERMINAL = 8;
export const MAX_TERMINAL_CONTROLLER_REQUESTS_GLOBAL = 64;

export const MAX_TERMINAL_OBSERVERS_PER_TERMINAL = 8;
export const MAX_TERMINAL_OBSERVERS_GLOBAL = 64;
export const MAX_TERMINAL_ACTIVE_LONG_POLLS_GLOBAL = 32;
export const MAX_TERMINAL_OBSERVER_CHECK_EVENTS = 64;
export const MAX_TERMINAL_OBSERVER_QUEUE_ITEMS = 128;
export const MAX_TERMINAL_OBSERVER_QUEUE_BYTES = 2 * 1024 * 1024;
export const MAX_TERMINAL_OBSERVER_WAIT_MS = 30_000;
export const MIN_TERMINAL_OBSERVER_LEASE_MS = 1000;
export const MAX_TERMINAL_OBSERVER_LEASE_MS = 30_000;
export const TERMINAL_OBSERVER_ORPHAN_RECLAIM_MS = 30_000;

export const MAX_TERMINAL_SCROLLBACK_BYTES = 8 * 1024 * 1024;
export const MAX_TERMINAL_SCROLLBACK_LINES = 50_000;
export const MAX_TERMINAL_SNAPSHOT_CHUNKS = 256;
export const MAX_TERMINAL_DURABLE_SCROLLBACK_BYTES_GLOBAL = 128 * 1024 * 1024;
export const MAX_RETAINED_INACTIVE_TERMINALS = 64;
export const TERMINAL_HISTORY_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_TERMINAL_OBSERVER_CHECK_RESPONSE_BYTES = 512 * 1024;
export const MAX_TERMINAL_SNAPSHOT_RESPONSE_BYTES = 512 * 1024;
export const MAX_TERMINAL_RESPONSE_BYTES = 768 * 1024;

export const MAX_TERMINAL_LAUNCH_CONCURRENCY = 2;
export const MAX_TERMINAL_OUTPUT_WRITERS_PER_TERMINAL = 1;
export const MAX_TERMINAL_MUTATION_WAIT_MS = 5000;
export const MAX_TERMINAL_CLOSE_WAIT_MS = 5000;

export const TERMINAL_CONTROLLER_FAIRNESS = "fifo" as const;
export const TERMINAL_OBSERVER_RENEWAL = "successful_check_renews" as const;
export const TERMINAL_REVOCATION_POLICY_REVISION =
  "adr-009-local-user-interactive-terminal/v1" as const;
