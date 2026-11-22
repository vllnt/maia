import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import {
  type Approval,
  type ApprovalGrants,
  type ApprovalRespondParameters,
  DEFAULT_SESSION_GUARD_LIMITS,
} from "@maiaos/protocol";
import { Effect, Fiber, Semaphore } from "effect";
import { describe, expect } from "vitest";

import type { WorkerApprovalAsk } from "../harness/conversation/index.js";
import type { NodeRuntimeError } from "../runtime/errors/index.js";
import {
  confirmProjectGuard,
  previewProjectGuard,
} from "../session-guard/index.js";
import { CurrentNodeSettings, defaultNodeSettings } from "../settings/index.js";
import { seedSessionTestProject } from "../testing/database.js";
import {
  insertSession,
  openPortLeaseDatabase,
  operator,
} from "../testing/port-lease-database.js";

import { coordinatorResponder } from "./coordinator.js";
import {
  COORDINATOR_APPROVAL_ACTOR,
  type HeadlessApprovals,
  readHeadlessApprovals,
} from "./grant.js";
import { makeApprovalService } from "./service.js";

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
  reason: undefined,
  summary: "Database\nWhich one?",
};

const respondAsCoordinator = (
  approvals: ReturnType<typeof makeApprovalService>,
  parameters: ApprovalRespondParameters,
  mode: HeadlessApprovals = "on",
) => coordinatorResponder(approvals, mode)(parameters);

const recordedAt = "2026-11-02T00:00:00.000Z";

