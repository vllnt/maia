import {
  LIVE_TERMINAL_EVENT_SCHEMA_VERSION,
  LIVE_TERMINAL_MUTATION_SCHEMA_VERSION,
  LIVE_TERMINAL_SCHEMA_VERSION,
  TERMINAL_REVOCATION_POLICY_REVISION,
} from "../session/index.js";

export const recordedAt = "2026-08-11T22:00:00.000Z";
export const capability = {
  assumption: "cooperative_unsandboxed_local_user_code_may_include_automation",
  hardContainment: false,
  limits: {
    cpuTime: "unavailable",
    memory: "unavailable",
    processCount: "unavailable",
    survivorCleanup: "unavailable",
    wallTime: "cooperative",
  },
  measurementSources: {
    host: "process_host",
    knownMembers: "darwin_descendant_snapshot",
  },
  releaseQualified: false,
  revocationPolicyRevision: TERMINAL_REVOCATION_POLICY_REVISION,
  sourceCandidate: true,
  tier: "local_user_interactive_terminal",
} as const;

export const terminal = {
  capability,
  chunkHead: "0",
  cleanup: { semantic: "known_identity_members", state: "pending" },
  createdAt: recordedAt,
  eventHead: "1",
  generation: 1,
  id: "terminal_live_01",
  mutationHead: "1",
  projectId: "project_01",
  revision: "1",
  schemaVersion: LIVE_TERMINAL_SCHEMA_VERSION,
  state: "running",
  updatedAt: recordedAt,
  viewport: { columns: 120, rows: 40 },
  workspaceId: "workspace_01",
  workspaceRevision: "1",
} as const;

export const createReceipt = {
  actorId: "actor_local_user",
  capability,
  commandId: "command_create_01",
  delivery: "new",
  method: "terminal.create",
  mutationSequence: 1,
  nativeAcknowledgement: { fact: "generation_started" },
  nativeOperationSequence: 1,
  operation: "create",
  receiptId: "receipt_create_01",
  recordedAt,
  schemaVersion: LIVE_TERMINAL_MUTATION_SCHEMA_VERSION,
  terminalGeneration: 1,
  terminalId: terminal.id,
  terminalRevision: "1",
} as const;

export const outputEvent = {
  bytesBase64: Buffer.from("ready\r\n").toString("base64"),
  capability,
  cursor: "1",
  recordedAt,
  schemaVersion: LIVE_TERMINAL_EVENT_SCHEMA_VERSION,
  terminalGeneration: 1,
  terminalId: terminal.id,
  type: "output",
} as const;
export const {
  nativeOperationSequence: _createNativeSequence,
  ...policyReceiptBase
} = createReceipt;

export const outputChunk = {
  bytesBase64: outputEvent.bytesBase64,
  capability,
  cursor: "1",
  generation: 1,
  recordedAt,
  schemaVersion: LIVE_TERMINAL_EVENT_SCHEMA_VERSION,
  terminalId: terminal.id,
} as const;

export const withKnownMembers = (knownMembers: string) => ({
  ...terminal,
  capability: {
    ...capability,
    measurementSources: { host: "process_host", knownMembers },
  },
});
