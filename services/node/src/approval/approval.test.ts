import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import type { Approval } from "@maiaos/protocol";
import { Effect, Fiber, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import type { WorkerApprovalAsk } from "../harness/conversation/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import {
  insertSession,
  openPortLeaseDatabase,
} from "../testing/port-lease-database.js";

import { MAX_PENDING_APPROVALS_PER_SESSION } from "./records.js";
import { makeApprovalService } from "./service.js";

const OPERATOR = "actor_local_user";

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
const question: WorkerApprovalAsk = {
  ...command,
  forSessionOffered: false,
  kind: "question",
  options: [
    { label: "Postgres", optionId: "option_1" },
    { label: "SQLite", optionId: "option_2" },
  ],
  reason: undefined,
  summary: "Database\nWhich one?",
};

const setup = Effect.gen(function* () {
  const database = openPortLeaseDatabase();
  insertSession(database, "session_01");
  const approvals = makeApprovalService({
    database,
    semaphore: yield* Semaphore.make(1),
  });
  return { approvals, database };
});

/** Lets a forked ask record its request before the test reads it. */
const pendingOf = (
  approvals: ReturnType<typeof makeApprovalService>,
): Effect.Effect<Approval, NodeRuntimeError> =>
  Effect.gen(function* () {
    yield* Effect.yieldNow;
    const listed = yield* approvals.list({ limit: 10 });
    const [first] = listed.items;
    if (first === undefined) throw new Error("No pending approval.");
    return first;
  }).pipe(Effect.eventually);

const receiptActors = (database: DatabaseSync, approvalId: string) =>
  database
    .prepare(
      "SELECT method, actor_id AS actorId FROM command_receipts WHERE target_id = ? ORDER BY created_at, method",
    )
    .all(approvalId);

const failureCode = <TValue>(effect: Effect.Effect<TValue, NodeRuntimeError>) =>
  Effect.map(Effect.flip(effect), (error) => error.code);

