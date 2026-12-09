/*
 * The whole inbox scope, through the CLI: the leaves run from the approval
 * module, which owns the decision code they share, and this folder holds the
 * client they call.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type {
  Approval,
  InboxItem,
  InboxRespondParameters,
  InboxRespondResult,
  RemoteNodeRecord,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  type CliDependencies,
  type CliDependencyResolver,
  type CliIo,
  makeCli,
} from "../index.js";
import type { CliNodeResult } from "../local-node/index.js";
import { testEnvironment } from "../testing/cli.js";

const at = "2026-10-03T12:00:00.000Z";
const later = "2026-10-03T12:05:00.000Z";
const digest = `sha256:${"d".repeat(64)}`;
const principalId = "actor_local_user";
const approvalId = `approval_${"b".repeat(32)}`;
const approvalItemId = `inbox_${"b".repeat(32)}`;
const finishedItemId = `inbox_${"a".repeat(32)}`;
const strangerItemId = `inbox_${"c".repeat(32)}`;

/** An approval that waits on Node B. */
const approval = {
  approvalId,
  createdAt: at,
  executor: "codex-cli",
  expiresAt: "2026-10-03T12:10:00.000Z",
  forSessionOffered: false,
  kind: "command",
  requestDigest: digest,
  revision: "1",
  schemaVersion: "maia.approval/v1",
  sessionId: `session_${"b".repeat(32)}`,
  status: "pending",
  summary: "touch /tmp/outside",
  turnId: `turn_${"b".repeat(32)}`,
  workspaceId: `workspace_${"b".repeat(32)}`,
} as const satisfies Approval;
const approvalItem = {
  approvalId,
  createdAt: at,
  itemId: approvalItemId,
  kind: "approval",
  principalId,
  revision: "1",
  schemaVersion: "maia.inbox/v1",
  sessionId: approval.sessionId,
  state: "open",
  turnId: approval.turnId,
  updatedAt: at,
} as const satisfies InboxItem;
/** A result that waits on Node A. */
const finishedItem = {
  createdAt: later,
  itemId: finishedItemId,
  kind: "finished_session",
  principalId,
  revision: "1",
  schemaVersion: "maia.inbox/v1",
  sessionId: `session_${"a".repeat(32)}`,
  state: "open",
  updatedAt: later,
} as const satisfies InboxItem;

const receiptOf = (
  method: string,
  commandId: string,
  target: { readonly id: string; readonly type: string },
) =>
  ({
    actorId: principalId,
    aggregateRevision: "2",
    commandId,
    createdAt: later,
    eventCursor: "4",
    method,
    receiptId: `receipt_${commandId}`,
    schemaVersion: 1,
    state: "succeeded",
    target,
    updatedAt: later,
  }) as const;

const refusal = (code: string, message: string) => ({
  error: { code, message, retryable: false },
  ok: false as const,
});

/** The Node's conflict: retryable, for an item that moved and for one that cannot take the change. */
const conflict = (message: string) => ({
  error: { code: "storage_conflict", message, retryable: true },
  ok: false as const,
});

const record = (name: string): RemoteNodeRecord => ({
  createdAt: at,
  executors: [],
  host: `ubuntu@${name}.example.com`,
  launcherPath: "/home/u/.maia/profiles/default/bridge",
  maiaVersion: "0.1.0-nightly.20261023.1",
  name,
  profile: "default",
  releaseId: "0.1.0-nightly.20261023.1-abcdefabcdef",
  revision: "1",
  root: "/home/u/.maia",
  schemaVersion: "maia.remote-node/v1",
  state: "ready",
  unitName: "maia-node-default.service",
  updatedAt: at,
});

/** What the fleet's Nodes did: each call, each answer sent and each receipt written on a Node. */
type Ledger = {
  readonly answers: InboxRespondParameters[];
  readonly calls: string[];
  readonly receipts: string[];
};