/** A person's guard change through the real preview and confirmation; returns the new revision. */
const grant = (
  database: DatabaseSync,
  coordinator: ApprovalGrants["coordinator"],
  expectedRevision: string,
) => {
  const projectId = "project_ports";
  const parameters = {
    approvalGrants: { coordinator },
    commandId: `command_guard_${projectId}_${expectedRevision}`,
    expectedRevision,
    limits: DEFAULT_SESSION_GUARD_LIMITS,
    projectId,
  };
  const preview = previewProjectGuard(
    database,
    { actorId: operator.actorId, parameters },
    recordedAt,
  );
  return confirmProjectGuard(
    database,
    {
      actorId: operator.actorId,
      parameters: {
        ...parameters,
        inputDigest: preview.inputDigest,
        proof: preview.proof,
      },
    },
    recordedAt,
  ).guard.revision;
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

const pendingOf = (approvals: ReturnType<typeof makeApprovalService>) =>
  Effect.gen(function* () {
    yield* Effect.yieldNow;
    const first = (yield* approvals.list({ limit: 10 })).items.find(
      (item) => item.status === "pending",
    );
    if (first === undefined) throw new Error("No pending approval.");
    return first;
  }).pipe(Effect.eventually);

const answerOf = (approval: Approval, commandId: string) =>
  ({
    approvalId: approval.approvalId,
    commandId,
    requestDigest: approval.requestDigest,
  }) as const;

const failureCode = <TValue>(effect: Effect.Effect<TValue, NodeRuntimeError>) =>
  Effect.map(Effect.flip(effect), (error) => error.code);

const receiptActor = (database: DatabaseSync, approvalId: string) =>
  database
    .prepare(
      "SELECT actor_id AS actorId FROM command_receipts WHERE target_id = ? AND method = 'approval.respond'",
    )
    .all(approvalId);

const eventsOf = (database: DatabaseSync, approvalId: string) =>
  database
    .prepare(
      `SELECT e.event_type AS eventType, r.actor_id AS actorId,
              json_extract(e.payload_json, '$.actorId') AS payloadActorId,
              json_extract(e.payload_json, '$.guardRevision') AS payloadGuardRevision
       FROM domain_events e LEFT JOIN command_receipts r ON r.command_id = e.command_id
       WHERE e.aggregate_id = ? AND e.aggregate_type = 'approval' ORDER BY e.aggregate_sequence`,
    )
    .all(approvalId);

const resultOf = (database: DatabaseSync, approvalId: string): unknown =>
  JSON.parse(
    (
      database
        .prepare(
          "SELECT result_json AS resultJson FROM command_receipts WHERE target_id = ? AND method = 'approval.respond'",
        )
        .get(approvalId) as { resultJson: string }
    ).resultJson,
  );

describe("a coordinator answering an approval (D-199)", () => {
  it.effect("is refused with no grant, and the worker keeps waiting", () =>
    Effect.gen(function* () {
      const { approvals } = yield* setup;
      yield* Effect.forkChild(approvals.ask(command));
      const pending = yield* pendingOf(approvals);
      expect(
        yield* failureCode(
          respondAsCoordinator(approvals, {
            ...answerOf(pending, "command_a"),
            decision: "approve",
          }),
        ),
      ).toBe("role_denied");
      expect((yield* approvals.show(pending.approvalId)).approval.status).toBe(
        "pending",
      );
    }),
  );

  it.effect(
    "answers a question at the answer level, including one pending before the grant, and records the guard revision",
    () =>
      Effect.gen(function* () {
        const { approvals, database } = yield* setup;
        const asked = yield* Effect.forkChild(approvals.ask(question));
        const pending = yield* pendingOf(approvals);
        expect(grant(database, "answer", "0")).toBe("1");
        const answered = yield* respondAsCoordinator(approvals, {
          ...answerOf(pending, "command_answer"),
          answer: "SQLite",
          decision: "answer",
        });
        expect(answered).toMatchObject({
          approval: {
            resolution: {
              actorId: COORDINATOR_APPROVAL_ACTOR,
              guardRevision: "1",
            },
          },
          receipt: { actorId: COORDINATOR_APPROVAL_ACTOR },
        });
        expect(yield* Fiber.join(asked)).toEqual({
          answer: "SQLite",
          decision: "answer",
        });
        expect(receiptActor(database, pending.approvalId)).toEqual([
          { actorId: COORDINATOR_APPROVAL_ACTOR },
        ]);
        expect(resultOf(database, pending.approvalId)).toMatchObject({
          resolution: { guardRevision: "1" },
        });
        expect(eventsOf(database, pending.approvalId)).toMatchObject([
          { actorId: "actor_session_01", eventType: "approval.requested" },
          {
            actorId: COORDINATOR_APPROVAL_ACTOR,
            eventType: "approval.resolved",
            payloadActorId: COORDINATOR_APPROVAL_ACTOR,
            payloadGuardRevision: "1",
          },
        ]);
      }),
  );

  it.effect(
    "never answers a host-authority Session's request, though a person can",
    () =>
      Effect.gen(function* () {
        const { approvals, database } = yield* setup;
        database
          .prepare(
            "INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime, profile, state, revision, created_at, updated_at, host_authority) VALUES ('session_host', 'workspace_ports', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?, 1)",
          )
          .run(recordedAt, recordedAt);
        grant(database, "decide", "0");
        yield* Effect.forkChild(
          approvals.ask({ ...command, sessionId: "session_host" }),
        );
        const pending = yield* pendingOf(approvals);
        const approve = {
          ...answerOf(pending, "command_coordinator"),
          decision: "approve",
        } as const;
        expect(
          yield* failureCode(respondAsCoordinator(approvals, approve)),
        ).toBe("role_denied");
        expect(
          (yield* approvals.show(pending.approvalId)).approval.status,
        ).toBe("pending");
        expect(receiptActor(database, pending.approvalId)).toEqual([]);
        const person = yield* approvals.respond(operator.actorId, {
          ...approve,
          commandId: "command_person",
        });
        expect(person.approval.status).not.toBe("pending");
        expect(receiptActor(database, pending.approvalId)).toEqual([
          { actorId: operator.actorId },
        ]);
      }),
  );

  it.effect("needs decide to approve or deny, and replays by command id", () =>
    Effect.gen(function* () {
      const { approvals, database } = yield* setup;
      grant(database, "answer", "0");
      yield* Effect.forkChild(approvals.ask(command));
      const refused = yield* pendingOf(approvals);
      expect(
        yield* failureCode(
          respondAsCoordinator(approvals, {
            ...answerOf(refused, "command_deny"),
            decision: "deny",
          }),
        ),
      ).toBe("role_denied");
      grant(database, "decide", "1");
      const approve = {
        ...answerOf(refused, "command_approve"),
        decision: "approve",
      } as const;
      const first = yield* respondAsCoordinator(approvals, approve);
      expect(first).toMatchObject({
        approval: { resolution: { guardRevision: "2" } },
        delivery: "new",
      });
      const replay = yield* respondAsCoordinator(approvals, approve);
      expect(replay).toMatchObject({
        delivery: "duplicate",
        receipt: first.receipt,
      });
      expect(
        yield* failureCode(
          respondAsCoordinator(approvals, {
            ...approve,
            commandId: "command_again",
            decision: "deny",
          }),
        ),
      ).toBe("approval_closed");
      expect(receiptActor(database, refused.approvalId)).toHaveLength(1);
    }),
  );

  it.effect(
    "refuses an answer after the grant was revoked, and keeps one already committed",
    () =>
      Effect.gen(function* () {
        const { approvals, database } = yield* setup;
        grant(database, "decide", "0");
        yield* Effect.forkChild(approvals.ask(command));
        const first = yield* pendingOf(approvals);
        yield* respondAsCoordinator(approvals, {
          ...answerOf(first, "command_first"),
          decision: "approve",
        });
        yield* Effect.forkChild(
          approvals.ask({ ...command, turnId: "turn_02" }),
        );
        const second = yield* pendingOf(approvals);
        expect(grant(database, "none", "1")).toBe("2");
        expect(
          yield* failureCode(
            respondAsCoordinator(approvals, {
              ...answerOf(second, "command_second"),
              decision: "approve",
            }),
          ),
        ).toBe("role_denied");
        expect((yield* approvals.show(first.approvalId)).approval.status).toBe(
          "approved",
        );
      }),
  );

  it.effect("is refused for an approval of a Session of another Project", () =>
    Effect.gen(function* () {
      const { approvals, database } = yield* setup;
      seedSessionTestProject(database, "project_other", { recordedAt });
      database
        .prepare(
          "INSERT INTO workspaces(workspace_id, project_id, name, kind, state, revision, created_at, updated_at) VALUES ('workspace_other', 'project_other', 'main', 'local-main', 'ready', 1, ?, ?)",
        )
        .run(recordedAt, recordedAt);
      database
        .prepare(
          "INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime, profile, state, revision, created_at, updated_at) VALUES ('session_other', 'workspace_other', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?)",
        )
        .run(recordedAt, recordedAt);
      grant(database, "decide", "0");
      yield* Effect.forkChild(
        approvals.ask({
          ...command,
          sessionId: "session_other",
          workspaceId: "workspace_other",
        }),
      );
      const foreign = yield* pendingOf(approvals);
      expect(
        yield* failureCode(
          respondAsCoordinator(approvals, {
            ...answerOf(foreign, "command_foreign"),
            decision: "approve",
          }),
        ),
      ).toBe("role_denied");
      expect((yield* approvals.show(foreign.approvalId)).approval.status).toBe(
        "pending",
      );
    }),
  );

  it.effect(
    "is refused for an unknown approval exactly as for a missing grant",
    () =>
      Effect.gen(function* () {
        const { approvals, database } = yield* setup;
        grant(database, "decide", "0");
        const error = yield* Effect.flip(
          respondAsCoordinator(approvals, {
            approvalId: "approval_unknown",
            commandId: "command_x",
            decision: "approve",
            requestDigest: `sha256:${"0".repeat(64)}`,
          }),
        );
        expect([error.code, error.message]).toEqual([
          "role_denied",
          expect.stringContaining("not granted"),
        ]);
      }),
  );

  it.effect("is refused whatever the grant when the kill switch is off", () =>
    Effect.gen(function* () {
      const { approvals, database } = yield* setup;
      grant(database, "decide", "0");
      yield* Effect.forkChild(approvals.ask(command));
      const pending = yield* pendingOf(approvals);
      const approve = {
        ...answerOf(pending, "command_off"),
        decision: "approve",
      } as const;
      expect(
        yield* failureCode(respondAsCoordinator(approvals, approve, "off")),
      ).toBe("role_denied");
      expect(
        (yield* respondAsCoordinator(approvals, approve, "on")).delivery,
      ).toBe("new");
    }),
  );

  it.effect("refuses a reused command ID like any other ungranted answer", () =>
    Effect.gen(function* () {
      const { approvals, database } = yield* setup;
      grant(database, "decide", "0");
      yield* Effect.forkChild(approvals.ask(command));
      const pending = yield* pendingOf(approvals);
      const approve = {
        ...answerOf(pending, "command_reused"),
        decision: "approve",
      } as const;
      yield* respondAsCoordinator(approvals, approve);
      const changed = { ...approve, decision: "deny" } as const;
      expect(
        yield* failureCode(respondAsCoordinator(approvals, changed, "off")),
      ).toBe("role_denied");
      expect(grant(database, "none", "1")).toBe("2");
      expect(yield* failureCode(respondAsCoordinator(approvals, changed))).toBe(
        "role_denied",
      );
      expect(yield* failureCode(respondAsCoordinator(approvals, approve))).toBe(
        "role_denied",
      );
      grant(database, "decide", "2");
      expect((yield* respondAsCoordinator(approvals, approve)).delivery).toBe(
        "duplicate",
      );
    }),
  );

  it.effect(
    "refuses a damaged record like any other ungranted answer, and leaves a person's real error",
    () =>
      Effect.gen(function* () {
        const { approvals, database } = yield* setup;
        grant(database, "decide", "0");
        yield* Effect.forkChild(approvals.ask(command));
        const pending = yield* pendingOf(approvals);
        database
          .prepare(
            "UPDATE session_approvals SET record_json = '{}' WHERE approval_id = ?",
          )
          .run(pending.approvalId);
        const approve = {
          ...answerOf(pending, "command_damaged"),
          decision: "approve",
        } as const;
        expect(
          yield* failureCode(respondAsCoordinator(approvals, approve)),
        ).toBe("role_denied");
        expect(
          yield* failureCode(respondAsCoordinator(approvals, approve, "off")),
        ).toBe("role_denied");
        expect(
          yield* failureCode(approvals.respond("actor_local_user", approve)),
        ).toBe("storage_corrupt");
      }),
  );

  it.effect(
    "starts with the mode of node.headless_approvals, on by default",
    () =>
      Effect.gen(function* () {
        const modes = yield* Effect.forEach(["off", "on"] as const, (mode) =>
          readHeadlessApprovals.pipe(
            Effect.provideService(CurrentNodeSettings, {
              ...defaultNodeSettings,
              headlessApprovals: mode,
            }),
          ),
        );
        expect([yield* readHeadlessApprovals, ...modes]).toEqual([
          "on",
          "off",
          "on",
        ]);
      }),
  );
});
