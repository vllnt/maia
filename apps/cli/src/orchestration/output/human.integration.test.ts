import assert from "node:assert/strict";
import test from "node:test";

import type { OrchestrationInboxCheckResult } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { makeTestCli } from "../../testing/cli.js";
import { captureIo, makeDependencies } from "../testing/dependencies.js";
import {
  inboxCheckArguments,
  mailbox,
  pendingDelivery,
} from "../testing/inbox.js";

const inboxCheckResult = (
  items: OrchestrationInboxCheckResult["items"] = [],
  ownerMailbox: OrchestrationInboxCheckResult["mailbox"] = mailbox,
): OrchestrationInboxCheckResult => ({
  items,
  mailbox: ownerMailbox,
  method: "run.inbox.check",
});

const compactInboxKeys = [
  "command",
  "count",
  "items",
  "mailboxId",
  "mailboxRevision",
  "owner",
  "runId",
] as const;

const compactItemKeys = [
  "body",
  "deliveryId",
  "mailboxId",
  "sequence",
  "subject",
  "type",
] as const;

const wrapLegacyInboxJson = (value: OrchestrationInboxCheckResult): string =>
  `${JSON.stringify({
    ok: true,
    result: { command: "run.inbox.check", result: value },
  })}\n`;

void test("prints a compact deterministic empty inbox check JSON projection", async () => {
  const value = inboxCheckResult();
  const captured: unknown[] = [];
  const cli = makeTestCli(
    makeDependencies({
      checkRunInbox: (input) => {
        captured.push(input);
        return Effect.succeed({ ok: true, value });
      },
    }),
  );
  const capture = captureIo();
  assert.equal(await cli([...inboxCheckArguments], "0.0.0", capture.io), 0);
  const output = capture.stdout.join("");
  const parsed = JSON.parse(output) as {
    readonly ok: true;
    readonly result: Record<string, unknown>;
  };
  assert.equal(Buffer.byteLength(output, "utf8") <= 512, true);
  assert.ok(
    Buffer.byteLength(output, "utf8") <=
      Math.floor(Buffer.byteLength(wrapLegacyInboxJson(value), "utf8") * 0.75),
  );
  assert.deepEqual(Object.keys(parsed.result), [...compactInboxKeys]);
  assert.deepEqual(parsed, {
    ok: true,
    result: {
      command: "run.inbox.check",
      count: 0,
      items: [],
      mailboxId: "mailbox_dispatch",
      mailboxRevision: "1",
      owner: { id: "dispatch_01", kind: "dispatch" },
      runId: "run_01",
    },
  });
  assert.doesNotMatch(
    output,
    /schemaVersion|method|contentBytes|deliveryCount|headSequence|createdAt|updatedAt|attemptCount|firstDeliveredAt|lastDeliveredAt|digest|socket|token|\/Users\/|profile/u,
  );
  assert.equal("mailboxId" in parsed.result, true);
  assert.deepEqual(captured, [
    {
      coordinatorEpoch: 1,
      limit: 8,
      owner: { id: "dispatch_01", kind: "dispatch" },
      runId: "run_01",
    },
  ]);
  assert.deepEqual(capture.stderr, []);
});

