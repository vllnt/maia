import { it } from "@effect/vitest";
import { SESSION_RESUME_REFUSED_ERROR_CODES } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { driver, launched, sessionOf } from "../testing/orchestrator.js";
import { sessionPrincipalFixture } from "../testing/session-principal.js";

import {
  childFixture,
  createSession,
  errorOf,
  launchesOf,
  revisionOf,
  sendAt,
  stoppedSession,
  turnsOf,
} from "./testing/send-resume-fixture.js";

describe("a send to a Session that does not run", () => {
  (["stopped", "failed"] as const).forEach((state) => {
    it.effect(
      `resumes a ${state} local orchestrator child through public send`,
      () =>
        Effect.gen(function* () {
          const node = yield* childFixture;
          if (state === "failed")
            node.raw
              .prepare(
                "UPDATE sessions SET state = 'failed' WHERE session_id = ?",
              )
              .run(node.child.id);
          const request = sendAt(
            node.child.id,
            (yield* revisionOf(node, node.child.id)).revision,
          );
          const sent = yield* node.asSession(node.parent.credential, request);
          expect(sent).toMatchObject({
            ok: true,
            result: { delivery: "new", turn: { sessionId: node.child.id } },
          });
          expect(
            sessionOf(
              yield* node.asSession(node.parent.credential, {
                method: "session.show",
                parameters: { sessionId: node.child.id },
              }),
            ).state,
          ).toBe("running");
          expect(
            yield* node.asSession(node.parent.credential, request),
          ).toMatchObject({ ok: true, result: { delivery: "duplicate" } });
          expect(launchesOf(node, node.child.id)).toBe(2);
        }).pipe(Effect.scoped),
    );
  });

  it.effect(
    "requires an explicit child resume to carry its parent's census",
    () =>
      Effect.gen(function* () {
        const node = yield* childFixture;
        const request = {
          method: "session.resume",
          parameters: {
            commandId: "command_explicit_child_resume",
            expectedRevision: (yield* revisionOf(node, node.child.id)).revision,
            sessionId: node.child.id,
          },
        } as const;
        expect(yield* errorOf(node.operator(request))).toBe("storage_conflict");
        expect((yield* revisionOf(node, node.child.id)).state).toBe("stopped");
        expect(launchesOf(node, node.child.id)).toBe(1);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a child send when other children fill its parent's cap",
    () =>
      Effect.gen(function* () {
        const node = yield* childFixture;
        const drive = driver(node, node.parent);
        yield* Effect.forEach([1, 2, 3, 4], (index) =>
          drive.create(`command_sibling_${String(index)}`),
        );
        const request = sendAt(
          node.child.id,
          (yield* revisionOf(node, node.child.id)).revision,
        );
        expect(yield* errorOf(node.operator(request))).toBe(
          "spawn_concurrency_exceeded",
        );
        expect((yield* revisionOf(node, node.child.id)).state).toBe("stopped");
        expect(yield* turnsOf(node, node.child.id)).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "requires a distributed claim when a local parent is a worker",
    () =>
      Effect.gen(function* () {
        const node = yield* sessionPrincipalFixture;
        const sessionId = yield* stoppedSession(node);
        const parent = yield* launched(node, "command_parent", "worker");
        node.raw
          .prepare(
            "INSERT INTO session_delegations(child_session_id, parent_session_id, bound_host_authority, created_at, depth) VALUES (?, ?, 0, ?, 2)",
          )
          .run(sessionId, parent.sessionId, "1970-01-01T00:00:00.000Z");
        const request = sendAt(
          sessionId,
          (yield* revisionOf(node, sessionId)).revision,
        );
        expect(yield* errorOf(node.operator(request))).toBe("storage_conflict");
        expect((yield* revisionOf(node, sessionId)).state).toBe("stopped");
        expect(yield* turnsOf(node, sessionId)).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "resumes a stopped Session at the revision the client saw, then delivers the turn once",
    () =>
      Effect.gen(function* () {
        const node = yield* sessionPrincipalFixture;
        const sessionId = yield* stoppedSession(node);
        const stopped = yield* revisionOf(node, sessionId);
        expect(stopped.state).toBe("stopped");
        expect(yield* errorOf(node.operator(sendAt(sessionId, "1")))).toBe(
          "storage_conflict",
        );
        expect(launchesOf(node, sessionId)).toBe(1);
        const send = sendAt(sessionId, stopped.revision);
        const sent = yield* node.operator(send);
        expect(sent).toMatchObject({
          delivery: "new",
          method: "turn.send",
          turn: { sessionId, state: "queued" },
        });
        expect((yield* revisionOf(node, sessionId)).state).toBe("running");
        expect(launchesOf(node, sessionId)).toBe(2);
        expect(node.executors.woken).toContain(sessionId);
        const retried = yield* node.operator(send);
        expect(retried).toMatchObject({ delivery: "duplicate" });
        if (sent.method !== "turn.send" || retried.method !== "turn.send")
          return yield* Effect.die("Expected turn sends.");
        expect(retried.turn.id).toBe(sent.turn.id);
        expect(yield* turnsOf(node, sessionId)).toEqual([sent.turn.id]);
        expect(launchesOf(node, sessionId)).toBe(2);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "delivers once when the same send arrives again while the first resumes it",
    () =>
      Effect.gen(function* () {
        const node = yield* sessionPrincipalFixture;
        const sessionId = yield* stoppedSession(node);
        const send = sendAt(
          sessionId,
          (yield* revisionOf(node, sessionId)).revision,
        );
        const both = yield* Effect.all(
          [node.operator(send), node.operator(send)],
          { concurrency: "unbounded" },
        );
        expect(
          both.map((result) => "delivery" in result && result.delivery).sort(),
        ).toEqual(["duplicate", "new"]);
        expect(yield* turnsOf(node, sessionId)).toHaveLength(1);
        expect(launchesOf(node, sessionId)).toBe(2);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "finishes a send whose resume landed before its turn, under the same command ID",
    () =>
      Effect.gen(function* () {
        const node = yield* sessionPrincipalFixture;
        const sessionId = yield* stoppedSession(node);
        const stopped = yield* revisionOf(node, sessionId);
        yield* node.operator({
          method: "session.resume",
          parameters: {
            commandId: "command_send.resume",
            expectedRevision: stopped.revision,
            sessionId,
          },
        });
        expect((yield* revisionOf(node, sessionId)).revision).not.toBe(
          stopped.revision,
        );
        const sent = yield* node.operator(sendAt(sessionId, stopped.revision));
        expect(sent).toMatchObject({ delivery: "new" });
        expect(yield* turnsOf(node, sessionId)).toHaveLength(1);
        expect(launchesOf(node, sessionId)).toBe(2);
      }).pipe(Effect.scoped),
  );

  it.effect("resumes a failed Session, then delivers the turn", () =>
    Effect.gen(function* () {
      const node = yield* sessionPrincipalFixture;
      const sessionId = yield* createSession(node, { start: true });
      node.raw
        .prepare("UPDATE sessions SET state = 'failed' WHERE session_id = ?")
        .run(sessionId);
      const failed = yield* revisionOf(node, sessionId);
      expect(failed.state).toBe("failed");
      const sent = yield* node.operator(sendAt(sessionId, failed.revision));
      expect(sent).toMatchObject({
        delivery: "new",
        turn: { state: "queued" },
      });
      expect((yield* revisionOf(node, sessionId)).state).toBe("running");
      expect(launchesOf(node, sessionId)).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.effect("starts an idle Session, then delivers the turn", () =>
    Effect.gen(function* () {
      const node = yield* sessionPrincipalFixture;
      const sessionId = yield* createSession(node, { start: false });
      const idle = yield* revisionOf(node, sessionId);
      expect(idle.state).toBe("idle");
      const sent = yield* node.operator(sendAt(sessionId, idle.revision));
      expect(sent).toMatchObject({
        delivery: "new",
        turn: { state: "queued" },
      });
      expect((yield* revisionOf(node, sessionId)).state).toBe("running");
      expect(launchesOf(node, sessionId)).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses an archived Session with its typed code and resumes nothing",
    () =>
      Effect.gen(function* () {
        const node = yield* sessionPrincipalFixture;
        const sessionId = yield* stoppedSession(node);
        yield* node.operator({
          method: "session.archive",
          parameters: {
            commandId: "command_archive",
            expectedRevision: (yield* revisionOf(node, sessionId)).revision,
            sessionId,
          },
        });
        const archived = yield* revisionOf(node, sessionId);
        const refusal = yield* Effect.flip(
          node.operator(sendAt(sessionId, archived.revision)),
        );
        expect(refusal).toMatchObject({
          code: SESSION_RESUME_REFUSED_ERROR_CODES.archived,
          message: expect.stringContaining("unarchive"),
        });
        expect(yield* turnsOf(node, sessionId)).toEqual([]);
        expect(launchesOf(node, sessionId)).toBe(1);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a Session whose harness this Node does not run with its typed code",
    () =>
      Effect.gen(function* () {
        const node = yield* sessionPrincipalFixture;
        const created = yield* node.operator({
          method: "session.create",
          parameters: {
            commandId: "command_create_legacy",
            expectedRevision: "0",
            workspaceId: node.workspaceId,
          },
        });
        if (created.method !== "session.create")
          return yield* Effect.die("Expected a created Session.");
        const refusal = yield* Effect.flip(
          node.operator(sendAt(created.session.id, created.session.revision)),
        );
        expect(refusal).toMatchObject({
          code: SESSION_RESUME_REFUSED_ERROR_CODES.harness,
          message: expect.stringContaining("Enable its harness"),
        });
        expect((yield* revisionOf(node, created.session.id)).state).toBe(
          "idle",
        );
      }).pipe(Effect.scoped),
  );
});
