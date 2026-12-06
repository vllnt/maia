import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import type { InboxItem } from "@maiaos/protocol";
import { Effect, Fiber, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeApprovalService } from "../approval/index.js";
import type { WorkerApprovalAsk } from "../harness/conversation/index.js";
import type { NodeRuntimeError } from "../runtime/errors/index.js";
import {
  insertSession,
  openPortLeaseDatabase,
} from "../testing/port-lease-database.js";

import { makeInboxService } from "./service.js";
import { INBOX_PERSON_PRINCIPAL, postInboxItem } from "./store.js";

const PERSON = INBOX_PERSON_PRINCIPAL;
const OTHER = "actor_other_person";

const command: WorkerApprovalAsk = {
  executor: "codex-cli",
  forSessionOffered: true,
  kind: "command",
  reason: "Needs the network.",
  sessionId: "session_01",
  summary: "curl https://example.com\n(in /work)",
  turnId: "turn_01",
  workspaceId: "workspace_ports",
};

const setup = Effect.gen(function* () {
  const database = openPortLeaseDatabase();
  insertSession(database, "session_01");
  const semaphore = yield* Semaphore.make(1);
  const approvals = makeApprovalService({ database, semaphore });
  const inbox = makeInboxService({ approvals, database, semaphore });
  return { approvals, database, inbox };
});

/** Lets a forked ask record its request before the test reads it. */
const pendingOf = (approvals: ReturnType<typeof makeApprovalService>) =>
  Effect.gen(function* () {
    yield* Effect.yieldNow;
    const [first] = (yield* approvals.list({ limit: 10 })).items;
    if (first === undefined) throw new Error("No pending approval.");
    return first;
  }).pipe(Effect.eventually);

const receiptMethods = (database: DatabaseSync, targetId: string) =>
  database
    .prepare(
      "SELECT method FROM command_receipts WHERE target_id = ? ORDER BY created_at, method",
    )
    .all(targetId)
    .map((row) => String(row.method));

const failureCode = <TValue>(effect: Effect.Effect<TValue, NodeRuntimeError>) =>
  Effect.map(Effect.flip(effect), (error) => error.code);

const FINISHED = {
  kind: "finished_session",
  principalId: PERSON,
  sessionId: "session_01",
} as const;

/** One finished-session item for the person, as a Session settling would post it. */
const postFinished = (database: DatabaseSync, at: string): void => {
  postInboxItem(database, FINISHED, at);
};

const only = (items: readonly InboxItem[]): InboxItem => {
  const [first] = items;
  if (items.length !== 1 || first === undefined)
    throw new Error(`Expected one item, got ${String(items.length)}.`);
  return first;
};

const ofKind = (items: readonly InboxItem[], kind: InboxItem["kind"]) => {
  const found = items.find((item) => item.kind === kind);
  if (found === undefined) throw new Error(`No ${kind} item.`);
  return found;
};

/**
 * A Node that stopped while a worker's request waited, and the Node that
 * starts next on the same database, before it settles what the stop left.
 */
const afterRestart = Effect.gen(function* () {
  const database = openPortLeaseDatabase();
  insertSession(database, "session_01");
  const semaphore = yield* Semaphore.make(1);
  const stopped = makeApprovalService({
    database,
    semaphore,
    stopping: Effect.succeed(true),
  });
  const cut = yield* Effect.forkChild(stopped.ask(command));
  const kept = yield* pendingOf(stopped);
  yield* Fiber.interrupt(cut);
  const approvals = makeApprovalService({ database, semaphore });
  const inbox = makeInboxService({ approvals, database, semaphore });
  return { approvals, database, inbox, kept };
});