describe("worker approvals", () => {
  it.effect(
    "holds a request until a person approves it, once, with a receipt",
    () =>
      Effect.gen(function* () {
        const { approvals, database } = yield* setup;
        const asked = yield* Effect.forkChild(approvals.ask(command));
        const pending = yield* pendingOf(approvals);
        expect(pending).toMatchObject({
          kind: "command",
          sessionId: "session_01",
          status: "pending",
          summary: command.summary,
          turnId: "turn_01",
        });
        const respond = {
          approvalId: pending.approvalId,
          commandId: "command_approve",
          decision: "approve_for_session",
          requestDigest: pending.requestDigest,
        } as const;
        const result = yield* approvals.respond(OPERATOR, respond);
        expect(result).toMatchObject({
          approval: { resolution: { actorId: OPERATOR, forSession: true } },
          delivery: "new",
          receipt: { actorId: OPERATOR, method: "approval.respond" },
        });
        expect(yield* Fiber.join(asked)).toEqual({
          decision: "approve",
          forSession: true,
        });
        const replay = yield* approvals.respond(OPERATOR, respond);
        expect(replay.delivery).toBe("duplicate");
        expect(replay.receipt).toEqual(result.receipt);
        expect(
          yield* failureCode(
            approvals.respond(OPERATOR, {
              ...respond,
              commandId: "command_again",
              decision: "deny",
            }),
          ),
        ).toBe("approval_closed");
        expect(receiptActors(database, pending.approvalId)).toEqual([
          { actorId: "actor_session_01", method: "approval.request" },
          { actorId: OPERATOR, method: "approval.respond" },
        ]);
      }),
  );

  it.effect(
    "denies with the person's reason and binds the decision to the digest it read",
    () =>
      Effect.gen(function* () {
        const { approvals } = yield* setup;
        const asked = yield* Effect.forkChild(approvals.ask(command));
        const pending = yield* pendingOf(approvals);
        const base = {
          approvalId: pending.approvalId,
          commandId: "command_1",
          requestDigest: pending.requestDigest,
        };
        expect(
          yield* failureCode(
            approvals.respond(OPERATOR, {
              ...base,
              decision: "approve",
              requestDigest: `sha256:${"0".repeat(64)}`,
            }),
          ),
        ).toBe("approval_request_changed");
        expect(
          yield* failureCode(
            approvals.respond(OPERATOR, {
              ...base,
              answer: "yes",
              commandId: "command_2",
              decision: "answer",
            }),
          ),
        ).toBe("frame_invalid");
        yield* approvals.respond(OPERATOR, {
          ...base,
          commandId: "command_3",
          decision: "deny",
          reason: "Not on this machine.",
        });
        expect(yield* Fiber.join(asked)).toEqual({
          decision: "deny",
          feedback: "Not on this machine.",
          reason: "Not on this machine.",
        });
      }),
  );

  it.effect("answers a question and refuses to approve one", () =>
    Effect.gen(function* () {
      const { approvals } = yield* setup;
      const asked = yield* Effect.forkChild(approvals.ask(question));
      const pending = yield* pendingOf(approvals);
      const base = {
        approvalId: pending.approvalId,
        requestDigest: pending.requestDigest,
      };
      expect(
        yield* failureCode(
          approvals.respond(OPERATOR, {
            ...base,
            commandId: "command_approve",
            decision: "approve",
          }),
        ),
      ).toBe("frame_invalid");
      yield* approvals.respond(OPERATOR, {
        ...base,
        answer: "SQLite",
        commandId: "command_answer",
        decision: "answer",
      });
      expect(yield* Fiber.join(asked)).toEqual({
        answer: "SQLite",
        decision: "answer",
      });
    }),
  );

  it.effect(
    "takes one answer per question of a batch and hands each to the worker (TP-11)",
    () =>
      Effect.gen(function* () {
        const { approvals } = yield* setup;
        const asked = yield* Effect.forkChild(
          approvals.ask({
            ...question,
            options: undefined,
            questions: [
              {
                header: "Database",
                options: [
                  { label: "Postgres", optionId: "option_1" },
                  { label: "SQLite", optionId: "option_2" },
                ],
                question: "Which one?",
              },
              {
                multiSelect: true,
                options: [
                  { label: "Lint", optionId: "option_1" },
                  { label: "Tests", optionId: "option_2" },
                ],
                question: "Which checks run?",
              },
            ],
          }),
        );
        const pending = yield* pendingOf(approvals);
        const answering = {
          answer: "Which one? SQLite\nWhich checks run? Lint, Tests",
          approvalId: pending.approvalId,
          decision: "answer" as const,
          requestDigest: pending.requestDigest,
        };
        const refused = yield* Effect.forEach(
          [
            { commandId: "command_text_only" },
            { answers: [["SQLite"]], commandId: "command_one_answer" },
            {
              answers: [["Postgres", "SQLite"], ["Lint"]],
              commandId: "command_two_for_one",
            },
          ],
          (fields) =>
            failureCode(
              approvals.respond(OPERATOR, { ...answering, ...fields }),
            ),
        );
        expect(refused).toEqual([
          "frame_invalid",
          "frame_invalid",
          "frame_invalid",
        ]);
        const answered = yield* approvals.respond(OPERATOR, {
          ...answering,
          answers: [["SQLite"], ["Lint", "Tests"]],
          commandId: "command_answers",
        });
        const recorded = "Which one?\nSQLite\n\nWhich checks run?\nLint, Tests";
        expect(answered.approval.resolution?.answer).toBe(recorded);
        expect(yield* Fiber.join(asked)).toEqual({
          answer: recorded,
          answers: [["SQLite"], ["Lint", "Tests"]],
          decision: "answer",
        });
        expect(
          yield* failureCode(
            approvals.respond(OPERATOR, {
              ...answering,
              answers: [["Postgres"], ["Lint"]],
              commandId: "command_answers",
            }),
          ),
        ).toBe("storage_conflict");
      }),
  );

  it.effect(
    "denies at expiry with a Node receipt, and a late answer is refused",
    () =>
      Effect.gen(function* () {
        const { approvals, database } = yield* setup;
        const asked = yield* Effect.forkChild(approvals.ask(command));
        const pending = yield* pendingOf(approvals);
        yield* TestClock.adjust("10 minutes");
        expect(yield* Fiber.join(asked)).toEqual({
          decision: "deny",
          reason: "No person answered in time.",
        });
        const shown = yield* approvals.show(pending.approvalId);
        expect(shown.approval).toMatchObject({
          resolution: { actorId: "node" },
          status: "expired",
        });
        expect(
          yield* failureCode(
            approvals.respond(OPERATOR, {
              approvalId: pending.approvalId,
              commandId: "command_late",
              decision: "approve",
              requestDigest: pending.requestDigest,
            }),
          ),
        ).toBe("approval_closed");
        expect(receiptActors(database, pending.approvalId)).toContainEqual({
          actorId: "node",
          method: "approval.expire",
        });
      }),
  );

  it.effect("denies a request whose Session stops while it waits", () =>
    Effect.gen(function* () {
      const { approvals, database } = yield* setup;
      const asked = yield* Effect.forkChild(approvals.ask(command));
      const pending = yield* pendingOf(approvals);
      yield* Fiber.interrupt(asked);
      const shown = yield* approvals.show(pending.approvalId);
      expect(shown.approval.status).toBe("cancelled");
      expect(receiptActors(database, pending.approvalId)).toContainEqual({
        actorId: "node",
        method: "approval.cancel",
      });
      expect((yield* approvals.list({ limit: 10 })).items).toEqual([]);
    }),
  );

  it.effect(
    "refuses a Session's request past its pending limit and admits one once a slot frees",
    () =>
      Effect.gen(function* () {
        const { approvals } = yield* setup;
        const pendingAtLeast = (count: number) =>
          Effect.gen(function* () {
            yield* Effect.yieldNow;
            const listed = yield* approvals.list({ limit: 50 });
            if (listed.items.length < count)
              return yield* Effect.fail("not yet");
          }).pipe(Effect.eventually);
        const waiting = yield* Effect.forEach(
          Array.from({ length: MAX_PENDING_APPROVALS_PER_SESSION }),
          () => Effect.forkChild(approvals.ask(command)),
        );
        yield* pendingAtLeast(MAX_PENDING_APPROVALS_PER_SESSION);
        expect(yield* approvals.ask(command)).toEqual({
          decision: "deny",
          reason: "The Session already has 16 requests waiting for a person.",
        });
        const [first, ...rest] = waiting;
        if (first !== undefined) yield* Fiber.interrupt(first);
        const admitted = yield* Effect.forkChild(approvals.ask(command));
        yield* pendingAtLeast(MAX_PENDING_APPROVALS_PER_SESSION);
        yield* Effect.forEach([...rest, admitted], (fiber) =>
          Fiber.interrupt(fiber),
        );
      }),
  );

  it.effect(
    "holds a question as long as one always was, and names what is too long to show",
    () =>
      Effect.gen(function* () {
        const { approvals } = yield* setup;
        const long = "q".repeat(1100);
        const asked = yield* Effect.forkChild(
          approvals.ask({
            ...question,
            options: undefined,
            questions: [{ header: "h".repeat(1100), question: long }],
            summary: `${"h".repeat(1100)}\n${long}`,
          }),
        );
        const pending = yield* pendingOf(approvals);
        expect(pending.questions?.[0]?.question).toBe(long);
        yield* approvals.respond(OPERATOR, {
          approvalId: pending.approvalId,
          commandId: "command_deny_long",
          decision: "deny",
          requestDigest: pending.requestDigest,
        });
        yield* Fiber.join(asked);
        const options = [
          { label: "Postgres", optionId: "option_1" },
          { label: "SQLite", optionId: "option_2" },
        ];
        const refused = yield* Effect.forEach(
          [
            {
              questions: [
                {
                  options: options.map((option) => ({
                    ...option,
                    description: "d".repeat(1100),
                  })),
                  question: "Which one?",
                },
              ],
              summary: "Which one?",
            },
            {
              questions: [
                {
                  options: [
                    { label: "l".repeat(241), optionId: "option_1" },
                    { label: "SQLite", optionId: "option_2" },
                  ],
                  question: "Which one?",
                },
              ],
              summary: "Which one?",
            },
            {
              questions: [{ question: "q".repeat(8193) }],
              summary: "q".repeat(8193),
            },
          ],
          (fields) =>
            approvals.ask({ ...question, options: undefined, ...fields }),
        );
        expect(refused).toEqual([
          {
            decision: "deny",
            reason:
              "An option description is too long to show a person; keep each to 1024 bytes.",
          },
          {
            decision: "deny",
            reason:
              "An option label is too long to show a person; keep each to 240 bytes.",
          },
          {
            decision: "deny",
            reason: "The request is too long to show a person.",
          },
        ]);
      }),
  );

  it.effect(
    "denies what nobody can read in full and what a restart abandoned",
    () =>
      Effect.gen(function* () {
        const { approvals, database } = yield* setup;
        expect(
          yield* approvals.ask({ ...command, summary: "x".repeat(8193) }),
        ).toMatchObject({ decision: "deny" });
        expect(
          yield* approvals.ask({ ...command, summary: "clear \u001B[2J" }),
        ).toEqual({
          decision: "deny",
          reason: "Maia could not hold the request for a person.",
        });
        const asked = yield* Effect.forkChild(approvals.ask(command));
        const pending = yield* pendingOf(approvals);
        const restarted = makeApprovalService({
          database,
          semaphore: yield* Semaphore.make(1),
        });
        yield* restarted.reconcileAtStart(new Set());
        const cancelled = (yield* restarted.show(pending.approvalId)).approval;
        expect(cancelled.status).toBe("cancelled");
        expect(cancelled.resolution).toMatchObject({
          actorId: "node",
          reason: "The Node restarted before a person answered.",
        });
        yield* Fiber.interrupt(asked);
      }),
  );
});

