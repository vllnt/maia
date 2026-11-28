import { FIXTURE_AT } from "./session-fixtures";

/** The execution capability every live terminal record carries. */
const CAPABILITY = {
  assumption: "cooperative_unsandboxed_local_user_code_may_include_automation",
  hardContainment: false,
  limits: {
    cpuTime: "unavailable",
    memory: "unavailable",
    processCount: "unavailable",
    survivorCleanup: "unavailable",
    wallTime: "cooperative",
  },
  measurementSources: { host: "process_host", knownMembers: "linux_cgroup" },
  releaseQualified: false,
  revocationPolicyRevision: "adr-009-local-user-interactive-terminal/v1",
  sourceCandidate: true,
  tier: "local_user_interactive_terminal",
} as const;

/** A running terminal as `terminal.list` and `terminal.show` answer it, with the fields a test sets on top. */
export const terminalOf = (id = "terminal_one", fields: object = {}) => ({
  capability: CAPABILITY,
  chunkHead: "0",
  cleanup: { semantic: "known_identity_members", state: "pending" },
  createdAt: FIXTURE_AT,
  eventHead: "1",
  generation: 1,
  id,
  mutationHead: "1",
  projectId: "project_one",
  revision: "3",
  schemaVersion: "maia.terminal-session/v1alpha1",
  state: "running",
  updatedAt: FIXTURE_AT,
  viewport: { columns: 120, rows: 32 },
  workspaceId: "workspace_one",
  workspaceRevision: "1",
  ...fields,
});

/** One output chunk as `terminal.read` answers it. */
export const chunkOf = (cursor: string, text: string) => ({
  bytesBase64: btoa(text),
  capability: CAPABILITY,
  cursor,
  generation: 1,
  recordedAt: FIXTURE_AT,
  schemaVersion: "maia.terminal-observer-event/v1alpha1",
  terminalId: "terminal_one",
});

/** The receipt of one terminal mutation, at the terminal revision it left. */
export const terminalReceiptOf = (
  operation: "controller.acquire" | "controller.release" | "controller.request",
  terminalRevision: string,
  mutationSequence: number,
) => ({
  actorId: "actor_local_user",
  capability: CAPABILITY,
  commandId: `command_${String(mutationSequence)}`,
  delivery: "new",
  method: `terminal.${operation}`,
  mutationSequence,
  nativeAcknowledgement: { fact: "not_applicable" },
  operation,
  receiptId: `receipt_${String(mutationSequence)}`,
  recordedAt: FIXTURE_AT,
  schemaVersion: "maia.terminal-mutation/v1alpha1",
  terminalGeneration: 1,
  terminalId: "terminal_one",
  terminalRevision,
});

/** A controller request the Node made ready at once: nobody else holds the terminal. */
export const readyRequestOf = () => ({
  capability: CAPABILITY,
  expiresAt: FIXTURE_AT,
  id: "controller_request_one",
  requestedAt: FIXTURE_AT,
  state: "ready",
  terminalGeneration: 1,
  terminalId: "terminal_one",
});

/** The lease the Node grants when the page takes the controls, or the one a release leaves. */
export const leaseOf = (state: "active" | "released" = "active") => ({
  capability: CAPABILITY,
  epoch: "1",
  expiresAt: FIXTURE_AT,
  id: "controller_lease_one",
  revision: "1",
  state,
  terminalGeneration: 1,
  terminalId: "terminal_one",
});

/** The acknowledged `terminal.input.write` of `bytes` bytes as input 1, leaving `terminalRevision`. */
export const writeAnswerOf = (bytes: number, terminalRevision: string) => ({
  acceptedBytes: bytes,
  inputId: "input_one",
  inputSequence: 1,
  method: "terminal.input.write",
  outcome: "acknowledged",
  receipt: {
    ...terminalReceiptOf("controller.request", terminalRevision, 3),
    method: "terminal.input.write",
    nativeAcknowledgement: {
      acceptedBytes: bytes,
      byteLength: bytes,
      fact: "pty_master_all_bytes_accepted",
      inputId: "input_one",
      inputSequence: 1,
      sha256: "a".repeat(64),
    },
    nativeOperationSequence: 1,
    operation: "write",
    receiptId: "receipt_write",
  },
  terminal: terminalOf("terminal_one", { revision: terminalRevision }),
});
