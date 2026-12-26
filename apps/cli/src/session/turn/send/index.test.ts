import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import * as Effect from "effect/Effect";

import { makeTestCli, unexpected } from "../../../testing/cli.js";
import { createIo, makeDependencies } from "../testing/dependencies.js";
import { attachmentPolicy, createdAt, turn } from "../testing/turns.js";

const sendResult = {
  delivery: "new",
  method: "turn.send",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: "command_turn_01",
    createdAt,
    eventCursor: "8",
    method: "turn.send",
    receiptId: "receipt_turn_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: turn.id, type: "turn" },
    updatedAt: createdAt,
  },
  turn,
} as const;

const sendArguments = (...attach: readonly string[]) => [
  "session",
  "turn",
  "send",
  "--session",
  turn.sessionId,
  "--prompt-stdin",
  "--expected-revision",
  "3",
  "--json",
  ...attach.flatMap((path) => ["--attach", path]),
];

const PNG_BYTES = Buffer.from("89504e470d0a1a0a07", "hex");

const withImages = async (
  body: (paths: {
    readonly gif: string;
    readonly png: string;
  }) => Promise<void>,
) => {
  const directory = await mkdtemp(join(tmpdir(), "maia-turn-attach-"));
  const png = join(directory, "shot.png");
  const gif = join(directory, "anim.gif");
  await writeFile(png, PNG_BYTES);
  await writeFile(gif, "GIF89a-bytes");
  try {
    await body({ gif, png });
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
};

void test("turn send reads the Session's attachment policy, then sends the checked files", async () => {
  await withImages(async ({ png }) => {
    const policyFor: string[] = [];
    let sendInput: unknown;
    const cli = makeTestCli(
      makeDependencies({
        sendTurn: (input) => {
          sendInput = input;
          return Effect.succeed({ ok: true, value: sendResult });
        },
        showTurnAttachmentPolicy: (sessionId) => {
          policyFor.push(sessionId);
          return Effect.succeed({ ok: true, value: attachmentPolicy() });
        },
      }),
    );
    const capture = createIo();
    assert.equal(await cli(sendArguments(png), "0.0.0", capture.io), 0);
    assert.deepEqual(policyFor, [turn.sessionId]);
    assert.deepEqual(sendInput, {
      attachments: [
        {
          data: PNG_BYTES.toString("base64"),
          mediaType: "image/png",
          name: "shot.png",
        },
      ],
      expectedRevision: "3",
      prompt: turn.input.text,
      sessionId: turn.sessionId,
    });
    assert.equal(capture.stdout.join("").includes(png), false);
  });
});

void test("turn send refuses a disallowed file before it sends a byte", async () => {
  await withImages(async ({ gif, png }) => {
    let sent = 0;
    const cli = makeTestCli(
      makeDependencies({
        sendTurn: () => {
          sent += 1;
          return Effect.succeed({ ok: true, value: sendResult });
        },
        showTurnAttachmentPolicy: () =>
          Effect.succeed({ ok: true, value: attachmentPolicy() }),
      }),
    );
    const capture = createIo();
    assert.equal(await cli(sendArguments(png, gif), "0.0.0", capture.io), 64);
    assert.equal(sent, 0);
    const failure = JSON.parse(capture.stderr.join("")) as {
      readonly error: { readonly code: string; readonly message: string };
    };
    assert.equal(failure.error.code, "turn_attachment_refused");
    assert.match(failure.error.message, /"anim\.gif" is image\/gif/u);
  });
});

void test("turn send refuses files for an executor that takes none, and for a missing file, sending nothing", async () => {
  await withImages(async ({ png }) => {
    let sent = 0;
    const send = (accepted: boolean) =>
      makeTestCli(
        makeDependencies({
          sendTurn: () => {
            sent += 1;
            return Effect.succeed({ ok: true, value: sendResult });
          },
          showTurnAttachmentPolicy: () =>
            Effect.succeed({ ok: true, value: attachmentPolicy({ accepted }) }),
        }),
      );
    const blind = createIo();
    assert.equal(await send(false)(sendArguments(png), "0.0.0", blind.io), 64);
    assert.match(blind.stderr.join(""), /takes no attachments/u);
    const missing = createIo();
    assert.equal(
      await send(true)(sendArguments(`${png}.missing`), "0.0.0", missing.io),
      64,
    );
    assert.equal(missing.stderr.join("").includes(png), false);
    assert.equal(sent, 0);
  });
});

void test("turn send passes the Node's own error when the policy cannot be read", async () => {
  await withImages(async ({ png }) => {
    const cli = makeTestCli(
      makeDependencies({
        sendTurn: unexpected,
        showTurnAttachmentPolicy: () =>
          Effect.succeed({
            error: {
              code: "resource_not_found",
              message: "No Session has this identifier.",
              retryable: false,
            },
            ok: false,
          }),
      }),
    );
    const capture = createIo();
    assert.notEqual(await cli(sendArguments(png), "0.0.0", capture.io), 0);
    assert.match(capture.stderr.join(""), /resource_not_found/u);
  });
});

void test("turn send without files reads no policy and sends no attachments field", async () => {
  let policyReads = 0;
  let sendInput: object = {};
  const cli = makeTestCli(
    makeDependencies({
      sendTurn: (input) => {
        sendInput = input;
        return Effect.succeed({ ok: true, value: sendResult });
      },
      showTurnAttachmentPolicy: () => {
        policyReads += 1;
        return Effect.succeed({ ok: true, value: attachmentPolicy() });
      },
    }),
  );
  assert.equal(await cli(sendArguments(), "0.0.0", createIo().io), 0);
  assert.equal(policyReads, 0);
  assert.equal("attachments" in sendInput, false);
});
