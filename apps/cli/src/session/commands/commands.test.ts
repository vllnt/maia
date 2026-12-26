import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { makeTestCli } from "../../testing/cli.js";

import { createIo, makeDependencies } from "./testing/dependencies.js";
import { createdAt, definitionRef, receipt } from "./testing/sessions.js";

const grantInput = {
  commandId: "grant_01",
  definitionRef,
  expectedSessionRevision: "2",
  expectedWorkspaceRevision: "1",
  operationIds: ["session.list", "session.show"],
  sessionId: "session_01",
  workspaceId: "workspace_01",
} as const;
const grantConfirmation = {
  ...grantInput,
  inputDigest: `sha256:${"b".repeat(64)}`,
  proof: "p".repeat(43),
};
const grantPreview = {
  ...grantConfirmation,
  actorId: receipt.actorId,
  expiresAt: "2026-08-10T08:02:00.000Z",
  issuedAt: createdAt,
  method: "session.agent-permission.preview",
} as const;
const grantResult = {
  delivery: "new",
  grant: {
    ...grantInput,
    actorId: receipt.actorId,
    grantedAt: createdAt,
    inputDigest: grantConfirmation.inputDigest,
    revision: "1",
  },
  method: "session.agent-permission.confirm",
  receipt: {
    ...receipt,
    commandId: grantInput.commandId,
    method: "session.agent-permission.confirm",
    target: { id: grantInput.sessionId, type: "session-agent-permission" },
  },
} as const;

void test("grant CLI preserves bounded stdin and exact preview/confirm JSON; human output omits proof", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      let calls = 0;
      const cli = makeTestCli(
        makeDependencies({
          confirmAgentPermission: (input) =>
            Effect.sync(() => {
              calls += 1;
              assert.deepEqual(input, grantConfirmation);
              return { ok: true as const, value: grantResult };
            }),
          previewAgentPermission: (input) =>
            Effect.sync(() => {
              calls += 1;
              assert.deepEqual(input, grantInput);
              return { ok: true as const, value: grantPreview };
            }),
        }),
      );
      yield* Effect.forEach(["preview", "confirm"] as const, (action) =>
        Effect.forEach([false, true], (json) =>
          Effect.gen(function* () {
            const capture = createIo((options) =>
              Effect.sync(() => {
                assert.deepEqual(
                  options,
                  action === "preview"
                    ? {
                        label: "Agent permission input",
                        maxBytes: 8192,
                        maxChunks: 32,
                      }
                    : { label: "preview", maxBytes: 65_536, maxChunks: 256 },
                );
                return JSON.stringify(
                  action === "preview" ? grantInput : grantConfirmation,
                );
              }),
            );
            const code = yield* Effect.promise(() =>
              cli(
                [
                  "session",
                  "agent-permission",
                  "set",
                  ...(action === "preview"
                    ? ["--input-stdin", "--dry-run"]
                    : ["--confirm-stdin"]),
                  ...(json ? ["--json"] : []),
                ],
                "0.0.0",
                capture.io,
              ),
            );
            assert.equal(code, 0);
            assert.deepEqual(capture.stderr, []);
            const output = capture.stdout.join("");
            if (json)
              assert.deepEqual(
                JSON.parse(output).result.result,
                action === "preview" ? grantPreview : grantResult,
              );
            if (!json || action === "confirm")
              assert.equal(output.includes(grantConfirmation.proof), false);
          }),
        ),
      );
      assert.equal(calls, 4);
    }),
  ));

void test("grant CLI rejects malformed stdin and authority before calling the SDK without leaking proof", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      let calls = 0;
      const cli = makeTestCli(
        makeDependencies({
          confirmAgentPermission: () =>
            Effect.sync(() => {
              calls += 1;
              return { ok: true as const, value: grantResult };
            }),
          previewAgentPermission: () =>
            Effect.sync(() => {
              calls += 1;
              return { ok: true as const, value: grantPreview };
            }),
        }),
      );
      yield* Effect.forEach(
        [
          ["preview", "{", ["--input-stdin", "--dry-run"]],
          [
            "preview",
            JSON.stringify({
              ...grantInput,
              actorId: "caller",
              proof: grantConfirmation.proof,
            }),
            ["--input-stdin", "--dry-run"],
          ],
          [
            "preview",
            JSON.stringify({
              ...grantInput,
              operationIds: ["session.agent-permission.confirm"],
            }),
            ["--input-stdin", "--dry-run"],
          ],
          ["confirm", JSON.stringify(grantInput), ["--confirm-stdin"]],
          [
            "confirm",
            JSON.stringify({ ...grantConfirmation, proof: "invalid" }),
            ["--confirm-stdin"],
          ],
          ["confirm", JSON.stringify(grantConfirmation), []],
          [
            "confirm",
            JSON.stringify(grantConfirmation),
            ["--confirm-stdin", "--yes"],
          ],
          [
            "confirm",
            JSON.stringify(grantConfirmation),
            ["--confirm-stdin", "--dry-run"],
          ],
        ] as const,
        ([, text, flags]) =>
          Effect.gen(function* () {
            const capture = createIo(() => Effect.succeed(text));
            const code = yield* Effect.promise(() =>
              cli(
                ["session", "agent-permission", "set", ...flags, "--json"],
                "0.0.0",
                capture.io,
              ),
            );
            assert.equal(code, 64);
            assert.deepEqual(capture.stdout, []);
            assert.equal(
              capture.stderr.join("").includes(grantConfirmation.proof),
              false,
            );
          }),
      );
      assert.equal(calls, 0);
    }),
  ));
