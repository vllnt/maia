import assert from "node:assert/strict";
import test from "node:test";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import { Effect } from "effect";
import type * as SecureRandom from "effect/crypto/SecureRandom";

import { readPathRead, readPost, readReply } from "./input.js";

const run = <TValue>(
  effect: Effect.Effect<TValue, never, SecureRandom.SecureRandom>,
) => Effect.runSync(effect.pipe(Effect.provide(NodeCrypto.layer)));

// The CLI fills a missing --workspace from the folder or the selected
// Workspace before a reader runs; a reader still never builds a request
// without one.
void test("post and read refuse to build a request without a Workspace", () => {
  assert.throws(
    () => readPost(["dev", "Plan the release."]),
    /Option '--workspace' is required\./u,
  );
  assert.throws(
    () => readPathRead(["dev"]),
    /Option '--workspace' is required\./u,
  );
});

// As elsewhere in the CLI, a `--` ends the options and the tokens after it
// are positional, so a text that starts with `--` goes after a `--`.
void test("a -- ends the options of post and reply, and a text after it may start with --", () => {
  assert.throws(
    () => readReply(["thread_01", "--- notes"]),
    /The command contains an unknown option\./u,
  );
  assert.deepEqual(
    run(
      readReply(["--command-id", "command_01", "thread_01", "--", "--- notes"]),
    ),
    { commandId: "command_01", text: "--- notes", threadId: "thread_01" },
  );
  assert.deepEqual(
    run(
      readPost([
        "--workspace",
        "workspace_01",
        "--command-id",
        "command_01",
        "dev",
        "--",
        "--as",
      ]),
    ),
    {
      commandId: "command_01",
      path: "dev",
      text: "--as",
      workspaceId: "workspace_01",
    },
  );
  assert.throws(
    () => readReply(["thread_01", "--", "--- notes", "extra"]),
    /The command takes 2 positional arguments\./u,
  );
});
