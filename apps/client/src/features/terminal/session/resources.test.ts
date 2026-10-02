import assert from "node:assert/strict";
import test from "node:test";

import { type Duration, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import type {
  LiveTerminalControllerLease,
  LiveTerminalSession,
} from "../client/index.ts";

import { terminalMutationAuthority } from "./command.ts";
import {
  createTerminalSessionResources,
  isCurrentTerminalGeneration,
  releaseTerminalMutationReservation,
  reserveTerminalMutation,
  resetTerminalSessionResources,
  revokeTerminalSessionAuthority,
  serializeTerminalMutation,
} from "./resources.ts";

const capability = {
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
  revocationPolicyRevision: "adr-009-local-user-interactive-terminal/v1",
  sourceCandidate: true,
  tier: "local_user_interactive_terminal",
} as const;
const lease: LiveTerminalControllerLease = {
  capability,
  epoch: "1",
  expiresAt: "2099-01-01T00:00:00.000Z",
  id: "controller_01",
  revision: "1",
  state: "active",
  terminalGeneration: 1,
  terminalId: "terminal_01",
};
const session: LiveTerminalSession = {
  capability,
  chunkHead: "0",
  cleanup: { semantic: "known_identity_members", state: "pending" },
  createdAt: "2026-08-11T22:00:00.000Z",
  eventHead: "1",
  generation: 1,
  id: "terminal_01",
  mutationHead: "1",
  projectId: "project_01",
  revision: "41",
  schemaVersion: "maia.terminal-session/v1alpha1",
  state: "running",
  updatedAt: "2026-08-11T22:00:00.000Z",
  viewport: { columns: 120, rows: 40 },
  workspaceId: "workspace_01",
  workspaceRevision: "1",
};

/** Runs both mutations at once while the test clock passes `after`. */
const runConcurrently = (
  mutations: readonly Effect.Effect<void>[],
  after: Duration.Input,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const both = yield* Effect.forkChild(
        Effect.all(mutations, { concurrency: "unbounded" }),
      );
      yield* TestClock.adjust(after);
      yield* Fiber.join(both);
    }).pipe(Effect.provide(TestClock.layer())),
  );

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
  await runConcurrently([first, second], "5 millis");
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
  resources.controller = lease;
  resources.session = session;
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
  assert.notEqual(terminalMutationAuthority(resources), undefined);
  await runConcurrently([unknown, queued], "5 millis");

  assert.equal(queuedAuthorityObserved, false);
  assert.equal(resources.abort, undefined);
  assert.equal(resources.controller, undefined);
  assert.equal(resources.terminalRevision, undefined);
  assert.equal(resources.resizePending, undefined);
  assert.equal(resources.resizeRunning, false);
  assert.equal(controller.signal.aborted, true);
});