const notFound = () =>
  refusal("resource_not_found", "The inbox item was not found.");

type TestNode = {
  readonly ledger: Ledger;
  /**
   * Each item moves to revision 2 right after its second read, as when another
   * client changed it: the first read finds the Node that holds the item, the
   * second is the command's own.
   */
  readonly movesAfterShow?: boolean;
  readonly name: string;
  readonly pending: readonly Approval[];
  readonly seed: readonly InboxItem[];
};

/**
 * One test Node's inbox of the one principal: a call changes this Node's
 * items and no other Node's, an answer settles the item and writes one
 * receipt here, and an item of another principal or another Node reads as
 * not found. A settle compares the revision, as the Node does.
 */
const testNode = ({
  ledger,
  movesAfterShow = false,
  name,
  pending,
  seed,
}: TestNode): Partial<CliDependencies> => {
  const items = new Map(seed.map((item) => [item.itemId, item]));
  let reads = 0;
  const reply = <TValue>(
    operation: string,
    result: () => CliNodeResult<TValue>,
  ) =>
    Effect.sync(() => {
      ledger.calls.push(`${name} ${operation}`);
      return result();
    });
  const held = (itemId: string) => items.get(itemId);
  return {
    listInbox: (input) =>
      reply("inbox.list", () => ({
        ok: true,
        value: {
          items: [...items.values()].filter(
            ({ state }) => state === (input.state ?? "open"),
          ),
          method: "inbox.list",
        },
      })),
    respondToInboxItem: (input) =>
      reply(
        `inbox.respond ${input.itemId}`,
        (): CliNodeResult<InboxRespondResult> => {
          ledger.answers.push(input);
          const item = held(input.itemId);
          const request = pending.find(
            (candidate) => candidate.approvalId === item?.approvalId,
          );
          if (item === undefined || request === undefined) return notFound();
          if (item.state === "settled")
            return refusal("approval_closed", "The request is already closed.");
          if (request.requestDigest !== input.requestDigest)
            return refusal("approval_stale", "The request changed.");
          const settled = {
            ...item,
            revision: "2",
            state: "settled",
            updatedAt: later,
          } as const;
          items.set(item.itemId, settled);
          ledger.receipts.push(`${name} ${input.commandId}`);
          return {
            ok: true,
            value: {
              approval: {
                ...request,
                resolution: { actorId: principalId, resolvedAt: later },
                revision: "2",
                status: "approved",
              },
              commandId: input.commandId,
              delivery: "new",
              item: settled,
              method: "inbox.respond",
              receipt: receiptOf("inbox.respond", input.commandId, {
                id: request.approvalId,
                type: "approval",
              }),
            },
          };
        },
      ),
    settleInboxItem: (input) =>
      reply(`inbox.settle ${input.itemId}`, () => {
        const item = held(input.itemId);
        if (item === undefined) return notFound();
        if (item.state === "settled")
          return conflict("The inbox item is settled.");
        if (item.revision !== input.expectedRevision)
          return conflict("The inbox item changed.");
        const settled = {
          ...item,
          revision: "2",
          state: "settled",
          updatedAt: later,
        } as const;
        items.set(item.itemId, settled);
        ledger.receipts.push(`${name} ${input.commandId}`);
        return {
          ok: true,
          value: {
            commandId: input.commandId,
            delivery: "new",
            item: settled,
            method: "inbox.settle",
            receipt: receiptOf("inbox.settle", input.commandId, {
              id: item.itemId,
              type: "inbox_item",
            }),
          },
        };
      }),
    showInboxItem: ({ itemId }) =>
      reply(`inbox.show ${itemId}`, () => {
        const item = held(itemId);
        if (item === undefined) return notFound();
        const request = pending.find(
          (candidate) => candidate.approvalId === item.approvalId,
        );
        reads += 1;
        if (movesAfterShow && reads === 2)
          items.set(itemId, { ...item, revision: "2" });
        return {
          ok: true,
          value: {
            ...(request === undefined ? {} : { approval: request }),
            item,
            method: "inbox.show",
          },
        };
      }),
    snoozeInboxItem: (input) =>
      reply(`inbox.snooze ${input.itemId}`, () => {
        const item = held(input.itemId);
        if (item === undefined) return notFound();
        if (item.revision !== input.expectedRevision)
          return conflict("The inbox item changed.");
        const snoozed = {
          ...item,
          revision: "2",
          snoozedUntil: input.until,
          state: "snoozed",
          updatedAt: later,
        } as const;
        items.set(item.itemId, snoozed);
        return {
          ok: true,
          value: {
            commandId: input.commandId,
            delivery: "new",
            item: snoozed,
            method: "inbox.snooze",
            receipt: receiptOf("inbox.snooze", input.commandId, {
              id: item.itemId,
              type: "inbox_item",
            }),
          },
        };
      }),
  };
};

