import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";
import { TestClock } from "effect/testing";

import { makeFakeNode } from "../testing/fake-node.js";

import {
  connectionsFor,
  type CreationDraft,
  type CreationOutcome,
  creationOutcomeDetail,
  detectExecutors,
  executorStatuses,
  listCreationConnections,
  listExecutionWorkspaces,
  makeSessionCreation,
  MAX_CREATION_BATCH,
  previewDigest,
} from "./creation.js";

const fixture = {
  connections: 2,
  projectsPerWorkspace: 1,
  sessionsPerProject: 0,
  workspaces: 4,
};

const draft = (
  text: string,
  extra: Partial<CreationDraft> = {},
): CreationDraft => ({
  executor: "codex-cli",
  mode: "bulk",
  projectId: "project_3",
  text,
  ...extra,
});

const collect = () => {
  const reports: (readonly CreationOutcome[])[] = [];
  return {
    report: (outcomes: readonly CreationOutcome[]) =>
      Effect.sync(() => {
        reports.push(outcomes);
      }),
    reports,
  };
};

void test("a preview is the exact bounded list of tasks with fixed command IDs", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode(fixture);
      const creation = yield* makeSessionCreation(node.client);
      const lines = [
        "  fix the flaky test  ",
        "",
        "x".repeat(16 * 1024 + 1),
        ...Array.from(
          { length: MAX_CREATION_BATCH + 1 },
          (_, index) => `task ${String(index)}`,
        ),
      ].join("\n");
      const preview = yield* creation.preview(draft(lines));
      assert.equal(preview.items.length, MAX_CREATION_BATCH);
      assert.equal(preview.items[0]?.task, "fix the flaky test");
      assert.deepEqual(preview.refusals, [
        { line: 3, reason: "too_long" },
        // "fix" plus 33 numbered tasks: the last two exceed the batch.
        { line: 3 + MAX_CREATION_BATCH, reason: "over_batch_limit" },
        { line: 4 + MAX_CREATION_BATCH, reason: "over_batch_limit" },
      ]);
      assert.equal(preview.dispatch, "sessions");
      const ids = preview.items.flatMap((item) => Object.values(item.commands));
      assert.equal(new Set(ids).size, ids.length);
      // The account read is the one request that reached the Node.
      assert.deepEqual(node.calls, ["workspace.list", "connection.list"]);
      const empty = yield* Effect.flip(creation.preview(draft("\n  \n")));
      assert.equal(empty.reason, "invalid");
      const wrong = yield* Effect.flip(
        creation.preview(draft("a", { connectionId: "connection_1" })),
      );
      assert.equal(wrong.reason, "invalid");
      assert.notEqual(previewDigest("a"), previewDigest("b"));
    }),
  ));

void test("one confirmation runs every item through the SDK and reports refusals per item", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode(fixture);
      const creation = yield* makeSessionCreation(node.client);
      const preview = yield* creation.preview(
        draft("one\ntwo\nthree", { connectionId: "connection_0" }),
      );
      assert.match(preview.warnings.join(","), /at most 2 Sessions at once/u);
      const { report, reports } = collect();
      const outcomes = yield* creation.confirm(preview, preview, report);
      const stages = outcomes.map((outcome) => outcome.stage);
      assert.deepEqual(stages.toSorted(), ["refused", "sent", "sent"]);
      const refused = outcomes.find((outcome) => outcome.stage === "refused");
      assert.deepEqual(
        [refused?.error?.code, refused?.error?.operationId],
        ["saturated", "session.start"],
      );
      const sent = outcomes.find((outcome) => outcome.stage === "sent");
      const item = preview.items[sent?.index ?? -1];
      assert.deepEqual(
        [
          sent?.sent.create?.commandId,
          sent?.sent.start?.commandId,
          sent?.sent.send?.commandId,
        ],
        [item?.commands.create, item?.commands.start, item?.commands.send],
      );
      assert.equal(sent?.sent.create?.connectionId, "connection_0");
      assert.deepEqual(
        [
          sent?.receipts.create?.commandId,
          sent?.receipts.start?.commandId,
          sent?.receipts.send?.commandId,
        ],
        [item?.commands.create, item?.commands.start, item?.commands.send],
      );
      if (sent === undefined || refused === undefined)
        throw new Error("One sent and one refused item.");
      assert.equal(
        creationOutcomeDetail(sent),
        `3 receipts, last receipt_${item?.commands.send ?? ""}`,
      );
      assert.equal(
        creationOutcomeDetail(refused),
        `session.start: saturated · receipt receipt_${refused.sent.create?.commandId ?? ""}`,
      );
      assert.equal(node.turns.size, 2);
      assert.ok(reports.length > 3);
      assert.ok(reports[0]?.every((outcome) => outcome.stage === "pending"));
      const twice = yield* Effect.flip(
        creation.confirm(preview, preview, report),
      );
      assert.match(twice.message, /already confirmed/u);
    }),
  ));

