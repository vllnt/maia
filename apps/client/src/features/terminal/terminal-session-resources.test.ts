import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { terminalMutationAuthority } from "./terminal-session-command.ts";
import {
  createTerminalSessionResources,
  isCurrentTerminalGeneration,
  releaseTerminalMutationReservation,
  reserveTerminalMutation,
  resetTerminalSessionResources,
  revokeTerminalSessionAuthority,
  serializeTerminalMutation,
} from "./terminal-session-resources.ts";

void test("terminal mutation admission is bounded before serialized dispatch", () => {
  const resources = createTerminalSessionResources();
  const reservations = Array.from({ length: 16 }, () =>
    reserveTerminalMutation(resources),
  );
  assert.deepEqual(
    reservations,
    Array.from({ length: 16 }, () => true),
  );
  assert.equal(reserveTerminalMutation(resources), false);
  releaseTerminalMutationReservation(resources);
  assert.equal(reserveTerminalMutation(resources), true);
});

void test("terminal mutations observe the revision advanced by prior serialized work", async () => {
  const resources = createTerminalSessionResources();
  resources.terminalRevision = "1";
  let observedRevision = "";
  const first = serializeTerminalMutation(resources, () =>
    Effect.sleep(5).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          resources.terminalRevision = "2";
        }),
      ),
    ),
  );
  const second = serializeTerminalMutation(resources, () =>
    Effect.sync(() => {
      observedRevision = resources.terminalRevision ?? "";
    }),
  );
  await Effect.runPromise(
    Effect.all([first, second], { concurrency: "unbounded" }),
  );
  assert.equal(observedRevision, "2");
});

void test("reset aborts and fences every callback from the prior selection", () => {
  const resources = createTerminalSessionResources();
  const controller = new AbortController();
  resources.abort = controller;
  const generation = resources.generation;
  const nextGeneration = resetTerminalSessionResources(resources);
  assert.equal(controller.signal.aborted, true);
  assert.equal(nextGeneration, generation + 1);
  assert.equal(
    isCurrentTerminalGeneration(resources, generation, controller.signal),
    false,
  );
  assert.equal(resources.abort, undefined);
  assert.equal(resources.resizeRunning, false);
});

void test("unknown mutation revocation fences queued work before it can reuse a revision", async () => {
  const resources = createTerminalSessionResources();
  const controller = new AbortController();
  resources.abort = controller;
  resources.controller = {
    expiresAt: "2099-01-01T00:00:00.000Z",
    state: "active",
  } as never;
  resources.session = { revision: "41", state: "running" } as never;
  resources.terminalRevision = "42";
  resources.resizePending = { columns: 90, rows: 30 };
  resources.resizeRunning = true;
  let queuedAuthorityObserved = true;

  const unknown = serializeTerminalMutation(resources, () =>
    Effect.sleep(5).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          const abort = revokeTerminalSessionAuthority(resources);
          abort?.abort();
        }),
      ),
    ),
  );
  const queued = serializeTerminalMutation(resources, () =>
    Effect.sync(() => {
      queuedAuthorityObserved =
        terminalMutationAuthority(resources) !== undefined;
    }),
  );
  await Effect.runPromise(
    Effect.all([unknown, queued], { concurrency: "unbounded" }),
  );

  assert.equal(queuedAuthorityObserved, false);
  assert.equal(resources.abort, undefined);
  assert.equal(resources.controller, undefined);
  assert.equal(resources.terminalRevision, undefined);
  assert.equal(resources.resizePending, undefined);
  assert.equal(resources.resizeRunning, false);
  assert.equal(controller.signal.aborted, true);
});
