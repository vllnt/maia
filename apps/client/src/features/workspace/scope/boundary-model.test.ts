import assert from "node:assert/strict";
import test from "node:test";

import { WorkspaceScopeError } from "@maiaos/client-core/workspace-scope";
import { Effect, Layer } from "effect";

import {
  ClipboardUnavailable,
  copyDisplayedError,
  ErrorClipboard,
} from "../../../platform/error-clipboard/index.ts";

import {
  isCurrentWorkspaceScopeLoad,
  projectWorkspaceScopeFailure,
} from "./boundary-model.ts";

void test("copy uses exactly the displayed safe text and reports failure honestly", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const message =
        "Couldn’t load Workspace context\n\nSafe displayed detail";
      const copied = yield* copyDisplayedError(message).pipe(
        Effect.provide(
          Layer.succeed(ErrorClipboard, {
            writeText: (text) =>
              Effect.sync(() => {
                assert.equal(text, message);
              }),
          }),
        ),
      );
      assert.equal(copied, "Copied");
      const failed = yield* copyDisplayedError(message).pipe(
        Effect.provide(
          Layer.succeed(ErrorClipboard, {
            writeText: () => Effect.fail(new ClipboardUnavailable()),
          }),
        ),
      );
      assert.equal(
        failed,
        "Could not copy. Select the error text and copy it manually.",
      );
      const projected = projectWorkspaceScopeFailure(
        new WorkspaceScopeError({
          message: "secret /private/path token",
          operation: "workspace.context.show",
          reason: "offline",
        }),
      );
      assert.doesNotMatch(JSON.stringify(projected), /secret|private|token/u);
    }),
  ));

void test("workspace hydration generation rejects stale completions", () => {
  assert.equal(isCurrentWorkspaceScopeLoad(3, 3), true);
  assert.equal(isCurrentWorkspaceScopeLoad(4, 3), false);
});

void test("only an explicit unavailable authority degrades to proposal mode", () => {
  assert.deepEqual(
    projectWorkspaceScopeFailure(
      new WorkspaceScopeError({
        message: "Workspace context is unavailable.",
        operation: "workspace.context.show",
        reason: "unavailable",
      }),
    ),
    { kind: "unavailable" },
  );
  assert.deepEqual(
    projectWorkspaceScopeFailure(
      new WorkspaceScopeError({
        message: "Workspace context timed out.",
        operation: "workspace.context.show",
        reason: "timed_out",
      }),
    ),
    {
      detail:
        "The Workspace context request timed out. Check Node availability, then try again. (timed_out; workspace.context.show)",
      kind: "error",
    },
  );
  assert.deepEqual(projectWorkspaceScopeFailure(new Error("unknown")), {
    kind: "error",
  });
});

void test("a Node without Workspace context is empty, not an error", () => {
  assert.deepEqual(
    projectWorkspaceScopeFailure(
      new WorkspaceScopeError({
        message: "No active Workspace context exists.",
        operation: "workspace.context.show",
        reason: "empty",
      }),
    ),
    { kind: "empty" },
  );
});