const receipt = (commandId: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId,
  createdAt: "2026-10-03T12:00:00.000Z",
  eventCursor: "1",
  method: "session.create",
  receiptId: `receipt_${commandId}`,
  schemaVersion: 1 as const,
  state: "succeeded" as const,
  target: { id: "session_1", type: "session" },
  updatedAt: "2026-10-03T12:00:00.000Z",
});

void test("a result line names the refusal, the command to reconcile and the last receipt", () => {
  const base: CreationOutcome = {
    index: 0,
    receipts: {},
    sent: {},
    stage: "pending",
  };
  assert.equal(creationOutcomeDetail(base), "");
  assert.equal(
    creationOutcomeDetail({
      ...base,
      receipts: { create: receipt("command_1") },
      stage: "created",
    }),
    "receipt receipt_command_1",
  );
  assert.equal(
    creationOutcomeDetail({
      ...base,
      error: {
        _tag: "MaiaError",
        code: "outcome_unknown",
        commandId: "command_3",
        kind: "outcome_unknown",
        operationId: "turn.send",
        retryable: true,
      },
      receipts: { create: receipt("command_1"), start: receipt("command_2") },
      stage: "unknown",
    }),
    "turn.send: outcome_unknown · check command command_3 · 2 receipts, last receipt_command_2",
  );
  assert.equal(
    creationOutcomeDetail({
      ...base,
      error: {
        _tag: "MaiaError",
        code: "saturated",
        commandId: "command_1",
        kind: "refused",
        operationId: "session.create",
        retryable: true,
      },
      stage: "refused",
    }),
    "session.create: saturated",
  );
});

void test("a base ref gives each Session its own worktree; a model needs a gateway", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode(fixture);
      const creation = yield* makeSessionCreation(node.client);
      const preview = yield* creation.preview(
        draft("one", { baseRef: " release/1.2 ", mode: "single" }),
      );
      assert.equal(preview.baseRef, "release/1.2");
      const plain = yield* creation.preview(draft("one", { mode: "single" }));
      assert.notEqual(plain.digest, preview.digest);
      const { report } = collect();
      const [outcome] = yield* creation.confirm(preview, preview, report);
      assert.deepEqual(outcome?.sent.create?.worktree, {
        baseRef: "release/1.2",
      });
      assert.equal(outcome?.sent.create?.model, undefined);
      const refusals = yield* Effect.forEach(
        [
          { baseRef: "../escape" },
          { baseRef: "-option" },
          { model: "gpt-5" },
          { connectionId: "connection_0", model: "gpt-5" },
        ],
        (extra) =>
          Effect.flip(creation.preview(draft("one", extra))).pipe(
            Effect.map((error) => error.reason),
          ),
      );
      assert.deepEqual(refusals, ["invalid", "invalid", "invalid", "invalid"]);
    }),
  ));

void test("confirmation binds to the exact preview and expires", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode(fixture);
      const creation = yield* makeSessionCreation(node.client);
      const preview = yield* creation.preview(draft("one\ntwo"));
      const { report } = collect();
      const tampered = { ...preview, items: preview.items.slice(0, 1) };
      const mismatch = yield* Effect.flip(
        creation.confirm(tampered, preview, report),
      );
      assert.match(mismatch.message, /does not match/u);
      const otherBinding = yield* Effect.flip(
        creation.confirm(
          preview,
          { digest: "0", previewId: preview.previewId },
          report,
        ),
      );
      assert.match(otherBinding.message, /does not match/u);
      yield* TestClock.adjust("6 minutes");
      const expired = yield* Effect.flip(
        creation.confirm(preview, preview, report),
      );
      assert.match(expired.message, /expired/u);
      assert.equal(node.sessions.size, 0);
      const early = yield* Effect.flip(creation.retry(preview, [], report));
      assert.match(early.message, /Confirm this preview/u);
    }).pipe(Effect.provide(TestClock.layer())),
  ));

