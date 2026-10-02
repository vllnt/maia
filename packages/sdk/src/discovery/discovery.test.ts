import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const at = "2026-10-02T00:00:00.000Z";
const later = "2026-10-02T00:15:00.000Z";
const digest = `sha256:${"a".repeat(64)}`;
const nativeId = "0e1c9f7a-1b2c-4d5e-8f90-1234567890ab";
const adoptPreviewId = `adopt_${"p".repeat(43)}`;
const importPreviewId = `t3import_${"q".repeat(43)}`;
const receipt = (method: string, type: string, id: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_01",
  createdAt: at,
  eventCursor: "7",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id, type },
  updatedAt: at,
});
const listParameters = { limit: 10, sources: ["claude", "codex"] } as const;
const listResult = {
  groups: [],
  groupsTruncated: false,
  includesContentFields: false,
  items: [
    {
      cwd: "/work/app",
      executor: "codex-cli",
      lastActivityAt: at,
      liveness: "unknown",
      livenessEvidence: "no-process-evidence",
      nativeId,
      orphaned: false,
      sources: ["codex"],
    },
  ],
  method: "discovery.sessions.list",
  since: at,
  sourceErrors: [],
  sources: ["claude", "codex"],
  summary: {
    bySource: { claude: 0, codex: 1, t3: 0 },
    excluded: { maiaOwned: 0, outsideRoots: 0, subagent: 2, t3Unverified: 0 },
    inSeveralSources: 0,
    orphaned: 0,
    total: 1,
  },
};
const historyParameters = {
  limit: 2,
  target: { executor: "codex-cli", kind: "native", nativeId },
} as const;
const historyResult = {
  executor: "codex-cli",
  messages: [{ index: 0, role: "user", text: "Fix it", truncated: false }],
  method: "session.history.read",
  nativeId,
  nextOffset: 1,
  offset: 0,
};
const adoptParameters = {
  commandId: "command_01",
  executor: "codex-cli",
  nativeId,
  workspaceId: "workspace_01",
} as const;
const adoptPreview = {
  actorId: "actor_local_user",
  attestEnded: false,
  commandId: "command_01",
  connectionId: "connection_01",
  executor: "codex-cli",
  expiresAt: later,
  inputDigest: digest,
  issuedAt: at,
  lastActivityAt: at,
  liveness: "ended",
  livenessEvidence: "t3-running",
  method: "session.adopt.preview",
  nativeId,
  previewId: adoptPreviewId,
  projectId: "project_01",
  workingDirectory: "/work/app",
  workingDirectoryOrigin: "original",
  workspaceId: "workspace_01",
};
const adopted = {
  actorId: "actor_local_user",
  adoption: {
    connectionId: "connection_01",
    executor: "codex-cli",
    nativeId,
    workingDirectory: "/work/app",
    workingDirectoryOrigin: "original",
  },
  commandId: "command_01",
  delivery: "new",
  inputDigest: digest,
  method: "session.adopt.confirm",
  receipt: receipt("session.adopt.confirm", "session", "session_01"),
  session: {
    createdAt: at,
    executor: { connectionId: "connection_01", kind: "codex-cli" },
    id: "session_01",
    projectId: "project_01",
    revision: "1",
    schemaVersion: 4,
    state: "stopped",
    updatedAt: at,
    workspaceId: "workspace_01",
    workspaceRevision: "1",
  },
};
const importPreview = {
  actorId: "actor_local_user",
  commandId: "command_02",
  expiresAt: later,
  inputDigest: digest,
  issuedAt: at,
  keybindings: { entries: [], present: false, total: 0 },
  method: "import.t3.preview",
  previewId: importPreviewId,
  projects: [],
  t3SchemaVersion: 54,
};
const imported = {
  actorId: "actor_local_user",
  commandId: "command_01",
  delivery: "new",
  inputDigest: digest,
  method: "import.t3.confirm",
  projects: [],
  receipt: receipt("import.t3.confirm", "t3-import", "command_01"),
};