/** Node A is this machine's Node; Node B registers on it. */
const fleet = (movesAfterShow = false) => {
  const ledger: Ledger = { answers: [], calls: [], receipts: [] };
  const nodes = new Map<string, Partial<CliDependencies>>([
    [
      "local",
      testNode({
        ledger,
        movesAfterShow,
        name: "node-a",
        pending: [],
        seed: [finishedItem],
      }),
    ],
    [
      "node-b",
      testNode({
        ledger,
        name: "node-b",
        pending: [approval],
        seed: [approvalItem],
      }),
    ],
  ]);
  const resolver: CliDependencyResolver = (_profile, remote) =>
    (remote === undefined
      ? {
          ...nodes.get("local"),
          listRemoteNodes: () =>
            Effect.succeed({
              ok: true as const,
              value: { method: "node.remote.list", nodes: [record("node-b")] },
            }),
        }
      : (nodes.get(remote.name) ?? {})) as CliDependencies;
  return { ledger, resolver };
};

/** Runs one invocation; `person` is the reply a terminal gives to a prompt, or none at a script. */
const invoke = (
  resolver: CliDependencyResolver,
  argv: readonly string[],
  person?: string,
) => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    ...(person === undefined
      ? {}
      : { interactive: true, prompt: () => Effect.succeed(person) }),
    stderr: (text) => stderr.push(text),
    stdout: (text) => stdout.push(text),
  };
  return Effect.runPromise(
    makeCli(resolver)(argv, "0.0.0", io).pipe(
      Effect.provide(testEnvironment([])),
      Effect.map((code) => ({
        code,
        stderr: stderr.join(""),
        stdout: stdout.join(""),
      })),
    ),
  );
};

const listed = (stdout: string): readonly (InboxItem & { node: string })[] =>
  (
    JSON.parse(stdout) as {
      readonly result: {
        readonly result: { readonly items: (InboxItem & { node: string })[] };
      };
    }
  ).result.result.items;

void test("inbox list merges every Node's open items, newest first, each labeled with its Node", async () => {
  const { ledger, resolver } = fleet();
  const output = await invoke(resolver, ["--json", "inbox", "list"]);
  assert.equal(output.code, 0);
  assert.deepEqual(
    listed(output.stdout).map(({ itemId, node }) => [node, itemId]),
    [
      ["local", finishedItemId],
      ["node-b", approvalItemId],
    ],
  );
  assert.deepEqual(ledger.calls.toSorted(), [
    "node-a inbox.list",
    "node-b inbox.list",
  ]);
});

