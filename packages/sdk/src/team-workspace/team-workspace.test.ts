import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const intent = {
  commandId: "command_01",
  expectedBootstrapRevision: "0",
  ownerDisplayName: "Ada",
  schemaVersion: 1,
  workspaceName: "Ada's Workspace",
} as const;
const digest = `sha256:${"a".repeat(64)}`;
const reserved = {
  clientId: "client_01",
  deviceId: "device_01",
  nodeId: "node_01",
  teamWorkspaceId: "team_workspace_01",
  userId: "user_01",
} as const;
const previewResult = {
  ...reserved,
  authoritySource: "local-os-profile-owner",
  commandId: intent.commandId,
  expectedBootstrapRevision: "0",
  expiresAt: "2026-10-01T00:02:00.000Z",
  inputDigest: digest,
  issuedAt: "2026-10-01T00:00:00.000Z",
  method: "team-workspace.bootstrap.preview",
  nodeEpoch: "epoch_01",
  previewId: "preview_01",
  releaseQualified: false,
  role: "owner",
  schemaVersion: 1,
} as const;
const applyInput = { ...intent, inputDigest: digest, previewId: "preview_01" };
const applyResult = {
  ...reserved,
  authoritySource: "local-os-profile-owner",
  bootstrapRevision: "1",
  commandId: intent.commandId,
  delivery: "new",
  inputDigest: digest,
  method: "team-workspace.bootstrap.apply",
  previewId: "preview_01",
  receipt: {
    actorId: reserved.userId,
    aggregateRevision: "1",
    commandId: intent.commandId,
    createdAt: "2026-10-01T00:01:00.000Z",
    eventCursor: "1",
    method: "team-workspace.bootstrap.apply",
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: reserved.nodeId, type: "control-node-bootstrap" },
    updatedAt: "2026-10-01T00:01:00.000Z",
  },
  releaseQualified: false,
  role: "owner",
  schemaVersion: 1,
} as const;

const clientFor = (
  result: unknown,
  capture?: (payload: unknown, signal: AbortSignal | undefined) => void,
) =>
  createLocalNodeClient({
    request: (envelope, options) =>
      Effect.runPromise(
        Effect.sync(() => {
          capture?.(envelope.payload, options?.signal);
          return {
            correlationId: envelope.messageId,
            kind: "response",
            messageId: "response_01",
            payload: { ok: true, result },
            protocolVersion: MAIA_PROTOCOL_VERSION,
          };
        }),
      ),
  });
const invalidResponse = (error: unknown) =>
  error instanceof MaiaClientError && error.code === "invalid_response";
const outcomeUnknown = (error: unknown) =>
  error instanceof MaiaClientError && error.code === "outcome_unknown";

void test("team Workspace SDK maps preview and apply losslessly with cancellation", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const signal = new AbortController().signal;
      const options = { messageId: "request_01", signal };
      const seen: unknown[] = [];
      const capture = (payload: unknown, actual: AbortSignal | undefined) => {
        seen.push(payload);
        assert.equal(actual, signal);
      };
      const previewed = yield* Effect.promise(() =>
        clientFor(previewResult, capture).previewTeamWorkspaceBootstrap(
          intent,
          options,
        ),
      );
      const applied = yield* Effect.promise(() =>
        clientFor(applyResult, capture).applyTeamWorkspaceBootstrap(
          applyInput,
          options,
        ),
      );
      assert.deepEqual(previewed, previewResult);
      assert.deepEqual(applied, applyResult);
      assert.deepEqual(seen, [
        { method: "team-workspace.bootstrap.preview", parameters: intent },
        { method: "team-workspace.bootstrap.apply", parameters: applyInput },
      ]);
    }),
  ));

void test("team Workspace SDK rejects a response bound to another command", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.forEach(
        [{ commandId: "command_other" }, { expectedBootstrapRevision: "1" }],
        (patch) =>
          Effect.promise(() =>
            assert.rejects(
              clientFor({
                ...previewResult,
                ...patch,
              }).previewTeamWorkspaceBootstrap(intent, {
                messageId: "request_01",
              }),
              invalidResponse,
            ),
          ),
      );
    }),
  ));

void test("team Workspace SDK reports an unverifiable apply as outcome unknown", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const mismatched = [
        { commandId: "command_other" },
        { inputDigest: `sha256:${"b".repeat(64)}` },
        { previewId: "preview_other" },
      ].map((patch) => ({
        ...applyResult,
        ...patch,
        receipt: { ...applyResult.receipt, ...patch },
      }));
      yield* Effect.forEach(mismatched, (result) =>
        Effect.promise(() =>
          assert.rejects(
            clientFor(result).applyTeamWorkspaceBootstrap(applyInput, {
              messageId: "request_01",
            }),
            outcomeUnknown,
          ),
        ),
      );
      const failing = createLocalNodeClient({
        request: () => Promise.reject(new Error("connection reset")),
      });
      yield* Effect.promise(() =>
        assert.rejects(
          failing.applyTeamWorkspaceBootstrap(applyInput, {
            messageId: "request_02",
          }),
          (error: unknown) =>
            error instanceof MaiaClientError &&
            error.code === "outcome_unknown",
        ),
      );
    }),
  ));

void test("team Workspace SDK returns a duplicate apply and validates input before transport", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      let calls = 0;
      const duplicate = { ...applyResult, delivery: "duplicate" };
      const result = yield* Effect.promise(() =>
        clientFor(duplicate, () => {
          calls += 1;
        }).applyTeamWorkspaceBootstrap(applyInput, { messageId: "request_01" }),
      );
      assert.equal(result.delivery, "duplicate");
      assert.equal(calls, 1);
      const client = clientFor(applyResult, () => {
        calls += 1;
      });
      const forged = [
        { ...applyInput, role: "owner" },
        { ...applyInput, userId: "user_forged" },
        { ...applyInput, expectedBootstrapRevision: "1" },
        { ...applyInput, inputDigest: "not-a-digest" },
      ];
      yield* Effect.forEach(forged, (parameters) =>
        Effect.promise(() =>
          assert.rejects(
            client.applyTeamWorkspaceBootstrap(parameters as never, {
              messageId: "request_02",
            }),
          ),
        ),
      );
      assert.equal(calls, 1);
    }),
  ));

void test("team Workspace SDK exposes no confirmation or channel surface", () => {
  const client = clientFor(applyResult);
  assert.deepEqual(
    Object.keys(client).filter((name) => name.includes("TeamWorkspace")),
    ["applyTeamWorkspaceBootstrap", "previewTeamWorkspaceBootstrap"],
  );
});