describe("person inbox: a worker's request", () => {
  it.effect(
    "posts an item for the request, shows it, and answers it once with one receipt that settles the item",
    () =>
      Effect.gen(function* () {
        const { approvals, database, inbox } = yield* setup;
        const asked = yield* Effect.forkChild(approvals.ask(command));
        const pending = yield* pendingOf(approvals);

        const item = only((yield* inbox.list(PERSON, { limit: 10 })).items);
        expect(item).toMatchObject({
          approvalId: pending.approvalId,
          kind: "approval",
          principalId: PERSON,
          revision: "1",
          sessionId: "session_01",
          state: "open",
          turnId: "turn_01",
        });
        const shown = yield* inbox.show(PERSON, item.itemId);
        expect(shown).toMatchObject({
          approval: { approvalId: pending.approvalId, status: "pending" },
          item,
          method: "inbox.show",
        });

        const respond = {
          commandId: "command_answer",
          decision: "approve",
          itemId: item.itemId,
          requestDigest: pending.requestDigest,
        } as const;
        const result = yield* inbox.respond(PERSON, respond);
        expect(result).toMatchObject({
          approval: { resolution: { actorId: PERSON }, status: "approved" },
          delivery: "new",
          item: { itemId: item.itemId, revision: "2", state: "settled" },
          method: "inbox.respond",
          receipt: {
            actorId: PERSON,
            method: "inbox.respond",
            target: { id: pending.approvalId, type: "approval" },
          },
        });
        expect(yield* Fiber.join(asked)).toEqual({
          decision: "approve",
          forSession: false,
        });

        expect((yield* inbox.list(PERSON, { limit: 10 })).items).toEqual([]);
        expect(
          (yield* inbox.list(PERSON, { limit: 10, state: "settled" })).items,
        ).toMatchObject([{ itemId: item.itemId, state: "settled" }]);
        expect(receiptMethods(database, pending.approvalId)).toEqual([
          "approval.request",
          "inbox.respond",
        ]);

        const replay = yield* inbox.respond(PERSON, respond);
        expect(replay.delivery).toBe("duplicate");
        expect(replay.receipt).toEqual(result.receipt);
        expect(
          yield* failureCode(
            inbox.respond(PERSON, {
              ...respond,
              commandId: "command_again",
              decision: "deny",
            }),
          ),
        ).toBe("approval_closed");
        expect(receiptMethods(database, pending.approvalId)).toEqual([
          "approval.request",
          "inbox.respond",
        ]);
      }),
  );

  it.effect(
    "binds the answer to the digest the person read and keeps the item open when it is refused",
    () =>
      Effect.gen(function* () {
        const { approvals, database, inbox } = yield* setup;
        const asked = yield* Effect.forkChild(approvals.ask(command));
        const pending = yield* pendingOf(approvals);
        const item = only((yield* inbox.list(PERSON, { limit: 10 })).items);
        expect(
          yield* failureCode(
            inbox.respond(PERSON, {
              commandId: "command_stale",
              decision: "approve",
              itemId: item.itemId,
              requestDigest: `sha256:${"0".repeat(64)}`,
            }),
          ),
        ).toBe("approval_request_changed");
        expect(only((yield* inbox.list(PERSON, { limit: 10 })).items)).toEqual(
          item,
        );
        expect(receiptMethods(database, pending.approvalId)).toEqual([
          "approval.request",
        ]);
        yield* Fiber.interrupt(asked);
      }),
  );

  it.effect("settles the item with the request whoever closes it", () =>
    Effect.gen(function* () {
      const { approvals, database, inbox } = yield* setup;
      const expiring = yield* Effect.forkChild(approvals.ask(command));
      yield* pendingOf(approvals);
      yield* TestClock.adjust("10 minutes");
      yield* Fiber.join(expiring);
      expect((yield* inbox.list(PERSON, { limit: 10 })).items).toEqual([]);

      const stopped = yield* Effect.forkChild(approvals.ask(command));
      yield* pendingOf(approvals);
      expect((yield* inbox.list(PERSON, { limit: 10 })).items).toHaveLength(1);
      yield* Fiber.interrupt(stopped);
      expect((yield* inbox.list(PERSON, { limit: 10 })).items).toEqual([]);
      expect(
        (yield* inbox.list(PERSON, { limit: 10, state: "settled" })).items,
      ).toHaveLength(2);
      expect(
        database
          .prepare(
            "SELECT COUNT(*) AS count FROM command_receipts WHERE method = 'inbox.respond'",
          )
          .get(),
      ).toEqual({ count: 0 });
    }),
  );

  it.effect(
    "keeps the item of a request a Node stop left pending, and hands its answer to the worker that asks again",
    () =>
      Effect.gen(function* () {
        const { approvals, database, inbox, kept } = yield* afterRestart;
        yield* approvals.reconcileAtStart(new Set(["turn_01"]));
        const item = only((yield* inbox.list(PERSON, { limit: 10 })).items);
        expect(item).toMatchObject({
          approvalId: kept.approvalId,
          revision: "1",
          state: "open",
        });

        const asked = yield* Effect.forkChild(
          approvals.ask({ ...command, turnId: "turn_02" }),
        );
        yield* Effect.yieldNow;
        expect(only((yield* inbox.list(PERSON, { limit: 10 })).items)).toEqual(
          item,
        );

        const result = yield* inbox.respond(PERSON, {
          commandId: "command_answer_kept",
          decision: "approve",
          itemId: item.itemId,
          requestDigest: kept.requestDigest,
        });
        expect(result).toMatchObject({
          approval: { approvalId: kept.approvalId, status: "approved" },
          delivery: "new",
          item: { itemId: item.itemId, revision: "2", state: "settled" },
        });
        expect(yield* Fiber.join(asked)).toEqual({
          decision: "approve",
          forSession: false,
        });
        expect(receiptMethods(database, kept.approvalId)).toEqual([
          "approval.request",
          "inbox.respond",
        ]);
      }),
  );

  it.effect(
    "settles the item of a request a Node stop left pending when its Session does not go on",
    () =>
      Effect.gen(function* () {
        const { approvals, inbox, kept } = yield* afterRestart;
        yield* approvals.reconcileAtStart(new Set());
        expect((yield* inbox.list(PERSON, { limit: 10 })).items).toEqual([]);
        expect(
          (yield* inbox.list(PERSON, { limit: 10, state: "settled" })).items,
        ).toMatchObject([{ approvalId: kept.approvalId, state: "settled" }]);
      }),
  );

  it.effect("posts a question as a question and answers it with the text", () =>
    Effect.gen(function* () {
      const { approvals, inbox } = yield* setup;
      const asked = yield* Effect.forkChild(
        approvals.ask({
          ...command,
          forSessionOffered: false,
          kind: "question",
          options: [
            { label: "Postgres", optionId: "option_1" },
            { label: "SQLite", optionId: "option_2" },
          ],
          reason: undefined,
          summary: "Database\nWhich one?",
        }),
      );
      const pending = yield* pendingOf(approvals);
      const item = only((yield* inbox.list(PERSON, { limit: 10 })).items);
      expect(item.kind).toBe("question");
      yield* inbox.respond(PERSON, {
        answer: "SQLite",
        commandId: "command_answer",
        decision: "answer",
        itemId: item.itemId,
        requestDigest: pending.requestDigest,
      });
      expect(yield* Fiber.join(asked)).toEqual({
        answer: "SQLite",
        decision: "answer",
      });
    }),
  );
});

