import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import type { Approval } from "@maiaos/protocol";
import { Effect, Fiber, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import type { WorkerApprovalAsk } from "../harness/conversation/index.js";
import type { NodeRuntimeError } from "../runtime/errors/index.js";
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
        expect(yield* restarted.cancelAbandoned).toBe(1);
        expect(
          (yield* restarted.show(pending.approvalId)).approval.status,
        ).toBe("cancelled");
        yield* Fiber.interrupt(asked);
      }),
  );
});