/**
 * A Node whose stop leaves a waiting request pending, the request it left,
 * and the Node that starts next on the same database. A second Session exists
 * so a test can ask from the wrong one.
 */
const keptAcrossStop = (
  ask: WorkerApprovalAsk = command,
  afterKeptSettled?: (
    approval: Approval,
  ) => Effect.Effect<void, NodeRuntimeError>,
) =>
  Effect.gen(function* () {
    const database = openPortLeaseDatabase();
    insertSession(database, "session_01");
    insertSession(database, "session_02");
    const stopped = makeApprovalService({
      database,
      semaphore: yield* Semaphore.make(1),
      stopping: Effect.succeed(true),
    });
    const asked = yield* Effect.forkChild(stopped.ask(ask));
    const kept = yield* pendingOf(stopped);
    yield* Fiber.interrupt(asked);
    const restarted = makeApprovalService({
      ...(afterKeptSettled === undefined ? {} : { afterKeptSettled }),
      database,
      semaphore: yield* Semaphore.make(1),
    });
    return { database, kept, restarted };
  });

/** The cut turn of a Session that goes on, resumed or with a message queued behind it. */
const CONTINUING_TURN = new Set(["turn_01"]);

/** The same ask from the resumed turn: its own turn id differs from the kept request's. */
const askAgain: WorkerApprovalAsk = { ...command, turnId: "turn_02" };

