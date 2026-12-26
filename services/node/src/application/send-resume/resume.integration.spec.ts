import { it } from "@effect/vitest";
import { EXECUTOR_IDS, type Turn } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { pruneOldest } from "../../events/index.js";
import { CODEX_COMMANDS } from "../../harness/codex/index.js";
import type {
  ExecutorRuntimeService,
  ExecutorSessionActivationInput,
} from "../../harness/conversation/index.js";
import { makeExecutorRegistry } from "../../harness/registry/index.js";
import { parseHandoff } from "../../session/handoff/index.js";
import {
  steerUnsupported,
  testRegistration,
} from "../../testing/fake-runtimes/index.js";
import { sessionPrincipalFixtureWithHeadroom } from "../testing/session-principal.js";

/** Native resume refuses once, then a fresh runtime may itself recover. */
const fixture = Effect.gen(function* () {
  const launches: ExecutorSessionActivationInput[] = [];
  const runtime: ExecutorRuntimeService = {
    activateSession: (input) =>
      Effect.gen(function* () {
        launches.push(input);
        if (input.request.kind === "resume" && launches.length === 2) return;
        yield* input.onStarted({
          executableVersion: "1.0.0",
          runtimeSessionId:
            input.request.kind === "resume"
              ? input.request.runtimeSessionId
              : `runtime_${String(launches.length)}`,
          runtimeThreadId:
            input.request.kind === "resume"
              ? input.request.runtimeThreadId
              : `thread_${String(launches.length)}`,
        });
      }),
    interruptRunningTurn: () => Effect.die("No turn is interrupted."),
    observeSessions: Effect.succeed([]),
    steerRunningTurn: steerUnsupported,
    stopSession: () => Effect.succeed(true),
    wakeSession: () => Effect.void,
  };
  const executors = yield* makeExecutorRegistry([
    {
      ...testRegistration(EXECUTOR_IDS.codex, runtime, {
        resume: true,
        turnStart: true,
      }),
      commands: CODEX_COMMANDS,
    },
  ]);
  const node = yield* sessionPrincipalFixtureWithHeadroom(Effect.void, {
    executors,
  });
  const connectionId = yield* node.connection(4);
  const created = yield* node.operator({
    method: "session.create",
    parameters: {
      commandId: "command_create",
      connectionId,
      expectedRevision: "0",
      workspaceId: node.workspaceId,
    },
  });
  if (created.method !== "session.create")
    return yield* Effect.die("Expected a created Session.");
  const sessionId = created.session.id;
  yield* node.operator({
    method: "session.start",
    parameters: {
      commandId: "command_start",
      expectedRevision: created.session.revision,
      sessionId,
    },
  });
  return { ...node, launches, sessionId };
});

type Fixture = Effect.Success<typeof fixture>;

const launchOf = (node: Fixture, index: number) => {
  const launch = node.launches[index];
  if (launch === undefined) throw new Error("Expected a runtime launch.");
  return launch;
};

const send = (node: Fixture, commandId: string, text: string) =>
  Effect.gen(function* () {
    const { session } = yield* node.database.showSession(node.sessionId);
    return yield* node.operator({
      method: "turn.send",
      parameters: {
        commandId,
        expectedRevision: session.revision,
        input: { text, type: "text" },
        sessionId: node.sessionId,
      },
    });
  });

const takeTurn = (launch: ExecutorSessionActivationInput) =>
  Effect.gen(function* () {
    const turn = yield* launch.turns.claimNext();
    if (turn === undefined) return yield* Effect.die("Expected a queued turn.");
    return turn;
  });

const complete = (launch: ExecutorSessionActivationInput, turn: Turn) =>
  launch.turns
    .onStarted({ runtimeTurnId: `runtime_${turn.id}`, turnId: turn.id })
    .pipe(
      Effect.andThen(
        launch.turns.onCompleted({
          responseText: "Earlier answer.",
          turnId: turn.id,
        }),
      ),
    );

const command = (node: Fixture, ordinal = 0) =>
  Effect.gen(function* () {
    const parameters = {
      command: "review",
      commandId: `command_review_${String(ordinal)}`,
      expectedRevision: (yield* node.database.showSession(node.sessionId))
        .session.revision,
      sessionId: node.sessionId,
    };
    const preview = yield* node.operator({
      method: "session.command.preview",
      parameters,
    });
    if (preview.method !== "session.command.preview")
      return yield* Effect.die("Expected a command preview.");
    yield* node.operator({
      method: "session.command.confirm",
      parameters: {
        ...parameters,
        inputDigest: preview.inputDigest,
        proof: preview.proof,
        validUntil: preview.validUntil,
      },
    });
  });

const pruneAll = (node: Fixture) =>
  pruneOldest(node.raw, {
    cutoffMs: Number.MAX_SAFE_INTEGER,
    limit: 1000,
    maxBytes: Number.MAX_SAFE_INTEGER,
  });