describe("person inbox: one principal's items", () => {
  it.effect(
    "refuses an item of another principal on show, respond, settle and snooze, and lists none of it",
    () =>
      Effect.gen(function* () {
        const { approvals, database, inbox } = yield* setup;
        const asked = yield* Effect.forkChild(approvals.ask(command));
        const pending = yield* pendingOf(approvals);
        postFinished(database, "2026-10-01T12:00:00.000Z");
        const items = (yield* inbox.list(PERSON, { limit: 10 })).items;
        expect(items).toHaveLength(2);
        const request = ofKind(items, "approval");
        const result = ofKind(items, "finished_session");

        expect((yield* inbox.list(OTHER, { limit: 10 })).items).toEqual([]);
        expect(yield* failureCode(inbox.show(OTHER, request.itemId))).toBe(
          "resource_not_found",
        );
        expect(
          yield* failureCode(
            inbox.respond(OTHER, {
              commandId: "command_other",
              decision: "approve",
              itemId: request.itemId,
              requestDigest: pending.requestDigest,
            }),
          ),
        ).toBe("resource_not_found");
        expect(
          yield* failureCode(
            inbox.settle(OTHER, {
              commandId: "command_other_settle",
              expectedRevision: "1",
              itemId: result.itemId,
            }),
          ),
        ).toBe("resource_not_found");
        expect(
          yield* failureCode(
            inbox.snooze(OTHER, {
              commandId: "command_other_snooze",
              expectedRevision: "1",
              itemId: result.itemId,
              until: "2030-01-01T00:00:00.000Z",
            }),
          ),
        ).toBe("resource_not_found");

        expect(receiptMethods(database, pending.approvalId)).toEqual([
          "approval.request",
        ]);
        expect(
          database
            .prepare(
              "SELECT COUNT(*) AS count FROM command_receipts WHERE actor_id = ?",
            )
            .get(OTHER),
        ).toEqual({ count: 0 });
        expect((yield* inbox.list(PERSON, { limit: 10 })).items).toEqual(items);
        yield* Fiber.interrupt(asked);
      }),
  );

  it.effect("reads an unknown item as it reads another principal's", () =>
    Effect.gen(function* () {
      const { inbox } = yield* setup;
      expect(
        yield* failureCode(inbox.show(PERSON, `inbox_${"0".repeat(32)}`)),
      ).toBe("resource_not_found");
    }),
  );
});