void test("an approval created on Node B is answered with A and B connected: one receipt on B, none on A, and the settled item leaves the list", async () => {
  const { ledger, resolver } = fleet();
  const answered = await invoke(
    resolver,
    ["--json", "inbox", "approve", approvalItemId, "--command-id", "approve-1"],
    "y",
  );
  assert.equal(answered.code, 0, answered.stderr);
  assert.deepEqual(
    ledger.calls.filter((call) => call.includes("inbox.respond")),
    [`node-b inbox.respond ${approvalItemId}`],
  );
  assert.deepEqual(ledger.receipts, ["node-b approve-1"]);

  const { stdout: openOutput } = await invoke(resolver, [
    "--json",
    "inbox",
    "list",
  ]);
  const open = listed(openOutput);
  assert.deepEqual(
    open.map(({ itemId }) => itemId),
    [finishedItemId],
  );
  const { stdout: settledOutput } = await invoke(resolver, [
    "--json",
    "inbox",
    "list",
    "--state",
    "settled",
  ]);
  const settled = listed(settledOutput);
  assert.deepEqual(
    settled.map(({ itemId, node, state }) => [node, itemId, state]),
    [["node-b", approvalItemId, "settled"]],
  );
});

void test("an answer binds the digest of the request the person read", async () => {
  const { ledger, resolver } = fleet();
  const output = await invoke(
    resolver,
    [
      "inbox",
      "deny",
      approvalItemId,
      "--reason",
      "Not now.",
      "--command-id",
      "deny-1",
    ],
    "n",
  );
  assert.equal(output.code, 0, output.stderr);
  assert.match(output.stderr, /touch \/tmp\/outside/u);
  assert.deepEqual(ledger.answers, [
    {
      commandId: "deny-1",
      decision: "deny",
      itemId: approvalItemId,
      reason: "Not now.",
      requestDigest: digest,
    },
  ]);
  assert.deepEqual(ledger.receipts, ["node-b deny-1"]);
});

void test("approve refuses a script and answers nothing when the person declines", async () => {
  const { ledger, resolver } = fleet();
  const script = await invoke(resolver, [
    "--json",
    "inbox",
    "approve",
    approvalItemId,
  ]);
  assert.equal(script.code, 77);
  assert.match(
    script.stderr,
    /"permission_denied".*Only a person can approve/u,
  );
  assert.doesNotMatch(script.stderr, /"usage"/u);
  assert.ok(
    ledger.calls.every((call) => call.includes(" inbox.show ")),
    "only the lookup of the Node that holds the item ran",
  );
  const declined = await invoke(
    resolver,
    ["--json", "inbox", "approve", approvalItemId],
    "n",
  );
  assert.notEqual(declined.code, 0);
  assert.deepEqual(
    ledger.calls.filter((call) => call.includes("inbox.respond")),
    [],
  );
  assert.deepEqual(ledger.receipts, []);
});

void test("an item no Node holds is refused on show and on answer, and nothing is sent", async () => {
  const { ledger, resolver } = fleet();
  const shown = await invoke(resolver, [
    "--json",
    "inbox",
    "show",
    strangerItemId,
  ]);
  assert.equal(shown.code, 66);
  const answered = await invoke(
    resolver,
    ["--json", "inbox", "approve", strangerItemId],
    "y",
  );
  assert.equal(answered.code, 66);
  assert.deepEqual(
    ledger.calls.filter((call) => call.includes("inbox.respond")),
    [],
  );
  assert.deepEqual(ledger.receipts, []);
});

void test("a request that was already answered is refused with no second receipt", async () => {
  const { ledger, resolver } = fleet();
  const first = await invoke(
    resolver,
    ["--json", "inbox", "approve", approvalItemId, "--command-id", "approve-1"],
    "y",
  );
  assert.equal(first.code, 0, first.stderr);
  const second = await invoke(
    resolver,
    ["--json", "inbox", "approve", approvalItemId, "--command-id", "approve-2"],
    "y",
  );
  assert.notEqual(second.code, 0);
  assert.deepEqual(ledger.receipts, ["node-b approve-1"]);
});

const SETTLE = ["inbox", "settle", finishedItemId];
const settleCalls = (ledger: Ledger): readonly string[] =>
  ledger.calls
    .filter((call) => !call.endsWith("inbox.list"))
    .map((call) => call.replace(` ${finishedItemId}`, ""));