const methodsOf = (database: DatabaseSync, approvalId: string) =>
  receiptActors(database, approvalId).map(({ method }) => method);

/** The requests waiting for a person, once `count` of them exist. */
const pendingAtLeast = (
  approvals: ReturnType<typeof makeApprovalService>,
  count: number,
) =>
  Effect.gen(function* () {
    yield* Effect.yieldNow;
    const { items } = yield* approvals.list({ limit: 50 });
    if (items.length < count) return yield* Effect.fail("not yet");
    return items;
  }).pipe(Effect.eventually);

describe("a request kept across a Node restart", () => {
  it.effect("stays pending when the Node stops while it waits", () =>
    Effect.gen(function* () {
      const { database, kept, restarted } = yield* keptAcrossStop();
      expect((yield* restarted.show(kept.approvalId)).approval).toEqual(kept);
      expect(methodsOf(database, kept.approvalId)).toEqual([
        "approval.request",
      ]);
    }),
  );

  it.effect(
    "is claimed by the same ask, once, and answered once without a second request",
    () =>
      Effect.gen(function* () {
        const { database, kept, restarted } = yield* keptAcrossStop();
        yield* restarted.reconcileAtStart(CONTINUING_TURN);
        expect((yield* restarted.show(kept.approvalId)).approval).toEqual(kept);

        const asked = yield* Effect.forkChild(restarted.ask(askAgain));
        yield* Effect.yieldNow;
        expect((yield* restarted.list({ limit: 10 })).items).toEqual([kept]);
        const second = yield* Effect.forkChild(restarted.ask(askAgain));
        const listed = yield* pendingAtLeast(restarted, 2);
        expect(listed).toHaveLength(2);
        expect(
          listed.filter(({ approvalId }) => approvalId === kept.approvalId),
        ).toEqual([kept]);
        expect(methodsOf(database, kept.approvalId)).toEqual([
          "approval.request",
        ]);

        const respond = {
          approvalId: kept.approvalId,
          commandId: "command_approve_kept",
          decision: "approve",
          requestDigest: kept.requestDigest,
        } as const;
        expect(
          yield* failureCode(
            restarted.respond(OPERATOR, {
              ...respond,
              requestDigest: `sha256:${"0".repeat(64)}`,
            }),
          ),
        ).toBe("approval_request_changed");
        yield* restarted.respond(OPERATOR, respond);
        expect(yield* Fiber.join(asked)).toEqual({
          decision: "approve",
          forSession: false,
        });
        expect(methodsOf(database, kept.approvalId)).toEqual([
          "approval.request",
          "approval.respond",
        ]);
        yield* Fiber.interrupt(second);
      }),
  );

  it.effect("opens a new request for any ask that is not the exact one", () =>
    Effect.gen(function* () {
      const { kept, restarted } = yield* keptAcrossStop();
      yield* restarted.reconcileAtStart(CONTINUING_TURN);
      const differing: readonly WorkerApprovalAsk[] = [
        { ...askAgain, summary: `${command.summary} --force` },
        { ...askAgain, reason: "Needs more network." },
        { ...askAgain, forSessionOffered: false },
        { ...askAgain, kind: "file_change" },
        { ...askAgain, sessionId: "session_02" },
      ];
      const asks = yield* Effect.forEach(differing, (ask) =>
        Effect.forkChild(restarted.ask(ask)),
      );
      const listed = yield* pendingAtLeast(restarted, differing.length + 1);
      expect(listed).toHaveLength(differing.length + 1);
      expect((yield* restarted.show(kept.approvalId)).approval).toEqual(kept);
      yield* Effect.forEach(asks, (fiber) => Fiber.interrupt(fiber));
    }),
  );

  it.effect("compares the options of a question, label by label", () =>
    Effect.gen(function* () {
      const { kept, restarted } = yield* keptAcrossStop(question);
      yield* restarted.reconcileAtStart(CONTINUING_TURN);
      const relabeled = yield* Effect.forkChild(
        restarted.ask({
          ...question,
          options: [
            { label: "Postgres", optionId: "option_1" },
            { label: "MySQL", optionId: "option_2" },
          ],
          turnId: "turn_02",
        }),
      );
      yield* pendingAtLeast(restarted, 2);
      const exact = yield* Effect.forkChild(
        restarted.ask({ ...question, turnId: "turn_02" }),
      );
      yield* Effect.yieldNow;
      expect((yield* restarted.list({ limit: 10 })).items).toHaveLength(2);
      yield* restarted.respond(OPERATOR, {
        answer: "SQLite",
        approvalId: kept.approvalId,
        commandId: "command_answer_kept",
        decision: "answer",
        requestDigest: kept.requestDigest,
      });
      expect(yield* Fiber.join(exact)).toEqual({
        answer: "SQLite",
        decision: "answer",
      });
      yield* Fiber.interrupt(relabeled);
    }),
  );

  it.effect(
    "hands an answer given before the ask to the first exact ask only",
    () =>
      Effect.gen(function* () {
        const { kept, restarted } = yield* keptAcrossStop();
        yield* restarted.reconcileAtStart(CONTINUING_TURN);
        yield* restarted.respond(OPERATOR, {
          approvalId: kept.approvalId,
          commandId: "command_early",
          decision: "approve_for_session",
          requestDigest: kept.requestDigest,
        });

        expect(yield* restarted.ask(askAgain)).toEqual({
          decision: "approve",
          forSession: true,
        });
        expect((yield* restarted.list({ limit: 10 })).items).toEqual([]);

        const again = yield* Effect.forkChild(restarted.ask(askAgain));
        const opened = yield* pendingOf(restarted);
        expect(opened.approvalId).not.toBe(kept.approvalId);
        yield* Fiber.interrupt(again);
      }),
  );

  it.effect("hands no remembered answer to an ask past the expiry", () =>
    Effect.gen(function* () {
      const { kept, restarted } = yield* keptAcrossStop();
      yield* restarted.reconcileAtStart(CONTINUING_TURN);
      yield* restarted.respond(OPERATOR, {
        approvalId: kept.approvalId,
        commandId: "command_early",
        decision: "approve",
        requestDigest: kept.requestDigest,
      });
      yield* TestClock.adjust("10 minutes");

      const again = yield* Effect.forkChild(restarted.ask(askAgain));
      const opened = yield* pendingOf(restarted);
      expect(opened.approvalId).not.toBe(kept.approvalId);
      yield* Fiber.interrupt(again);
    }),
  );

  it.effect("expires when no ask claims it by its expiry", () =>
    Effect.gen(function* () {
      const { database, kept, restarted } = yield* keptAcrossStop();
      yield* restarted.reconcileAtStart(CONTINUING_TURN);
      yield* Effect.forkChild(restarted.expireKept);
      yield* Effect.yieldNow;
      yield* TestClock.adjust("9 minutes");
      expect((yield* restarted.show(kept.approvalId)).approval.status).toBe(
        "pending",
      );

      yield* TestClock.adjust("1 minute");
      expect((yield* restarted.show(kept.approvalId)).approval).toMatchObject({
        resolution: { actorId: "node", reason: "No person answered in time." },
        status: "expired",
      });
      expect(methodsOf(database, kept.approvalId)).toContain("approval.expire");
      expect(
        yield* failureCode(
          restarted.respond(OPERATOR, {
            approvalId: kept.approvalId,
            commandId: "command_late",
            decision: "approve",
            requestDigest: kept.requestDigest,
          }),
        ),
      ).toBe("approval_closed");
    }),
  );

  it.effect(
    "refuses an answer at exactly its expiry before any sweep closes it",
    () =>
      Effect.gen(function* () {
        const { database, kept, restarted } = yield* keptAcrossStop();
        yield* TestClock.adjust(
          Date.parse(kept.expiresAt) - Date.parse(kept.createdAt),
        );
        expect(
          yield* failureCode(
            restarted.respond(OPERATOR, {
              approvalId: kept.approvalId,
              commandId: "command_at_expiry",
              decision: "approve",
              requestDigest: kept.requestDigest,
            }),
          ),
        ).toBe("approval_expired");
        expect((yield* restarted.show(kept.approvalId)).approval).toEqual(kept);
        expect(methodsOf(database, kept.approvalId)).toEqual([
          "approval.request",
        ]);
      }),
  );

  it.effect("leaves a claimed request to the wait that claimed it", () =>
    Effect.gen(function* () {
      const { database, kept, restarted } = yield* keptAcrossStop();
      yield* restarted.reconcileAtStart(CONTINUING_TURN);
      yield* Effect.forkChild(restarted.expireKept);
      yield* Effect.yieldNow;
      const asked = yield* Effect.forkChild(restarted.ask(askAgain));
      yield* Effect.yieldNow;
      yield* TestClock.adjust("10 minutes");
      expect(yield* Fiber.join(asked)).toEqual({
        decision: "deny",
        reason: "No person answered in time.",
      });
      expect(
        methodsOf(database, kept.approvalId).filter(
          (method) => method === "approval.expire",
        ),
      ).toHaveLength(1);
    }),
  );

  it.effect("is closed expired at start once its expiry has passed", () =>
    Effect.gen(function* () {
      const { database, kept, restarted } = yield* keptAcrossStop();
      yield* TestClock.adjust("11 minutes");
      yield* restarted.reconcileAtStart(CONTINUING_TURN);
      expect((yield* restarted.show(kept.approvalId)).approval).toMatchObject({
        resolution: { actorId: "node", reason: "No person answered in time." },
        status: "expired",
      });
      expect(methodsOf(database, kept.approvalId)).toContain("approval.expire");
    }),
  );

  it.effect(
    "is denied at start when its Session does not go on after that turn",
    () =>
      Effect.gen(function* () {
        const { database, kept, restarted } = yield* keptAcrossStop();
        yield* restarted.reconcileAtStart(new Set(["turn_other"]));
        expect((yield* restarted.show(kept.approvalId)).approval).toMatchObject(
          {
            resolution: {
              actorId: "node",
              reason: "The Node restarted before a person answered.",
            },
            status: "cancelled",
          },
        );
        expect(methodsOf(database, kept.approvalId)).toContain(
          "approval.cancel",
        );
        const again = yield* Effect.forkChild(restarted.ask(askAgain));
        const opened = yield* pendingOf(restarted);
        expect(opened.approvalId).not.toBe(kept.approvalId);
        yield* Fiber.interrupt(again);
      }),
  );

  it.effect(
    "is denied when its turn ends again and the Node is not stopping",
    () =>
      Effect.gen(function* () {
        const { database, kept, restarted } = yield* keptAcrossStop();
        yield* restarted.reconcileAtStart(CONTINUING_TURN);
        const asked = yield* Effect.forkChild(restarted.ask(askAgain));
        yield* Effect.yieldNow;
        yield* Fiber.interrupt(asked);
        expect((yield* restarted.show(kept.approvalId)).approval.status).toBe(
          "cancelled",
        );
        expect(methodsOf(database, kept.approvalId)).toContain(
          "approval.cancel",
        );
      }),
  );
});