void test("retains body and delivery order for all four inbox types", async () => {
  const items = [
    pendingDelivery("delivery_dispatch", "dispatch", { sequence: "1" }),
    pendingDelivery("delivery_question", "question", {
      body: "Choose a path",
      mailboxId: "mailbox_run",
      recipientId: "run_01",
      recipientKind: "run",
      sequence: "2",
      subject: "Decision",
    }),
    pendingDelivery("delivery_reply", "reply", {
      body: "Use the bounded path",
      sequence: "3",
      subject: "Answer",
    }),
    pendingDelivery("delivery_settled", "dispatch-settled", {
      body: "Dispatch settled",
      mailboxId: "mailbox_run",
      recipientId: "run_01",
      recipientKind: "run",
      sequence: "4",
      subject: "Settled",
    }),
  ] as const;
  const value = inboxCheckResult([...items]);
  const cli = makeTestCli(
    makeDependencies({
      checkRunInbox: () => Effect.succeed({ ok: true, value }),
    }),
  );
  const capture = captureIo();
  assert.equal(await cli([...inboxCheckArguments], "0.0.0", capture.io), 0);
  const output = capture.stdout.join("");
  assert.equal(Buffer.byteLength(output, "utf8") <= 64 * 1024, true);
  assert.ok(
    Buffer.byteLength(output, "utf8") <=
      Math.floor(Buffer.byteLength(wrapLegacyInboxJson(value), "utf8") * 0.75),
  );
  const parsed = JSON.parse(output) as {
    readonly result: {
      readonly count: number;
      readonly items: readonly Record<string, unknown>[];
    };
  };
  assert.equal(parsed.result.count, 4);
  assert.deepEqual(
    parsed.result.items.map((item) => Object.keys(item)),
    items.map(() => [...compactItemKeys]),
  );
  assert.deepEqual(parsed.result.items, [
    {
      body: "Dispatch work",
      deliveryId: "delivery_dispatch",
      mailboxId: "mailbox_dispatch",
      sequence: "1",
      subject: "Work",
      type: "dispatch",
    },
    {
      body: "Choose a path",
      deliveryId: "delivery_question",
      mailboxId: "mailbox_run",
      sequence: "2",
      subject: "Decision",
      type: "question",
    },
    {
      body: "Use the bounded path",
      deliveryId: "delivery_reply",
      mailboxId: "mailbox_dispatch",
      sequence: "3",
      subject: "Answer",
      type: "reply",
    },
    {
      body: "Dispatch settled",
      deliveryId: "delivery_settled",
      mailboxId: "mailbox_run",
      sequence: "4",
      subject: "Settled",
      type: "dispatch-settled",
    },
  ]);
  assert.doesNotMatch(
    output,
    /schemaVersion|method|contentBytes|deliveryCount|headSequence|attemptCount|digest/u,
  );
});