/** What the CLI says first: the Node it found the item on, by one read of the item on each Node. */
const HELD = `node: local (holds ${finishedItemId})\n`;
/** Node A's part of one invocation, from the read that found the item there. */
const onHolder = (ledger: Ledger, from: number): readonly string[] =>
  settleCalls(ledger)
    .slice(from)
    .filter((call) => call.startsWith("node-a "));

void test("settle without --expected-revision reads the item's revision, then settles at it", async () => {
  const { ledger, resolver } = fleet();
  const settled = await invoke(resolver, SETTLE);
  assert.equal(settled.code, 0, settled.stderr);
  assert.deepEqual(onHolder(ledger, 0), [
    "node-a inbox.show",
    "node-a inbox.show",
    "node-a inbox.settle",
  ]);
  assert.equal(ledger.receipts.length, 1);
});

void test("settle of an item that moves between the read and the settle names the command to run again", async () => {
  const { ledger, resolver } = fleet(true);
  const moved = await invoke(resolver, SETTLE);
  assert.equal(moved.code, 75);
  assert.equal(
    moved.stderr,
    `${HELD}maia: The revision changed after this command read it (1, now 2). Run 'maia inbox settle ${finishedItemId}' again.\n`,
  );
  assert.deepEqual(onHolder(ledger, 0), [
    "node-a inbox.show",
    "node-a inbox.show",
    "node-a inbox.settle",
    "node-a inbox.show",
  ]);
  assert.deepEqual(ledger.receipts, []);
});

void test("settle keeps the Node's message for a conflict that left the revision unchanged, and at a named stale revision", async () => {
  const { ledger, resolver } = fleet();
  const stale = await invoke(resolver, [...SETTLE, "--expected-revision", "0"]);
  assert.equal(stale.code, 75);
  assert.equal(stale.stderr, `${HELD}maia: The inbox item changed.\n`);
  assert.deepEqual(onHolder(ledger, 0), [
    "node-a inbox.show",
    "node-a inbox.settle",
  ]);
  await invoke(resolver, SETTLE);
  const again = await invoke(resolver, SETTLE);
  assert.equal(again.code, 75);
  assert.equal(again.stderr, `${HELD}maia: The inbox item is settled.\n`);
  assert.equal(ledger.receipts.length, 1);
});

void test("snooze without --expected-revision reads the item's revision and names itself when the item moved", async () => {
  const SNOOZE = ["inbox", "snooze", finishedItemId, "--until", later];
  const still = fleet();
  const snoozed = await invoke(still.resolver, SNOOZE);
  assert.equal(snoozed.code, 0, snoozed.stderr);
  assert.deepEqual(onHolder(still.ledger, 0), [
    "node-a inbox.show",
    "node-a inbox.show",
    "node-a inbox.snooze",
  ]);
  const { ledger, resolver } = fleet(true);
  const moved = await invoke(resolver, SNOOZE);
  assert.equal(moved.code, 75);
  assert.equal(
    moved.stderr,
    `${HELD}maia: The revision changed after this command read it (1, now 2). Run 'maia inbox snooze ${finishedItemId} --until ${later}' again.\n`,
  );
  assert.deepEqual(onHolder(ledger, 0), [
    "node-a inbox.show",
    "node-a inbox.show",
    "node-a inbox.snooze",
    "node-a inbox.show",
  ]);
});

void test("settle names the revision read and runs on the Node that holds the item", async () => {
  const { ledger, resolver } = fleet();
  const retry = await invoke(resolver, [
    "--json",
    "inbox",
    "settle",
    finishedItemId,
    "--command-id",
    "settle-1",
  ]);
  assert.equal(retry.code, 64);
  assert.deepEqual(ledger.receipts, []);
  const settled = await invoke(resolver, [
    "--json",
    "inbox",
    "settle",
    finishedItemId,
    "--expected-revision",
    "1",
    "--command-id",
    "settle-1",
  ]);
  assert.equal(settled.code, 0, settled.stderr);
  assert.deepEqual(ledger.receipts, ["node-a settle-1"]);
  const snooze = await invoke(resolver, [
    "--json",
    "inbox",
    "snooze",
    finishedItemId,
    "--expected-revision",
    "2",
  ]);
  assert.equal(snooze.code, 64);
  assert.match(snooze.stderr, /--until/u);
});

