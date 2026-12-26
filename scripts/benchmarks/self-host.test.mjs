import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { makeTemporaryDirectory } from "../lib/temporary-directory.mjs";

import {
  beforeApproval,
  isFenceRefusal,
  refusesUnauthenticated,
} from "./self-host.mjs";

/** The stand-in CLI that answers from a folder of replies. */
const FAKE_MAIA = join(
  dirname(fileURLToPath(import.meta.url)),
  "../fixtures/bench-stories/fakes/fake-maia.sh",
);

/** The fence's refusal, as a restored Node gives it before any approval. */
const FENCE =
  "Codex's approval on this node is fenced: Maia could not prove that a process it started under that approval has ended, after a crash or a restore from another Node's snapshot. To approve it on this host again, run 'maia integration remove codex', then 'maia integration plan codex' and 'apply'.";

/**
 * One reply of the stand-in CLI, keyed by the command's words.
 * @typedef {readonly [string, Readonly<{ body: unknown; status?: number }>]} Reply
 */

/** A successful answer whose result is `result`. @param {unknown} result */
const answered = (result) => ({ body: { ok: true, result } });

/**
 * What the fence does on a restored Node before any approval: the restored
 * approval shows `cleanup_unknown`, the fence refuses the transcript read,
 * and the turn sent then fails the Session with the fence, so each later
 * read of `s1` shows it failed by the fence.
 * @type {ReadonlyArray<Reply>}
 */
const FENCE_REPLIES = [
  [
    "integration status codex",
    answered({ items: [{ authorization: { state: "cleanup_unknown" } }] }),
  ],
  [
    "session history read s1",
    {
      body: { error: { code: "fenced", message: FENCE }, ok: false },
      status: 70,
    },
  ],
  ["session turn send --session s1 --prompt-stdin", answered({ turnId: "t1" })],
  ["session turn show t1", answered({ turn: { id: "t1", state: "failed" } })],
  [
    "session show s1",
    answered({
      session: {
        failure: { code: "fenced", message: FENCE },
        id: "s1",
        state: "failed",
      },
    }),
  ],
];

/**
 * The stand-in CLI's replies, in `folder`.
 * @param {string} folder @param {ReadonlyArray<Reply>} replies
 */
const writeReplies = (folder, replies) => {
  mkdirSync(folder);
  replies.forEach(([key, { body, status = 0 }]) => {
    const file = join(folder, key.replaceAll(" ", "_"));
    writeFileSync(`${file}.json`, JSON.stringify(body));
    if (status !== 0) writeFileSync(`${file}.status`, String(status));
  });
};

/**
 * A restored Node behind the stand-in CLI, the fixture `beforeApproval`
 * reads: its Session `s1` first shows `state`, then the fence holds
 * (`FENCE_REPLIES`). A check that ran after the fence would see the
 * fence's failure, not the restored state.
 * @param {string} state
 */
const restoredWith = (state) => {
  const root = makeTemporaryDirectory(join(tmpdir(), "maia-self-host-")).path;
  const replies = join(root, "replies");
  const maia = join(root, "maia");
  writeFileSync(maia, `#!/bin/sh\nexec /bin/sh "${FAKE_MAIA}" "$@"\n`, {
    mode: 0o755,
  });
  writeReplies(replies, [
    ["session show s1#1", answered({ session: { id: "s1", state } })],
    ...FENCE_REPLIES,
  ]);
  /** @type {import("node:child_process").ChildProcess[]} */
  const held = [];
  return {
    bin: root,
    environment: {
      ["FAKE_MAIA_REPLIES"]: replies,
      ["MAIA_BENCH_CLI"]: maia,
      ["PATH"]: process.env.PATH,
    },
    held,
    nodeCommand: [],
    nodes: [],
    release: () => held.splice(0),
    repository: root,
    root,
  };
};

void test("a Session the restored Node shows failed right after the restart fails the run before the fence is tried, and names the Session", async () => {
  assert.deepEqual(await beforeApproval(restoredWith("failed"), "s1"), [
    "s1 is failed right after the restored Node's restart",
  ]);
});

void test("a Session the restored Node shows stopped, as the restore leaves it, or idle or recovering after the restart passes, and the fence still holds", async () => {
  await Promise.all(
    ["stopped", "idle", "recovering"].map(async (state) => {
      assert.deepEqual(
        await beforeApproval(restoredWith(state), "s1"),
        [],
        state,
      );
    }),
  );
});

void test("the fence of a restored approval counts as its refusal, in the text before and after it named the re-approval steps", () => {
  [
    "Codex's approval on this node is fenced after a cleanup Maia could not prove. End any leftover Codex or maia-process-host process, then run 'maia integration remove codex'. Then approve it again.",
    "Codex's approval on this node is fenced: Maia could not prove that a process it started under that approval has ended, after a crash or a restore from another Node's snapshot. To approve it on this host again, run 'maia integration remove codex', then 'maia integration plan codex' and 'apply'.",
  ].forEach((message) => {
    assert.equal(isFenceRefusal(message), true, message);
  });
});

void test("any other refusal is not the fence: an unknown command, a corrupt store, a timeout or a fence that names no step", () => {
  [
    "maia session history read exited 64: unknown command 'history'",
    "maia session history read exited 70: The persisted session event is invalid.",
    "the maia CLI did not answer within 120 s",
    "Codex's approval on this node is fenced.",
    "",
  ].forEach((message) => {
    assert.equal(isFenceRefusal(message), false, message);
  });
});

void test("the reach listener refuses a request without a valid bearer only with 401 or 403", () => {
  assert.deepEqual([200, 202, 401, 403, 404, 500].map(refusesUnauthenticated), [
    false,
    false,
    true,
    true,
    false,
    false,
  ]);
});