const countEvents = (node: Fixture, eventType: string) =>
  (
    node.raw
      .prepare(
        `SELECT COUNT(*) AS count FROM domain_events
         WHERE aggregate_type = 'session' AND aggregate_id = ? AND event_type = ?`,
      )
      .get(node.sessionId, eventType) as { count: number }
  ).count;

const keptHandoffs = (node: Fixture) =>
  (
    node.raw
      .prepare(
        "SELECT COUNT(*) AS count FROM session_restart_handoffs WHERE session_id = ?",
      )
      .get(node.sessionId) as { count: number }
  ).count;

/** Makes every write of the kept handoff fail, as a full disk or a crash would. */
const failHandoffWrites = (node: Fixture) => {
  node.raw.exec(`
    CREATE TRIGGER fail_handoff_insert BEFORE INSERT ON session_restart_handoffs
      BEGIN SELECT RAISE(ABORT, 'handoff write failed'); END;
    CREATE TRIGGER fail_handoff_update BEFORE UPDATE ON session_restart_handoffs
      BEGIN SELECT RAISE(ABORT, 'handoff write failed'); END;
    CREATE TRIGGER fail_handoff_delete BEFORE DELETE ON session_restart_handoffs
      BEGIN SELECT RAISE(ABORT, 'handoff write failed'); END;
  `);
};

const allowHandoffWrites = (node: Fixture) => {
  node.raw.exec(`
    DROP TRIGGER fail_handoff_insert;
    DROP TRIGGER fail_handoff_update;
    DROP TRIGGER fail_handoff_delete;
  `);
};

const restart = (node: Fixture, withCommand = false) =>
  Effect.gen(function* () {
    yield* send(node, "command_history", "Earlier question.");
    yield* complete(launchOf(node, 0), yield* takeTurn(launchOf(node, 0)));
    yield* node.operator({
      method: "session.stop",
      parameters: {
        commandId: "command_stop",
        expectedRevision: (yield* node.database.showSession(node.sessionId))
          .session.revision,
        sessionId: node.sessionId,
      },
    });
    yield* withCommand
      ? node.operator({
          method: "session.resume",
          parameters: {
            commandId: "command_resume",
            expectedRevision: (yield* node.database.showSession(node.sessionId))
              .session.revision,
            sessionId: node.sessionId,
          },
        })
      : send(node, "command_continue", "Continue.");
    const resume = launchOf(node, 1);
    yield* resume.onResumeUnavailable ??
      Effect.die("Expected a definitive resume refusal callback.");
    const fresh = launchOf(node, 2);
    expect(fresh.request.kind).toBe("start");
    if (withCommand) yield* command(node);
    return fresh;
  });

const recover = (launch: ExecutorSessionActivationInput) =>
  Effect.gen(function* () {
    yield* launch.onRecovering ?? Effect.die("Expected a recovery callback.");
    if (launch.onUnavailable === undefined)
      return yield* Effect.die("Expected an unavailable callback.");
    yield* launch.onUnavailable(1);
  });

