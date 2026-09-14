/* eslint-disable functional/no-loop-statements -- Bounded test tables execute sequentially under the Effect test clock. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { Deferred, Effect, Exit, Fiber, Layer, Ref } from "effect";
import { TestClock } from "effect/testing";

import {
  BootstrapTerminalError,
  BootstrapTrustedTerminal,
  confirmBootstrapPreview,
} from "./trusted-confirmation.js";

const intent = {
  commandId: "command_01",
  expectedBootstrapRevision: "0",
  ownerDisplayName: "Ada",
  schemaVersion: 1,
  workspaceName: "Ada's Workspace",
};
const canonical = {
  clientId: "client_01",
  commandId: "command_01",
  deviceId: "device_01",
  expectedBootstrapRevision: "0",
  method: "team-workspace.bootstrap.apply",
  nodeEpoch: "epoch_01",
  nodeId: "node_01",
  ownerDisplayName: "Ada",
  previewId: "preview_01",
  schemaVersion: 1,
  teamWorkspaceId: "team_workspace_01",
  userId: "user_01",
  workspaceName: "Ada's Workspace",
};
const preview = {
  authoritySource: "local-os-profile-owner",
  clientId: canonical.clientId,
  commandId: canonical.commandId,
  deviceId: canonical.deviceId,
  expectedBootstrapRevision: "0",
  expiresAt: "1970-01-01T00:02:00.000Z",
  inputDigest: `sha256:${createHash("sha256").update(JSON.stringify(canonical)).digest("hex")}`,
  issuedAt: "1970-01-01T00:00:00.000Z",
  method: "team-workspace.bootstrap.preview",
  nodeEpoch: canonical.nodeEpoch,
  nodeId: canonical.nodeId,
  previewId: canonical.previewId,
  releaseQualified: false,
  role: "owner",
  schemaVersion: 1,
  teamWorkspaceId: canonical.teamWorkspaceId,
  userId: canonical.userId,
};
const fixture = (
  read: Effect.Effect<string | undefined, BootstrapTerminalError>,
  write: Effect.Effect<void, BootstrapTerminalError> = Effect.void,
) =>
  Effect.gen(function* () {
    const opened = yield* Ref.make(0);
    const closed = yield* Ref.make(0);
    const output = yield* Ref.make("");
    const reading = yield* Deferred.make<undefined>();
    const layer = Layer.succeed(BootstrapTrustedTerminal, {
      open: Effect.acquireRelease(
        Ref.update(opened, (n) => n + 1).pipe(
          Effect.as({
            readLine: (limit: number) =>
              Effect.gen(function* () {
                assert.equal(limit, 132);
                yield* Deferred.succeed(reading, void 0);
                return yield* read;
              }),
            write: (text: string) =>
              Ref.set(output, text).pipe(Effect.andThen(write)),
          }),
        ),
        () => Ref.update(closed, (n) => n + 1),
      ),
    });
    return { closed, layer, opened, output, reading };
  });
void test("expiry after a delayed prompt refuses before reading and closes", () =>
  run(
    Effect.gen(function* () {
      const started = yield* Deferred.make<undefined>();
      const f = yield* fixture(
        Effect.succeed("YES preview_01"),
        Deferred.succeed(started, void 0).pipe(
          Effect.andThen(Effect.sleep(120_000)),
        ),
      );
      const fiber = yield* confirmBootstrapPreview(intent, preview).pipe(
        Effect.provide(f.layer),
        Effect.forkChild,
      );
      yield* Deferred.await(started);
      yield* TestClock.adjust(120_000);
      assert.ok(Exit.isFailure(yield* Fiber.await(fiber)));
      assert.equal(yield* Deferred.isDone(f.reading), false);
      assert.equal(yield* Ref.get(f.closed), 1);
    }),
  ));

const run = (program: Effect.Effect<void, BootstrapTerminalError>) =>
  Effect.runPromise(program.pipe(Effect.provide(TestClock.layer())));

void test("explicit exact approval displays every digest field and preview metadata and closes", () =>
  run(
    Effect.gen(function* () {
      const f = yield* fixture(Effect.succeed("YES preview_01"));
      const result = yield* confirmBootstrapPreview(intent, preview).pipe(
        Effect.provide(f.layer),
      );
      assert.equal(result.inputDigest, preview.inputDigest);
      const output = yield* Ref.get(f.output);
      for (const value of Object.values({ ...preview, ...canonical }))
        assert.ok(output.includes(String(value)));
      assert.equal(yield* Ref.get(f.closed), 1);
    }),
  ));

void test("wrong ID, case, whitespace, no, extra lines, oversized input and EOF refuse and close", () =>
  run(
    Effect.gen(function* () {
      for (const line of [
        "YES other",
        "yes preview_01",
        " YES preview_01",
        "YES preview_01 ",
        "NO",
        "YES preview_01\n",
        "YES preview_01\nNO",
        "x".repeat(133),
        undefined,
      ]) {
        const f = yield* fixture(Effect.succeed(line));
        assert.ok(
          Exit.isFailure(
            yield* Effect.exit(
              confirmBootstrapPreview(intent, preview).pipe(
                Effect.provide(f.layer),
              ),
            ),
          ),
        );
        assert.equal(yield* Ref.get(f.closed), 1);
      }
    }),
  ));

void test("strict result, metadata, digest and original intent binding fail before opening", () =>
  run(
    Effect.gen(function* () {
      for (const changed of [
        { ...preview, extra: true },
        { ...preview, previewId: "preview_01\n" },
        { ...preview, role: "admin" },
        { ...preview, releaseQualified: true },
        { ...preview, nodeEpoch: "other" },
        { ...preview, expiresAt: "1970-01-01T00:03:00.000Z" },
        { previewId: preview.previewId },
      ]) {
        const f = yield* fixture(Effect.succeed("YES preview_01"));
        assert.ok(
          Exit.isFailure(
            yield* Effect.exit(
              confirmBootstrapPreview(intent, changed).pipe(
                Effect.provide(f.layer),
              ),
            ),
          ),
        );
        assert.equal(yield* Ref.get(f.opened), 0);
      }
      const f = yield* fixture(Effect.succeed("YES preview_01"));
      for (const changed of [
        { ...intent, ownerDisplayName: "Mallory" },
        { ...intent, workspaceName: "Wrong" },
        { ...intent, ownerDisplayName: "Ada\u001B[2J" },
        { ...intent, authority: true },
      ])
        assert.ok(
          Exit.isFailure(
            yield* Effect.exit(
              confirmBootstrapPreview(changed, preview).pipe(
                Effect.provide(f.layer),
              ),
            ),
          ),
        );
      assert.equal(yield* Ref.get(f.opened), 0);
    }),
  ));

void test("deadline interrupts delayed input and closes; expired preview never opens", () =>
  run(
    Effect.gen(function* () {
      const f = yield* fixture(
        Effect.sleep(120_000).pipe(Effect.as("YES preview_01")),
      );
      const fiber = yield* confirmBootstrapPreview(intent, preview).pipe(
        Effect.provide(f.layer),
        Effect.forkChild,
      );
      yield* Deferred.await(f.reading);
      yield* TestClock.adjust(120_000);
      assert.ok(Exit.isFailure(yield* Fiber.await(fiber)));
      assert.equal(yield* Ref.get(f.closed), 1);
      const expired = yield* fixture(Effect.succeed("YES preview_01"));
      assert.ok(
        Exit.isFailure(
          yield* Effect.exit(
            confirmBootstrapPreview(intent, preview).pipe(
              Effect.provide(expired.layer),
            ),
          ),
        ),
      );
      assert.equal(yield* Ref.get(expired.opened), 0);
    }),
  ));

void test("read/write failures and context interruption close owned terminal", () =>
  run(
    Effect.gen(function* () {
      const failure = Effect.fail(new BootstrapTerminalError("unavailable"));
      for (const f of [
        yield* fixture(failure),
        yield* fixture(Effect.succeed("YES preview_01"), failure),
      ]) {
        assert.ok(
          Exit.isFailure(
            yield* Effect.exit(
              confirmBootstrapPreview(intent, preview).pipe(
                Effect.provide(f.layer),
              ),
            ),
          ),
        );
        assert.equal(yield* Ref.get(f.closed), 1);
      }
      const f = yield* fixture(Effect.never);
      const fiber = yield* confirmBootstrapPreview(intent, preview).pipe(
        Effect.provide(f.layer),
        Effect.forkChild,
      );
      yield* Deferred.await(f.reading);
      yield* Fiber.interrupt(fiber);
      assert.equal(yield* Ref.get(f.closed), 1);
    }),
  ));
