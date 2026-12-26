import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { makeTestCli } from "../../../testing/cli.js";
import { createIo, makeDependencies } from "../testing/dependencies.js";
import { attachmentPolicy, session, turn } from "../testing/turns.js";

void test("turn show tells a person why a turn failed", async () => {
  const failure = {
    code: "authentication_failed",
    message: "The model provider rejected the credentials (HTTP 401).",
  };
  const cli = makeTestCli(
    makeDependencies({
      showTurn: () =>
        Effect.succeed({
          ok: true,
          value: {
            method: "turn.show",
            turn: {
              ...turn,
              failure,
              failureReason: "runtime_failed",
              revision: "4",
              state: "failed",
            },
          },
        }),
    }),
  );
  const capture = createIo();
  assert.equal(
    await cli(["session", "turn", "show", turn.id], "0.0.0", capture.io),
    0,
  );
  assert.equal(
    capture.stdout.join(""),
    "turn:     turn_01\nstate:    failed\nrevision: 4\nsession:  session_01\nfailed: authentication_failed: The model provider rejected the credentials (HTTP 401).\n",
  );
});

void test("turn show reads the note an automatic resume left, only when asked for content", async () => {
  const note = [
    "Maia automatic resume 1 of 3 allowed in the last hour.",
    "",
    "Maia stopped without warning while your previous turn was running.",
    "",
    "Approved actions that may or may not have finished:",
    "- command: git push origin feature",
  ].join("\n");
  const cli = makeTestCli(
    makeDependencies({
      showTurn: () =>
        Effect.succeed({
          ok: true,
          value: {
            method: "turn.show",
            turn: {
              ...turn,
              id: "turn_02",
              input: { text: note, type: "text" },
            },
          },
        }),
    }),
  );
  const withContent = createIo();
  const withoutContent = createIo();

  assert.equal(
    await cli(
      ["session", "turn", "show", "turn_02", "--include-content"],
      "0.0.0",
      withContent.io,
    ),
    0,
  );
  assert.equal(
    await cli(
      ["session", "turn", "show", "turn_02"],
      "0.0.0",
      withoutContent.io,
    ),
    0,
  );

  assert.equal(
    withContent.stdout.join(""),
    `turn:     turn_02\nstate:    queued\nrevision: 1\nsession:  session_01\ninput:\n${note}\n`,
  );
  assert.equal(
    withoutContent.stdout.join("").includes("automatic resume"),
    false,
  );
});

const runShow = async (
  argv: readonly string[],
  latestTurnId: false | string = session.latestTurnId,
) => {
  const calls: unknown[] = [];
  const capture = createIo();
  const { latestTurnId: _omitted, ...withoutTurn } = session;
  const cli = makeTestCli(
    makeDependencies({
      showSession: (sessionId) => {
        calls.push(["session", sessionId]);
        return Effect.succeed({
          ok: true,
          value: {
            method: "session.show",
            session:
              latestTurnId === false
                ? withoutTurn
                : { ...withoutTurn, latestTurnId },
          },
        });
      },
      showTurn: (turnId) => {
        calls.push(["turn", turnId]);
        return Effect.succeed({
          ok: true,
          value: { method: "turn.show", turn },
        });
      },
    }),
  );
  const code = await cli(
    ["session", "turn", "show", ...argv],
    "0.0.0",
    capture.io,
  );
  return {
    calls,
    code,
    stderr: capture.stderr.join(""),
    stdout: capture.stdout.join(""),
  };
};

void test("turn show --session --latest shows the Session's newest turn", async () => {
  const run = await runShow(["--session", session.id, "--latest"]);
  assert.equal(run.code, 0);
  assert.deepEqual(run.calls, [
    ["session", session.id],
    ["turn", "turn_09"],
  ]);
});

void test("turn show --latest is empty for a Session without output and refuses a half-given selector", async () => {
  const empty = await runShow(
    ["--session", session.id, "--latest", "--json"],
    false,
  );
  assert.equal(empty.code, 0);
  assert.deepEqual(empty.calls, [["session", session.id]]);
  assert.deepEqual(JSON.parse(empty.stdout).result.result, {
    contentIncluded: false,
    method: "turn.show",
  });
  const halves = await Promise.all([
    runShow(["--latest"]),
    runShow(["--session", session.id]),
    runShow(["turn_01", "--latest", "--session", session.id]),
  ]);
  assert.deepEqual(
    halves.map((run) => [run.code, run.calls.length]),
    [
      [64, 0],
      [64, 0],
      [64, 0],
    ],
  );
});

void test("turn check shows what a send to the Session may attach", async () => {
  const cli = makeTestCli(
    makeDependencies({
      showTurnAttachmentPolicy: (sessionId) =>
        Effect.succeed({
          ok: true,
          value: attachmentPolicy({ sessionId }),
        }),
    }),
  );
  const text = createIo();
  assert.equal(
    await cli(["session", "turn", "check", turn.sessionId], "0.0.0", text.io),
    0,
  );
  assert.match(text.stdout.join(""), /^accepted: +true$/mu);
  assert.match(text.stdout.join(""), /^max-bytes: +64$/mu);
  assert.match(text.stdout.join(""), /^types: +image\/png$/mu);
  const json = createIo();
  assert.equal(
    await cli(
      ["session", "turn", "check", turn.sessionId, "--json"],
      "0.0.0",
      json.io,
    ),
    0,
  );
  assert.deepEqual(JSON.parse(json.stdout.join("")).result, {
    command: "turn.attachment.policy",
    result: attachmentPolicy(),
  });
});

void test("turn read --attachment reads one file of the Session by its digest", async () => {
  const sha256 = "e".repeat(64);
  const asked: string[] = [];
  const read = {
    attachment: {
      byteLength: 3,
      mediaType: "text/html",
      name: "chart.html",
      sha256,
    },
    data: "PHA+",
    method: "turn.attachment.read",
    sessionId: turn.sessionId,
  } as const;
  const cli = makeTestCli(
    makeDependencies({
      readTurnAttachment: (sessionId, digest) => {
        asked.push(sessionId, digest);
        return Effect.succeed({ ok: true, value: read });
      },
    }),
  );
  const text = createIo();
  assert.equal(
    await cli(
      ["session", "turn", "read", turn.sessionId, "--attachment", sha256],
      "0.0.0",
      text.io,
    ),
    0,
  );
  assert.match(text.stdout.join(""), /^name: +chart\.html$/mu);
  assert.match(text.stdout.join(""), /^type: +text\/html$/mu);
  assert.doesNotMatch(text.stdout.join(""), /PHA\+/u);
  const json = createIo();
  assert.equal(
    await cli(
      [
        "session",
        "turn",
        "read",
        turn.sessionId,
        "--attachment",
        sha256,
        "--json",
      ],
      "0.0.0",
      json.io,
    ),
    0,
  );
  assert.deepEqual(JSON.parse(json.stdout.join("")).result, {
    command: "turn.attachment.read",
    result: read,
  });
  assert.deepEqual(asked, [turn.sessionId, sha256, turn.sessionId, sha256]);
});