describe("durable restart history acceptance", () => {
  it.effect("keeps history after a prompt is rejected before onStarted", () =>
    Effect.gen(function* () {
      const node = yield* fixture;
      const launch = yield* restart(node);
      const rejected = yield* takeTurn(launch);
      expect(parseHandoff(rejected.input.text, node.sessionId)).toBeDefined();
      yield* launch.turns.onFailed({
        reason: "runtime_failed",
        state: "failed",
        turnId: rejected.id,
      });
      yield* send(node, "command_next", "Try again.");
      const next = yield* takeTurn(launch);
      expect(parseHandoff(next.input.text, node.sessionId)).toMatchObject({
        message: "Try again.",
        turns: expect.stringContaining("Earlier answer."),
      });
      expect((yield* node.database.showTurn(next.id)).turn.input.text).toBe(
        "Try again.",
      );
    }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps unaccepted history through runtime replacement and native resume",
    () =>
      Effect.gen(function* () {
        const node = yield* fixture;
        const fresh = yield* restart(node);
        yield* takeTurn(fresh);
        yield* recover(fresh);
        const resumed = launchOf(node, 3);
        expect(resumed.request.kind).toBe("resume");
        yield* send(node, "command_next", "After recovery.");
        const next = yield* takeTurn(resumed);
        expect(parseHandoff(next.input.text, node.sessionId)).toMatchObject({
          message: "After recovery.",
          turns: expect.stringContaining("Earlier answer."),
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "does not hydrate twice after an ordinary turn starts, including native resume",
    () =>
      Effect.gen(function* () {
        const node = yield* fixture;
        const fresh = yield* restart(node);
        const first = yield* takeTurn(fresh);
        expect(parseHandoff(first.input.text, node.sessionId)).toBeDefined();
        yield* complete(fresh, first);
        yield* send(node, "command_next", "Next step.");
        const next = yield* takeTurn(fresh);
        expect(next.input.text).toBe("Next step.");
        yield* complete(fresh, next);
        yield* recover(fresh);
        yield* send(node, "command_after_recovery", "After recovery.");
        expect((yield* takeTurn(launchOf(node, 3))).input.text).toBe(
          "After recovery.",
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps history after a declared command, then accepts undeclared slash text",
    () =>
      Effect.gen(function* () {
        const node = yield* fixture;
        const fresh = yield* restart(node, true);
        const firstCommand = yield* takeTurn(fresh);
        expect(firstCommand.input.text).toBe("/review");
        yield* complete(fresh, firstCommand);
        // More than one journal page of commands must not hide a later acceptance.
        yield* Effect.forEach(
          Array.from({ length: 25 }, (_, index) => index + 1),
          (ordinal) =>
            Effect.gen(function* () {
              yield* command(node, ordinal);
              yield* complete(fresh, yield* takeTurn(fresh));
            }),
          { discard: true },
        );
        yield* recover(fresh);
        const resumed = launchOf(node, 3);
        yield* send(node, "command_next", "/unknown keep working");
        const next = yield* takeTurn(resumed);
        expect(parseHandoff(next.input.text, node.sessionId)).toMatchObject({
          message: "/unknown keep working",
          turns: expect.stringContaining("Earlier answer."),
        });
        expect(
          parseHandoff(next.input.text, node.sessionId)?.turns,
        ).not.toContain("/review");
        yield* complete(resumed, next);
        yield* send(node, "command_last", "Next step.");
        expect((yield* takeTurn(resumed)).input.text).toBe("Next step.");
      }).pipe(Effect.scoped),
  );

  it.effect("keeps the handoff after a prune deleted the fresh start", () =>
    Effect.gen(function* () {
      const node = yield* fixture;
      const fresh = yield* restart(node);
      pruneAll(node);
      yield* recover(fresh);
      const resumed = launchOf(node, 3);
      expect(resumed.request.kind).toBe("resume");
      expect(
        parseHandoff((yield* takeTurn(resumed)).input.text, node.sessionId),
      ).toMatchObject({
        message: "Continue.",
        turns: expect.stringContaining("Earlier answer."),
      });
    }).pipe(Effect.scoped),
  );

  it.effect("records no fresh start whose kept handoff failed to write", () =>
    Effect.gen(function* () {
      const node = yield* fixture;
      yield* send(node, "command_history", "Earlier question.");
      yield* complete(launchOf(node, 0), yield* takeTurn(launchOf(node, 0)));
      yield* node.operator({
        method: "session.stop",
        parameters: {
          commandId: "command_stop",
          expectedRevision: (yield* node.database.showSession(node.sessionId))
            .session.revision,
          sessionId: node.sessionId,
        },
      });
      yield* send(node, "command_continue", "Continue.");
      const started = countEvents(node, "session.runtime.started");
      failHandoffWrites(node);
      yield* Effect.exit(
        launchOf(node, 1).onResumeUnavailable ??
          Effect.die("Expected a definitive resume refusal callback."),
      );
      allowHandoffWrites(node);
      expect(launchOf(node, 2).request.kind).toBe("start");
      expect(countEvents(node, "session.runtime.started")).toBe(started);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "records no ordinary turn start whose handoff release failed to write",
    () =>
      Effect.gen(function* () {
        const node = yield* fixture;
        const fresh = yield* restart(node);
        const turn = yield* takeTurn(fresh);
        const started = countEvents(node, "turn.started");
        failHandoffWrites(node);
        const exit = yield* Effect.exit(
          fresh.turns.onStarted({
            runtimeTurnId: `runtime_${turn.id}`,
            turnId: turn.id,
          }),
        );
        allowHandoffWrites(node);
        expect(exit._tag).toBe("Failure");
        expect(countEvents(node, "turn.started")).toBe(started);
        expect(keptHandoffs(node)).toBe(1);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "drops the kept handoff once an ordinary turn starts, so a prune replays nothing",
    () =>
      Effect.gen(function* () {
        const node = yield* fixture;
        const fresh = yield* restart(node);
        expect(keptHandoffs(node)).toBe(1);
        yield* complete(fresh, yield* takeTurn(fresh));
        expect(keptHandoffs(node)).toBe(0);
        pruneAll(node);
        yield* recover(fresh);
        const resumed = launchOf(node, 3);
        yield* send(node, "command_next", "Next step.");
        expect((yield* takeTurn(resumed)).input.text).toBe("Next step.");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "leaves native history untouched when no fresh-start marker or kept handoff remains",
    () =>
      Effect.gen(function* () {
        const node = yield* fixture;
        const fresh = yield* restart(node);
        pruneAll(node);
        node.raw.exec("DELETE FROM session_restart_handoffs");
        yield* recover(fresh);
        const resumed = launchOf(node, 3);
        expect(resumed.request.kind).toBe("resume");
        expect((yield* takeTurn(resumed)).input.text).toBe("Continue.");
      }).pipe(Effect.scoped),
  );
});
