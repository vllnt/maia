import assert from "node:assert/strict";
import test from "node:test";

import { InteractionApi } from "@maiaos/client-core/interaction";
import type { WorkspaceScope } from "@maiaos/client-core/workspace-scope";
import { Effect, Stream } from "effect";

import { createPlatformInteractionLayer } from "./platform-interaction.ts";
import { interactionActivity } from "./platform-interaction-activity.ts";
import {
  createPlatformManagedSessionReads,
  createPlatformManagedTurnService,
} from "./platform-managed-session.ts";
import { createPlatformPortfolioService } from "./platform-portfolio.ts";

const nativeWorkspaceScope = {
  context: { contextRevision: "1" },
  workspace: { id: "workspace_native_01", revision: "1" },
} as WorkspaceScope;

void test("native interaction adapters fail closed and never report visibility", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const api = yield* InteractionApi;
      assert.equal(
        (yield* Effect.flip(api.newCommandId)).reason,
        "unavailable",
      );
      assert.deepEqual(yield* Stream.runCollect(interactionActivity), [
        { visible: false },
      ]);
    }).pipe(Effect.provide(createPlatformInteractionLayer())),
  ));

void test("native portfolio reads fail closed instead of inventing containers", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        createPlatformPortfolioService().containers(),
      );
      assert.equal(error.reason, "unavailable");
    }),
  ));

void test("native hosts expose no managed voice session authority", () => {
  assert.equal(
    createPlatformManagedTurnService(nativeWorkspaceScope),
    undefined,
  );
  assert.equal(
    createPlatformManagedSessionReads(nativeWorkspaceScope),
    undefined,
  );
});