const clientFor = (
  result: unknown,
  capture?: (payload: unknown) => void,
  fail = false,
) =>
  createLocalNodeClient({
    request: (envelope) =>
      Effect.runPromise(
        Effect.suspend(() => {
          capture?.(envelope.payload);
          return fail
            ? Effect.fail(new Error("connection reset"))
            : Effect.succeed({
                correlationId: envelope.messageId,
                kind: "response",
                messageId: "response_01",
                payload: { ok: true, result },
                protocolVersion: MAIA_PROTOCOL_VERSION,
              });
        }),
      ),
  });

const options = { messageId: "request_01" };
type Client = ReturnType<typeof clientFor>;
type Call = {
  readonly invoke: (client: Client) => Promise<unknown>;
  readonly method: string;
  readonly parameters: unknown;
  readonly result: unknown;
};

void test("discovery SDK maps all six methods losslessly", () =>
  Effect.runPromise(
    Effect.forEach(
      ((): readonly Call[] => [
        {
          invoke: (client: Client) =>
            client.listDiscoveredSessions(listParameters, options),
          method: "discovery.sessions.list",
          parameters: listParameters,
          result: listResult,
        },
        {
          invoke: (client: Client) =>
            client.readSessionHistory(historyParameters, options),
          method: "session.history.read",
          parameters: historyParameters,
          result: historyResult,
        },
        {
          invoke: (client: Client) =>
            client.previewSessionAdopt(adoptParameters, options),
          method: "session.adopt.preview",
          parameters: adoptParameters,
          result: adoptPreview,
        },
        {
          invoke: (client: Client) =>
            client.confirmSessionAdopt({ previewId: adoptPreviewId }, options),
          method: "session.adopt.confirm",
          parameters: { previewId: adoptPreviewId },
          result: adopted,
        },
        {
          invoke: (client: Client) =>
            client.previewT3Import({ commandId: "command_02" }, options),
          method: "import.t3.preview",
          parameters: { commandId: "command_02" },
          result: importPreview,
        },
        {
          invoke: (client: Client) =>
            client.confirmT3Import({ previewId: importPreviewId }, options),
          method: "import.t3.confirm",
          parameters: { previewId: importPreviewId },
          result: imported,
        },
      ])(),
      (entry) =>
        Effect.gen(function* () {
          const client = clientFor(entry.result, (payload) => {
            assert.deepEqual(payload, {
              method: entry.method,
              parameters: entry.parameters,
            });
          });
          const result = yield* Effect.promise<unknown>(() =>
            entry.invoke(client),
          );
          assert.deepEqual(result, entry.result);
        }),
      { discard: true },
    ),
  ));

const rejected = (
  run: () => Promise<unknown>,
  code: "invalid_response" | "outcome_unknown",
) =>
  Effect.promise(() =>
    run().then(
      () => assert.fail("expected a rejection"),
      (error: unknown) => {
        assert.ok(error instanceof MaiaClientError);
        assert.equal(error.code, code);
      },
    ),
  );

void test("discovery SDK rejects answers that widen the request", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* rejected(
        () =>
          clientFor({
            ...listResult,
            items: listResult.items.map((item) => ({
              ...item,
              sources: ["t3"],
            })),
          }).listDiscoveredSessions(listParameters, options),
        "invalid_response",
      );
      yield* rejected(
        () =>
          clientFor({
            ...listResult,
            includesContentFields: true,
          }).listDiscoveredSessions(listParameters, options),
        "invalid_response",
      );
      yield* rejected(
        () =>
          clientFor({ ...historyResult, nativeId: "other" }).readSessionHistory(
            historyParameters,
            options,
          ),
        "invalid_response",
      );
      yield* rejected(
        () =>
          clientFor({ ...adoptPreview, attestEnded: true }).previewSessionAdopt(
            adoptParameters,
            options,
          ),
        "invalid_response",
      );
    }),
  ));

void test("a confirmation whose answer is lost reports an unknown outcome", () =>
  Effect.runPromise(
    rejected(
      () =>
        clientFor(undefined, undefined, true).confirmSessionAdopt(
          { previewId: adoptPreviewId },
          options,
        ),
      "outcome_unknown",
    ),
  ));