void test("an answer to a secret request is refused with the command that sets the secret, and nothing is sent", async () => {
  const secretItemId = `inbox_${"e".repeat(32)}`;
  const ledger: Ledger = { answers: [], calls: [], receipts: [] };
  const local = testNode({
    ledger,
    name: "node-a",
    pending: [],
    seed: [
      {
        createdAt: at,
        itemId: secretItemId,
        kind: "secret_request",
        principalId,
        revision: "1",
        schemaVersion: "maia.inbox/v1",
        secretName: "deploy_key",
        sessionId: `session_${"e".repeat(32)}`,
        state: "open",
        updatedAt: at,
      },
    ],
  });
  const resolver: CliDependencyResolver = () => local as CliDependencies;
  const outputs = await Promise.all(
    [["approve"], ["deny"], ["answer", "--text", "not-a-real-secret-0000"]].map(
      ([verb = "", ...rest]) =>
        invoke(resolver, ["--json", "inbox", verb, secretItemId, ...rest], "y"),
    ),
  );
  outputs.forEach((output) => {
    assert.equal(output.code, 64, output.stderr);
    assert.match(output.stderr, /maia secret set deploy_key/u);
  });
  assert.deepEqual(
    ledger.calls.filter((call) => call.includes("inbox.respond")),
    [],
  );
  assert.deepEqual(ledger.answers, []);
  assert.deepEqual(ledger.receipts, []);
});

/** B4: a bot proposed a change, which waits for the person as a confirmation item. */
const proposalItemId = `inbox_${"f".repeat(32)}`;
const botId = "principal_front_desk";
const proposalDigest = `sha256:${"e".repeat(64)}`;
const proposal = {
  createdAt: at,
  expiresAt: "2026-10-04T12:00:00.000Z",
  // A bot wrote this text: a bidi override and a C1 control must reach the terminal escaped.
  input: {
    commandId: `command_${"f".repeat(32)}`,
    expectedRevision: "3",
    sessionId: `session_${"f".repeat(32)}`,
    summary: "done\u202E\u009B",
  },
  inputDigest: "c".repeat(64),
  itemId: proposalItemId,
  operation: "session.archive",
  principalId: botId,
  principalName: "front-desk",
  requestDigest: proposalDigest,
  revision: "3",
  status: "pending",
  targets: [{ id: `session_${"f".repeat(32)}`, type: "session" }],
} as const;
const proposalItem = {
  botName: "front-desk",
  createdAt: at,
  itemId: proposalItemId,
  kind: "confirmation",
  principalId,
  revision: "1",
  schemaVersion: "maia.inbox/v1",
  sessionId: proposal.input.sessionId,
  state: "open",
  updatedAt: at,
} as const satisfies InboxItem;

/** One Node that holds the proposal and records each answer the CLI sends. */
const proposalNode = () => {
  const answers: InboxRespondParameters[] = [];
  const local: Partial<CliDependencies> = {
    respondToInboxItem: (input) =>
      Effect.sync(() => {
        answers.push(input);
        const status = input.decision === "approve" ? "confirmed" : "denied";
        return {
          ok: true as const,
          value: {
            commandId: input.commandId,
            confirmation: {
              ...proposal,
              resolution: {
                actorId: principalId,
                ...(input.reason === undefined ? {} : { reason: input.reason }),
                resolvedAt: later,
              },
              status,
            },
            delivery: "new",
            item: { ...proposalItem, revision: "2", state: "settled" },
            method: "inbox.respond",
            receipt: {
              ...receiptOf("inbox.respond", input.commandId, {
                id: proposalItemId,
                type: "inbox_item",
              }),
              proposedBy: botId,
            },
          } satisfies InboxRespondResult,
        };
      }),
    showInboxItem: () =>
      Effect.succeed({
        ok: true as const,
        value: {
          confirmation: proposal,
          item: proposalItem,
          method: "inbox.show" as const,
        },
      }),
  };
  const resolver: CliDependencyResolver = () => local as CliDependencies;
  return { answers, resolver };
};