/** A person's answer to the kept question. */
const answerKept = (
  restarted: ReturnType<typeof makeApprovalService>,
  kept: Approval,
) =>
  restarted.respond(OPERATOR, {
    answer: "SQLite",
    approvalId: kept.approvalId,
    commandId: "command_answer_kept",
    decision: "answer",
    requestDigest: kept.requestDigest,
  });

/** Records each kept request the hook resumes, as the Node's resume would. */
const recording = () => {
  const resumed: string[] = [];
  const hook = (approval: Approval) =>
    Effect.sync(() => {
      resumed.push(approval.approvalId);
    });
  return { hook, resumed };
};

describe("a decision on a kept request whose turn waits for a person", () => {
  it.effect("resumes the cut turn once, on the person's first decision", () =>
    Effect.gen(function* () {
      const { hook, resumed } = recording();
      const { kept, restarted } = yield* keptAcrossStop(command, hook);
      yield* restarted.reconcileAtStart(CONTINUING_TURN, CONTINUING_TURN);
      const decision = {
        approvalId: kept.approvalId,
        commandId: "command_answer_waiting",
        decision: "approve",
        requestDigest: kept.requestDigest,
      } as const;
      yield* restarted.respond(OPERATOR, decision);
      yield* restarted.respond(OPERATOR, decision);

      expect(resumed).toEqual([kept.approvalId]);
      expect(yield* restarted.ask(askAgain)).toEqual({
        decision: "approve",
        forSession: false,
      });
    }),
  );

  it.effect("resumes on the answer to a question", () =>
    Effect.gen(function* () {
      const { hook, resumed } = recording();
      const { kept, restarted } = yield* keptAcrossStop(question, hook);
      yield* restarted.reconcileAtStart(CONTINUING_TURN, CONTINUING_TURN);
      yield* restarted.respond(OPERATOR, {
        answer: "SQLite",
        approvalId: kept.approvalId,
        commandId: "command_answer_question",
        decision: "answer",
        requestDigest: kept.requestDigest,
      });

      expect(resumed).toEqual([kept.approvalId]);
    }),
  );

  it.effect("resumes before the answer is held for a kept-answer turn", () =>
    Effect.gen(function* () {
      const heldAtResume: number[] = [];
      const service: { current?: ReturnType<typeof makeApprovalService> } = {};
      const { kept, restarted } = yield* keptAcrossStop(question, () =>
        Effect.suspend(
          () => service.current?.heldAnswers ?? Effect.succeed([]),
        ).pipe(
          Effect.map((held) => {
            heldAtResume.push(held.length);
          }),
        ),
      );
      service.current = restarted;
      yield* restarted.reconcileAtStart(CONTINUING_TURN, CONTINUING_TURN);
      yield* answerKept(restarted, kept);

      expect(heldAtResume).toEqual([0]);
      expect(yield* restarted.heldAnswers).toHaveLength(1);
    }),
  );

  it.effect("resumes nothing when a worker already asked again", () =>
    Effect.gen(function* () {
      const { hook, resumed } = recording();
      const { kept, restarted } = yield* keptAcrossStop(command, hook);
      yield* restarted.reconcileAtStart(CONTINUING_TURN, CONTINUING_TURN);
      const asked = yield* Effect.forkChild(restarted.ask(askAgain));
      yield* Effect.yieldNow;
      yield* restarted.respond(OPERATOR, {
        approvalId: kept.approvalId,
        commandId: "command_answer_claimed",
        decision: "approve",
        requestDigest: kept.requestDigest,
      });
      yield* Fiber.join(asked);

      expect(resumed).toEqual([]);
    }),
  );

  it.effect(
    "resumes the cut turn once at the expiry, and refuses a later answer",
    () =>
      Effect.gen(function* () {
        const { hook, resumed } = recording();
        const { kept, restarted } = yield* keptAcrossStop(command, hook);
        yield* restarted.reconcileAtStart(CONTINUING_TURN, CONTINUING_TURN);
        yield* Effect.forkChild(restarted.expireKept);
        yield* Effect.yieldNow;
        yield* TestClock.adjust("10 minutes");

        expect(resumed).toEqual([kept.approvalId]);
        expect((yield* restarted.show(kept.approvalId)).approval.status).toBe(
          "expired",
        );
        expect(
          yield* failureCode(
            restarted.respond(OPERATOR, {
              approvalId: kept.approvalId,
              commandId: "command_answer_late",
              decision: "approve",
              requestDigest: kept.requestDigest,
            }),
          ),
        ).toBe("approval_closed");
        expect(resumed).toEqual([kept.approvalId]);
      }),
  );

  it.effect(
    "resumes nothing for a kept request whose turn the start did not leave waiting, and still wakes its queue",
    () =>
      Effect.gen(function* () {
        const { hook, resumed } = recording();
        const { kept, restarted } = yield* keptAcrossStop(command, hook);
        yield* restarted.reconcileAtStart(CONTINUING_TURN);
        yield* restarted.respond(OPERATOR, {
          approvalId: kept.approvalId,
          commandId: "command_answer_not_waiting",
          decision: "approve",
          requestDigest: kept.requestDigest,
        });

        expect(resumed).toEqual([]);
        expect(yield* restarted.nextKeptSettled).toEqual(["session_01"]);
      }),
  );

  it.effect("refuses an answer after the expiry with no second resume", () =>
    Effect.gen(function* () {
      const { hook, resumed } = recording();
      const { kept, restarted } = yield* keptAcrossStop(command, hook);
      yield* restarted.reconcileAtStart(CONTINUING_TURN);
      yield* Effect.forkChild(restarted.expireKept);
      yield* Effect.yieldNow;
      yield* TestClock.adjust("10 minutes");

      expect(
        yield* failureCode(
          restarted.respond(OPERATOR, {
            approvalId: kept.approvalId,
            commandId: "command_answer_late",
            decision: "approve",
            requestDigest: kept.requestDigest,
          }),
        ),
      ).toBe("approval_closed");
      expect(resumed).toEqual([]);
    }),
  );

  it.effect("keeps the person's decision when the resume fails", () =>
    Effect.gen(function* () {
      const { kept, restarted } = yield* keptAcrossStop(command, () =>
        Effect.fail(makeNodeRuntimeError("internal_error", "Resume failed.")),
      );
      yield* restarted.reconcileAtStart(CONTINUING_TURN, CONTINUING_TURN);
      const answer = yield* restarted.respond(OPERATOR, {
        approvalId: kept.approvalId,
        commandId: "command_answer_failed_resume",
        decision: "approve",
        requestDigest: kept.requestDigest,
      });

      expect(answer.approval.status).toBe("approved");
      expect(yield* restarted.nextKeptSettled).toEqual(["session_01"]);
    }),
  );

  it.effect(
    "names its Session once for a wake after the decision, so its held queue runs",
    () =>
      Effect.gen(function* () {
        const { kept, restarted } = yield* keptAcrossStop(command);
        yield* restarted.reconcileAtStart(CONTINUING_TURN, CONTINUING_TURN);
        const waiting = yield* Effect.forkChild(restarted.nextKeptSettled);
        yield* Effect.yieldNow;
        expect(waiting.pollUnsafe()).toBeUndefined();

        yield* restarted.respond(OPERATOR, {
          approvalId: kept.approvalId,
          commandId: "command_answer_wake",
          decision: "approve",
          requestDigest: kept.requestDigest,
        });

        expect(yield* Fiber.join(waiting)).toEqual(["session_01"]);
      }),
  );

  it.effect(
    "names its Session for a wake at the expiry, so its held queue runs",
    () =>
      Effect.gen(function* () {
        const { kept, restarted } = yield* keptAcrossStop(command);
        yield* restarted.reconcileAtStart(CONTINUING_TURN, CONTINUING_TURN);
        yield* Effect.forkChild(restarted.expireKept);
        yield* Effect.yieldNow;
        const waiting = yield* Effect.forkChild(restarted.nextKeptSettled);
        yield* TestClock.adjust("10 minutes");

        expect(yield* Fiber.join(waiting)).toEqual(["session_01"]);
        expect((yield* restarted.show(kept.approvalId)).approval.status).toBe(
          "expired",
        );
      }),
  );
});