describe("person inbox: a result", () => {
  it.effect(
    "settles a finished Session once, replays its receipt and refuses a second settle with no second receipt",
    () =>
      Effect.gen(function* () {
        const { database, inbox } = yield* setup;
        yield* TestClock.setTime(Date.parse("2026-10-01T12:00:00.000Z"));
        postFinished(database, "2026-10-01T12:00:00.000Z");
        const item = only((yield* inbox.list(PERSON, { limit: 10 })).items);
        expect(item).toMatchObject({
          kind: "finished_session",
          sessionId: "session_01",
          state: "open",
        });
        expect(item.approvalId).toBeUndefined();
        expect(yield* inbox.show(PERSON, item.itemId)).toEqual({
          item,
          method: "inbox.show",
        });
        expect(
          yield* failureCode(
            inbox.respond(PERSON, {
              commandId: "command_respond",
              decision: "approve",
              itemId: item.itemId,
              requestDigest: `sha256:${"a".repeat(64)}`,
            }),
          ),
        ).toBe("frame_invalid");

        const settle = {
          commandId: "command_settle",
          expectedRevision: item.revision,
          itemId: item.itemId,
        };
        const settled = yield* inbox.settle(PERSON, settle);
        expect(settled).toMatchObject({
          delivery: "new",
          item: { revision: "2", state: "settled" },
          method: "inbox.settle",
          receipt: {
            actorId: PERSON,
            method: "inbox.settle",
            target: { id: item.itemId, type: "inbox_item" },
          },
        });
        expect((yield* inbox.list(PERSON, { limit: 10 })).items).toEqual([]);

        const replay = yield* inbox.settle(PERSON, settle);
        expect(replay.delivery).toBe("duplicate");
        expect(replay.receipt).toEqual(settled.receipt);
        expect(
          yield* failureCode(
            inbox.settle(PERSON, {
              ...settle,
              commandId: "command_settle_again",
              expectedRevision: "2",
            }),
          ),
        ).toBe("approval_closed");
        expect(receiptMethods(database, item.itemId)).toEqual(["inbox.settle"]);
      }),
  );

  it.effect("refuses a change at a revision the person did not read", () =>
    Effect.gen(function* () {
      const { database, inbox } = yield* setup;
      yield* TestClock.setTime(Date.parse("2026-10-01T12:00:00.000Z"));
      postFinished(database, "2026-10-01T12:00:00.000Z");
      const item = only((yield* inbox.list(PERSON, { limit: 10 })).items);
      const stale = yield* Effect.flip(
        inbox.settle(PERSON, {
          commandId: "command_stale",
          expectedRevision: "7",
          itemId: item.itemId,
        }),
      );
      expect(stale).toMatchObject({
        code: "storage_conflict",
        retryable: true,
      });
      expect(receiptMethods(database, item.itemId)).toEqual([]);
      expect(only((yield* inbox.list(PERSON, { limit: 10 })).items)).toEqual(
        item,
      );
    }),
  );

  it.effect(
    "hides a snoozed item until its time, then reads it open again",
    () =>
      Effect.gen(function* () {
        const { database, inbox } = yield* setup;
        yield* TestClock.setTime(Date.parse("2026-10-01T12:00:00.000Z"));
        postFinished(database, "2026-10-01T12:00:00.000Z");
        const item = only((yield* inbox.list(PERSON, { limit: 10 })).items);
        const until = "2026-10-01T14:00:00.000Z";
        expect(
          yield* failureCode(
            inbox.snooze(PERSON, {
              commandId: "command_past",
              expectedRevision: item.revision,
              itemId: item.itemId,
              until: "2026-10-01T11:00:00.000Z",
            }),
          ),
        ).toBe("frame_invalid");

        const snoozed = yield* inbox.snooze(PERSON, {
          commandId: "command_snooze",
          expectedRevision: item.revision,
          itemId: item.itemId,
          until,
        });
        expect(snoozed).toMatchObject({
          item: { revision: "2", snoozedUntil: until, state: "snoozed" },
          method: "inbox.snooze",
          receipt: { method: "inbox.snooze" },
        });
        expect((yield* inbox.list(PERSON, { limit: 10 })).items).toEqual([]);
        expect(
          (yield* inbox.list(PERSON, { limit: 10, state: "snoozed" })).items,
        ).toHaveLength(1);

        yield* TestClock.adjust("3 hours");
        const woke = only((yield* inbox.list(PERSON, { limit: 10 })).items);
        expect(woke).toMatchObject({ revision: "2", state: "open" });
        expect(woke.snoozedUntil).toBeUndefined();
        expect(
          (yield* inbox.list(PERSON, { limit: 10, state: "snoozed" })).items,
        ).toEqual([]);
      }),
  );

  it.effect(
    "posts one item per source, so a retried post finds the item it made",
    () =>
      Effect.gen(function* () {
        const { database, inbox } = yield* setup;
        postFinished(database, "2026-10-01T12:00:00.000Z");
        postFinished(database, "2026-10-01T13:00:00.000Z");
        expect(
          only((yield* inbox.list(PERSON, { limit: 10 })).items),
        ).toMatchObject({
          createdAt: "2026-10-01T12:00:00.000Z",
          revision: "1",
        });
      }),
  );
});