void test("a retry replays the same commands and never creates a second Session", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode(fixture);
      const creation = yield* makeSessionCreation(node.client);
      const preview = yield* creation.preview(draft("only task"));
      node.failNext("turn.send", "outcome_unknown");
      const { report } = collect();
      const first = yield* creation.confirm(preview, preview, report);
      assert.equal(first[0]?.stage, "unknown");
      assert.equal(node.sessions.size, 1);
      const second = yield* creation.retry(preview, first, report);
      assert.equal(second[0]?.stage, "sent");
      assert.equal(node.sessions.size, 1);
      assert.equal(node.turns.size, 1);
      assert.equal(
        second[0]?.sent.send?.commandId,
        preview.items[0]?.commands.send,
      );
      // A retry leaves a settled item alone: no request reaches the Node.
      const before = node.calls.length;
      const third = yield* creation.retry(preview, second, report);
      assert.equal(third[0]?.stage, "sent");
      assert.equal(node.calls.length, before);
    }),
  ));

void test("the sheet reads ready Workspaces and the executor's accounts", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode(fixture);
      const workspaces = yield* listExecutionWorkspaces(
        node.client,
        "project_2",
      );
      assert.deepEqual(
        workspaces.map((workspace) => [workspace.id, workspace.kind]),
        [["workspace_2", "local-main"]],
      );
      const connections = yield* listCreationConnections(node.client);
      assert.deepEqual(
        connectionsFor(connections, "claude-code").map(
          (connection) => connection.name,
        ),
        ["account-1"],
      );
      assert.deepEqual(executorStatuses(connections), [
        { accounts: 1, gateways: 0, kind: "codex-cli" },
        { accounts: 1, gateways: 0, kind: "claude-code" },
      ]);
      assert.deepEqual(executorStatuses([]), [
        { accounts: 0, gateways: 0, kind: "codex-cli" },
        { accounts: 0, gateways: 0, kind: "claude-code" },
      ]);
      const detected = yield* detectExecutors(node.client);
      assert.deepEqual(
        executorStatuses(connections, detected).map(
          (status) => status.readiness,
        ),
        ["ready", "not-installed"],
      );
      // A failed detection, or a sign-in the Node could not read, is unknown.
      assert.deepEqual(
        executorStatuses(connections, []).map((status) => status.readiness),
        ["unknown", "unknown"],
      );
      const unread = detected.map((executor) => ({
        ...executor,
        auth: "unknown" as const,
      }));
      assert.deepEqual(
        executorStatuses(connections, unread).map((status) => status.readiness),
        ["unknown", "not-installed"],
      );
    }),
  ));

void test("a Session without a first message settles as started", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const node = makeFakeNode(fixture);
      const creation = yield* makeSessionCreation(node.client);
      const preview = yield* creation.preview(draft("", { mode: "single" }));
      assert.equal(preview.items[0]?.task, undefined);
      assert.deepEqual(
        [preview.workspaceId, preview.workspaceName],
        ["workspace_3", "local-main 3"],
      );
      const { report } = collect();
      const outcomes = yield* creation.confirm(preview, preview, report);
      assert.equal(outcomes[0]?.stage, "started");
      const again = yield* creation.retry(preview, outcomes, report);
      assert.equal(again[0]?.stage, "started");
      assert.equal(node.turns.size, 0);
      const foreign = yield* Effect.flip(
        creation.preview(draft("a", { workspaceId: "workspace_2" })),
      );
      assert.equal(foreign.reason, "invalid");
    }),
  ));

void test("committed requests whose answers were lost replay to the same results", () =>
  Effect.runPromise(
    Effect.forEach(
      ["session.create", "session.start", "turn.send"] as const,
      (method) =>
        Effect.gen(function* () {
          const node = makeFakeNode(fixture);
          const creation = yield* makeSessionCreation(node.client);
          const { report } = collect();
          const preview = yield* creation.preview(
            draft(`after lost ${method}`),
          );
          node.loseNext(method);
          const first = yield* creation.confirm(preview, preview, report);
          assert.equal(first[0]?.stage, "unknown", method);
          const second = yield* creation.retry(preview, first, report);
          const created = [...node.sessions.keys()].filter((id) =>
            id.startsWith("session_new_"),
          );
          // The replay answers from the committed record: one Session, one turn.
          assert.deepEqual(
            [
              second[0]?.stage,
              second[0]?.sessionId,
              created.length,
              node.turns.size,
            ],
            ["sent", created[0], 1, 1],
            method,
          );
        }),
      { discard: true },
    ),
  ));