describe("an answer to a kept question no ask claimed", () => {
  it.effect(
    "is held, past the question's expiry, until the Node hands it over",
    () =>
      Effect.gen(function* () {
        const { kept, restarted } = yield* keptAcrossStop(question);
        yield* restarted.reconcileAtStart(CONTINUING_TURN);
        yield* Effect.forkChild(restarted.expireKept);
        yield* Effect.yieldNow;
        expect(yield* restarted.heldAnswers).toEqual([]);

        yield* answerKept(restarted, kept);
        const [held] = yield* restarted.heldAnswers;
        expect(held).toMatchObject({
          approvalId: kept.approvalId,
          resolution: { answer: "SQLite" },
          status: "answered",
        });
        yield* TestClock.adjust("11 minutes");
        expect(yield* restarted.heldAnswers).toHaveLength(1);
        expect((yield* restarted.show(kept.approvalId)).approval.status).toBe(
          "answered",
        );

        yield* restarted.releaseHeld(kept.approvalId);
        expect(yield* restarted.heldAnswers).toEqual([]);
      }),
  );

  it.effect("is taken by an exact ask, and then no longer held", () =>
    Effect.gen(function* () {
      const { kept, restarted } = yield* keptAcrossStop(question);
      yield* restarted.reconcileAtStart(CONTINUING_TURN);
      yield* answerKept(restarted, kept);

      expect(yield* restarted.ask({ ...question, turnId: "turn_02" })).toEqual({
        answer: "SQLite",
        decision: "answer",
      });
      expect(yield* restarted.heldAnswers).toEqual([]);
    }),
  );

  it.effect("is no longer claimed by an ask once the Node handed it over", () =>
    Effect.gen(function* () {
      const { kept, restarted } = yield* keptAcrossStop(question);
      yield* restarted.reconcileAtStart(CONTINUING_TURN);
      yield* answerKept(restarted, kept);
      yield* restarted.releaseHeld(kept.approvalId);

      const again = yield* Effect.forkChild(
        restarted.ask({ ...question, turnId: "turn_02" }),
      );
      const opened = yield* pendingOf(restarted);
      expect(opened.approvalId).not.toBe(kept.approvalId);
      yield* Fiber.interrupt(again);
    }),
  );

  it.effect("holds no decision on a kept command approval", () =>
    Effect.gen(function* () {
      const { kept, restarted } = yield* keptAcrossStop();
      yield* restarted.reconcileAtStart(CONTINUING_TURN);
      yield* restarted.respond(OPERATOR, {
        approvalId: kept.approvalId,
        commandId: "command_approve_kept",
        decision: "approve",
        requestDigest: kept.requestDigest,
      });
      expect(yield* restarted.heldAnswers).toEqual([]);
    }),
  );
});