describe("person inbox: the answer to an approval", () => {
  it.effect(
    "refuses to settle an item that holds a request, and keeps the request answerable",
    () =>
      Effect.gen(function* () {
        const { approvals, inbox } = yield* setup;
        const asked = yield* Effect.forkChild(approvals.ask(command));
        const pending = yield* pendingOf(approvals);
        const item = only((yield* inbox.list(PERSON, { limit: 10 })).items);
        expect(
          yield* failureCode(
            inbox.settle(PERSON, {
              commandId: "command_settle",
              expectedRevision: item.revision,
              itemId: item.itemId,
            }),
          ),
        ).toBe("frame_invalid");
        const answered = yield* inbox.respond(PERSON, {
          commandId: "command_answer",
          decision: "approve",
          itemId: item.itemId,
          requestDigest: pending.requestDigest,
        });
        expect(answered.item.state).toBe("settled");
        yield* Fiber.join(asked);
      }),
  );
});

const rows = (database: DatabaseSync, sql: string) =>
  JSON.stringify(database.prepare(sql).all());

describe("person inbox: a must-read text (MUSTREAD-1)", () => {
  const SESSION_ACTOR = "session_actor_01";
  const asker = { actorId: SESSION_ACTOR, sessionId: "session_01" };
  const MARKDOWN = "# Release notes\n\n- CANARY-TEXT\n\t- nested";
  const postOf = (commandId: string, title = "Draft: release notes") => ({
    commandId,
    markdown: MARKDOWN,
    title,
  });

  it.effect(
    "posts one unread item that names its Session and title, shows its text and leaves the list when read",
    () =>
      Effect.gen(function* () {
        const { database, inbox } = yield* setup;
        const posted = yield* inbox.post(asker, postOf("command_post"));
        expect(posted).toMatchObject({
          delivery: "new",
          item: {
            kind: "must_read",
            sessionId: "session_01",
            state: "open",
            title: "Draft: release notes",
          },
          method: "inbox.post",
          receipt: {
            actorId: SESSION_ACTOR,
            method: "inbox.post",
            target: { id: posted.item.itemId, type: "inbox_item" },
          },
        });
        const listed = only((yield* inbox.list(PERSON, { limit: 10 })).items);
        expect(listed).toEqual(posted.item);
        expect(JSON.stringify(listed)).not.toContain("CANARY-TEXT");
        expect(yield* inbox.show(PERSON, listed.itemId)).toEqual({
          item: listed,
          markdown: MARKDOWN,
          method: "inbox.show",
        });
        // The journal names the item and the Session, never the title or the text.
        const journal = rows(database, "SELECT * FROM domain_events");
        expect(journal).toContain("inbox.must-read.posted");
        expect(journal).not.toContain("CANARY-TEXT");
        expect(journal).not.toContain("release notes");
        expect(rows(database, "SELECT * FROM command_receipts")).not.toContain(
          "CANARY-TEXT",
        );
        yield* inbox.settle(PERSON, {
          commandId: "command_read",
          expectedRevision: listed.revision,
          itemId: listed.itemId,
        });
        expect((yield* inbox.list(PERSON, { limit: 10 })).items).toEqual([]);
        expect(
          only(
            (yield* inbox.list(PERSON, { limit: 10, state: "settled" })).items,
          ).title,
        ).toBe("Draft: release notes");
      }),
  );

  it.effect(
    "replays a retry with its command ID and refuses that ID for another text",
    () =>
      Effect.gen(function* () {
        const { inbox } = yield* setup;
        const first = yield* inbox.post(asker, postOf("command_post"));
        const again = yield* inbox.post(asker, postOf("command_post"));
        expect(again.delivery).toBe("duplicate");
        expect(again.item.itemId).toBe(first.item.itemId);
        expect(again.receipt.receiptId).toBe(first.receipt.receiptId);
        expect(
          yield* failureCode(
            inbox.post(asker, postOf("command_post", "Another text")),
          ),
        ).toBe("storage_conflict");
        expect((yield* inbox.list(PERSON, { limit: 10 })).items).toHaveLength(
          1,
        );
      }),
  );

  it.effect(
    "refuses a Session's seventeenth unread text and takes one again once the person reads one",
    () =>
      Effect.gen(function* () {
        const { inbox } = yield* setup;
        const posted = yield* Effect.forEach(
          Array.from({ length: 16 }, (_, index) => `command_${String(index)}`),
          (commandId) => inbox.post(asker, postOf(commandId)),
        );
        expect(
          yield* failureCode(inbox.post(asker, postOf("command_16"))),
        ).toBe("inbox_post_limit");
        const [read] = posted;
        if (read === undefined) throw new Error("No posted item.");
        yield* inbox.settle(PERSON, {
          commandId: "command_read",
          expectedRevision: read.item.revision,
          itemId: read.item.itemId,
        });
        expect((yield* inbox.post(asker, postOf("command_16"))).delivery).toBe(
          "new",
        );
      }),
  );

  it.effect("keeps another person's must-read item from this person", () =>
    Effect.gen(function* () {
      const { inbox } = yield* setup;
      const posted = yield* inbox.post(asker, postOf("command_post"));
      expect(yield* failureCode(inbox.show(OTHER, posted.item.itemId))).toBe(
        "resource_not_found",
      );
      expect((yield* inbox.list(OTHER, { limit: 10 })).items).toEqual([]);
    }),
  );
});