void test("prints human TSV header and one stable line per delivery", async () => {
  const cli = makeTestCli(
    makeDependencies({
      checkRunInbox: () =>
        Effect.succeed({
          ok: true,
          value: inboxCheckResult([
            pendingDelivery("delivery_dispatch", "dispatch"),
            pendingDelivery("delivery_reply", "reply", {
              sequence: "2",
              subject: "Answer",
            }),
          ]),
        }),
    }),
  );
  const capture = captureIo();
  assert.equal(
    await cli(
      [
        "run",
        "inbox",
        "check",
        "--run",
        "run_01",
        "--owner",
        "dispatch",
        "--owner-id",
        "dispatch_01",
        "--coordinator-epoch",
        "1",
      ],
      "0.0.0",
      capture.io,
    ),
    0,
  );
  assert.equal(
    capture.stdout.join(""),
    [
      "run.inbox.check\trun_01\tdispatch\tdispatch_01\t2\t1",
      "delivery_dispatch\t1\tdispatch\tWork",
      "delivery_reply\t2\treply\tAnswer",
      "",
    ].join("\n"),
  );
  assert.doesNotMatch(capture.stdout.join(""), /\{|schemaVersion|method/u);
  const empty = captureIo();
  const emptyCli = makeTestCli(
    makeDependencies({
      checkRunInbox: () =>
        Effect.succeed({ ok: true, value: inboxCheckResult() }),
    }),
  );
  assert.equal(
    await emptyCli(
      [
        "run",
        "inbox",
        "check",
        "--run",
        "run_01",
        "--owner",
        "dispatch",
        "--owner-id",
        "dispatch_01",
        "--coordinator-epoch",
        "1",
      ],
      "0.0.0",
      empty.io,
    ),
    0,
  );
  assert.equal(
    empty.stdout.join(""),
    "run.inbox.check\trun_01\tdispatch\tdispatch_01\t0\t1\n",
  );
});

void test("sanitizes only the human TSV inbox subject while keeping JSON lossless", async () => {
  const hostileSubject = `hello\tworld\nmore\r${String.fromCodePoint(27)}]0;owned${String.fromCodePoint(7)}\nforged${String.fromCodePoint(127)}${String.fromCodePoint(159)}${String.fromCodePoint(8232)}${String.fromCodePoint(8233)}x`;
  const hostileBody = "Dispatch\twork\nmore";
  const humanArguments = [
    "run",
    "inbox",
    "check",
    "--run",
    "run_01",
    "--owner",
    "dispatch",
    "--owner-id",
    "dispatch_01",
    "--coordinator-epoch",
    "1",
  ] as const;
  const hostileCli = makeTestCli(
    makeDependencies({
      checkRunInbox: () =>
        Effect.succeed({
          ok: true,
          value: inboxCheckResult([
            pendingDelivery("delivery_dispatch", "dispatch", {
              body: hostileBody,
              subject: hostileSubject,
            }),
          ]),
        }),
    }),
  );
  const human = captureIo();
  assert.equal(await hostileCli([...humanArguments], "0.0.0", human.io), 0);
  const humanOutput = human.stdout.join("");
  const humanLines = humanOutput.split("\n");
  assert.equal(humanLines.length, 3);
  assert.equal(humanLines[2], "");
  assert.equal(
    humanLines[0],
    "run.inbox.check\trun_01\tdispatch\tdispatch_01\t1\t1",
  );
  const itemColumns = (humanLines[1] ?? "").split("\t");
  assert.equal(itemColumns.length, 4);
  assert.deepEqual(itemColumns.slice(0, 3), [
    "delivery_dispatch",
    "1",
    "dispatch",
  ]);
  assert.equal(itemColumns[3]?.includes("�"), true);
  assert.equal(humanOutput.includes("\tworld"), false);
  assert.equal(humanOutput.includes("\nforged"), false);
  assert.equal(humanOutput.includes("\r"), false);
  assert.equal(humanOutput.includes(String.fromCodePoint(27)), false);
  assert.equal(humanOutput.includes(String.fromCodePoint(7)), false);
  assert.equal(humanOutput.includes(String.fromCodePoint(127)), false);
  assert.equal(humanOutput.includes(String.fromCodePoint(159)), false);
  assert.equal(humanOutput.includes(String.fromCodePoint(8232)), false);
  assert.equal(humanOutput.includes(String.fromCodePoint(8233)), false);

  const json = captureIo();
  assert.equal(
    await hostileCli(["--json", ...humanArguments], "0.0.0", json.io),
    0,
  );
  const parsed = JSON.parse(json.stdout.join("")) as {
    readonly result: {
      readonly items: readonly {
        readonly body: string;
        readonly subject: string;
      }[];
    };
  };
  assert.equal(parsed.result.items.length, 1);
  assert.equal(parsed.result.items[0]?.body, hostileBody);
  assert.equal(parsed.result.items[0]?.subject, hostileSubject);

  const work = captureIo();
  const workCli = makeTestCli(
    makeDependencies({
      checkRunInbox: () =>
        Effect.succeed({
          ok: true,
          value: inboxCheckResult([
            pendingDelivery("delivery_dispatch", "dispatch"),
          ]),
        }),
    }),
  );
  assert.equal(await workCli([...humanArguments], "0.0.0", work.io), 0);
  const workOutput = work.stdout.join("");
  assert.equal(
    workOutput,
    [
      "run.inbox.check\trun_01\tdispatch\tdispatch_01\t1\t1",
      "delivery_dispatch\t1\tdispatch\tWork",
      "",
    ].join("\n"),
  );
  const workSubject = (workOutput.split("\n")[1] ?? "").split("\t")[3];
  assert.equal(workSubject, "Work");
  assert.equal(Buffer.byteLength(workSubject ?? "", "utf8"), 4);
});