void test("inbox approve on a bot's proposal shows it, asks the person, and confirms the exact proposal read", async () => {
  const { answers, resolver } = proposalNode();
  const output = await invoke(
    resolver,
    [
      "--json",
      "inbox",
      "approve",
      proposalItemId,
      "--command-id",
      "command_person",
    ],
    "y",
  );
  assert.equal(output.code, 0, output.stderr);
  assert.deepEqual(answers, [
    {
      commandId: "command_person",
      decision: "approve",
      itemId: proposalItemId,
      requestDigest: proposalDigest,
    },
  ]);
  assert.match(
    output.stderr,
    /session\.archive\tpending\tproposed by front-desk \(principal_front_desk\)/u,
  );
  assert.match(output.stderr, /done\\u202E\\u009B/u);
  assert.doesNotMatch(output.stderr, /[\u202E\u009B]/u);
  const shown = JSON.parse(output.stdout) as {
    readonly result: { readonly result: InboxRespondResult };
  };
  assert.equal(shown.result.result.receipt.actorId, principalId);
  assert.equal(shown.result.result.receipt.proposedBy, botId);
});

void test("a bot's proposal is confirmed by nothing but a person's yes: a no, a script and an answer send nothing", async () => {
  const { answers, resolver } = proposalNode();
  const declined = await invoke(
    resolver,
    ["--json", "inbox", "approve", proposalItemId],
    "n",
  );
  assert.notEqual(declined.code, 0);
  assert.match(declined.stderr, /Nothing confirmed/u);
  const scripted = await invoke(resolver, [
    "--json",
    "inbox",
    "approve",
    proposalItemId,
  ]);
  assert.notEqual(scripted.code, 0);
  const answered = await invoke(
    resolver,
    ["--json", "inbox", "answer", proposalItemId, "--text", "yes"],
    "y",
  );
  assert.equal(answered.code, 64, answered.stderr);
  assert.match(answered.stderr, /approve it or deny it/u);
  assert.deepEqual(answers, []);
});

void test("inbox deny on a bot's proposal refuses it without a prompt", async () => {
  const { answers, resolver } = proposalNode();
  const output = await invoke(
    resolver,
    ["--json", "inbox", "deny", proposalItemId, "--command-id", "command_no"],
    "n",
  );
  assert.equal(output.code, 0, output.stderr);
  assert.deepEqual(answers, [
    {
      commandId: "command_no",
      decision: "deny",
      itemId: proposalItemId,
      requestDigest: proposalDigest,
    },
  ]);
});

void test("inbox deny on a bot's proposal sends the person's reason and prints it with the decision", async () => {
  const { answers, resolver } = proposalNode();
  const reason = "Not now: the docs stay.";
  const output = await invoke(
    resolver,
    [
      "inbox",
      "deny",
      proposalItemId,
      "--reason",
      reason,
      "--command-id",
      "command_no",
    ],
    "n",
  );
  assert.equal(output.code, 0, output.stderr);
  assert.deepEqual(answers, [
    {
      commandId: "command_no",
      decision: "deny",
      itemId: proposalItemId,
      reason,
      requestDigest: proposalDigest,
    },
  ]);
  assert.match(
    output.stdout,
    /session\.archive\tdenied\tproposed by front-desk/u,
  );
  assert.match(output.stdout, /\n {2}reason: Not now: the docs stay\.\n/u);
});
