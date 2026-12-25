import { it } from "@effect/vitest";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { pruneOldest } from "../../../events/index.js";
import { openTurnContext } from "../../../harness/turn-context/index.js";
import { appendNodeStopping } from "../../../webhooks/index.js";
import { sendTurnRequest } from "../../turn/application/index.js";

import {
  inPlaceSwitch,
  makeInPlaceFixture,
  runNextTurn,
} from "./testing/in-place.js";
import { actorId } from "./testing/node-database.js";

describe("SW1a2 in-place switch, Goal migration, Pi parity and durable fence", () => {
  it.effect(
    "keeps a pending switch handoff across a prune that deletes the switch and the new runtime's start",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();
        const sid = fx.sessionId;
        const send = (commandId: string, text: string) =>
          Effect.gen(function* () {
            const { session } = yield* fx.database.showSession(sid);
            return yield* sendTurnRequest(
              fx.services,
              {
                method: "turn.send",
                parameters: {
                  commandId,
                  expectedRevision: session.revision,
                  input: { text, type: "text" },
                  sessionId: sid,
                },
              },
              actorId,
            );
          });
        yield* send("cmd_p1", "Start on Claude.");
        const claudeAct = fx.activations[0];
        if (!claudeAct) return yield* Effect.die("Missing Claude activation.");
        yield* runNextTurn(
          claudeAct,
          openTurnContext(claudeAct.input.turnContext),
          {
            costUsd: 0.01,
            text: "Claude answered.",
          },
        );
        yield* inPlaceSwitch(fx.services, {
          commandId: "cmd_p_sw",
          sessionId: sid,
          target: { connectionId: fx.codexConn, executor: EXECUTOR_IDS.codex },
        });
        const codexAct = fx.activations[1];
        if (codexAct?.kind !== "vendor")
          return yield* Effect.die("Missing Codex activation.");
        // A newer row on another subject, so the prune can take every Session event.
        appendNodeStopping(fx.rawDb, {
          reason: "stop",
          recordedAt: "2026-11-03T10:00:00.000Z",
        });
        const rows = Number(
          fx.rawDb.prepare("SELECT count(*) AS n FROM domain_events").get()?.n,
        );
        pruneOldest(fx.rawDb, {
          cutoffMs: Number.MAX_SAFE_INTEGER,
          limit: rows - 1,
          maxBytes: Number.MAX_SAFE_INTEGER,
        });
        yield* send("cmd_p2", "Continue on Codex.");
        const claimed = yield* codexAct.input.turns.claimNext();
        expect(claimed?.input.text).toContain(
          "switched claude-code -> codex-cli",
        );
        // A claim retried before the turn starts still finds the handoff.
        const pending = yield* fx.database.readSessionRestartHandoff({
          isDeclaredCommand: () => false,
          sessionId: sid,
        });
        expect(pending?.switched).toMatchObject({
          from: { executor: EXECUTOR_IDS.claudeCode },
          to: { executor: EXECUTOR_IDS.codex },
        });
        yield* codexAct.input.turns.onStarted({
          runtimeTurnId: "rt_pruned",
          turnId: claimed?.id ?? "",
        });
        expect(
          yield* fx.database.readSessionRestartHandoff({
            isDeclaredCommand: () => false,
            sessionId: sid,
          }),
        ).toBeUndefined();
      }),
  );

  it.effect(
    "round-trips Claude -> Codex -> Pi -> Claude on one Session with active Goal, DoD evidence, budget, queued turn, secret redaction and zero nesting",
    () =>
      Effect.gen(function* () {
        const fx = yield* makeInPlaceFixture();
        const sid = fx.sessionId;
        const fakeSecret = ["sk-", "fake0123456789abcdef"].join("");
        const goalSet = yield* fx.database.executeGoalRequest(actorId, {
          method: "goal.set",
          parameters: {
            budget: { limit: 5, unit: "turns" },
            commandId: "cmd_goal_set",
            dod: [
              { text: "Write code" },
              { text: "Run tests" },
              { text: "Open PR" },
            ],
            sessionId: sid,
            text: "Ship SW1a2 cleanly.",
          },
        });
        expect(goalSet.method).toBe("goal.set");
        yield* fx.database.executeGoalRequest(actorId, {
          method: "goal.mark",
          parameters: {
            commandId: "cmd_goal_mark",
            evidence: "src/switch.ts committed",
            expectedRevision: "1",
            line: 1,
            sessionId: sid,
          },
        });

        const send = (commandId: string, text: string) =>
          Effect.gen(function* () {
            const { session } = yield* fx.database.showSession(sid);
            return yield* sendTurnRequest(
              fx.services,
              {
                method: "turn.send",
                parameters: {
                  commandId,
                  expectedRevision: session.revision,
                  input: { text, type: "text" },
                  sessionId: sid,
                },
              },
              actorId,
            );
          });

        // Turn 1 on Claude (with secret in response) + queued turn before switch.
        yield* send("cmd_t1", "Start the implementation.");
        const claudeAct1 = fx.activations[0];
        if (!claudeAct1) return yield* Effect.die("Missing Claude activation.");
        const claudeCtx1 = openTurnContext(claudeAct1.input.turnContext);
        const t1 = yield* runNextTurn(claudeAct1, claudeCtx1, {
          costUsd: 0.12,
          text: `Edited switch.ts with key=${fakeSecret}`,
        });
        expect(t1.sentPrompt).toContain("<maia-goal");
        expect(t1.sentPrompt).toContain("1. [x] Write code");
        const queuedBeforeSwitch = yield* send(
          "cmd_t2_queued",
          "Continue on Codex with tests.",
        );

        // Switch 1: Claude -> Codex (in-place).
        const sw1 = yield* inPlaceSwitch(fx.services, {
          commandId: "cmd_sw_codex",
          sessionId: sid,
          target: { connectionId: fx.codexConn, executor: EXECUTOR_IDS.codex },
        });
        expect(sw1.preview.goalCarried).toBe(true);
        expect(sw1.confirm.mode).toBe("in-place");
        expect(sw1.confirm.goalCarried).toBe(true);
        expect(sw1.confirm.session.id).toBe(sid);
        expect(sw1.confirm.receipt.method).toBe("session.switch.confirm");
        expect(sw1.confirm.session.executor?.kind).toBe(EXECUTOR_IDS.codex);

        // Queued turn survives and runs on Codex turn 1 with <maia-goal> + secret-safe handoff.
        const codexAct = fx.activations[1];
        if (codexAct?.kind !== "vendor")
          return yield* Effect.die("Missing Codex activation.");
        expect(codexAct.input.request.kind).toBe("start");
        const codexCtx = openTurnContext(codexAct.input.turnContext);
        const t2 = yield* runNextTurn(codexAct, codexCtx, {
          costUsd: 0.05,
          text: "Codex wrote integration tests.",
        });
        expect(t2.claimed.id).toBe(queuedBeforeSwitch.turn.id);
        expect(t2.sentPrompt).toContain("<maia-goal");
        expect(t2.sentPrompt).toContain("1. [x] Write code");
        expect(t2.sentPrompt).toContain("switched claude-code -> codex-cli");
        expect(t2.sentPrompt).not.toContain(fakeSecret);
        expect(t2.sentPrompt).toContain("[REDACTED]");
        // Stored input_text stays unmutated.
        expect(
          fx.rawDb
            .prepare(
              "SELECT input_text AS inputText FROM session_turns WHERE turn_id = ?",
            )
            .get(queuedBeforeSwitch.turn.id),
        ).toEqual({ inputText: "Continue on Codex with tests." });

        // Turn 2 in the SAME Codex activation receives NEITHER Goal nor handoff again.
        yield* send("cmd_t3", "Second Codex turn.");
        const t3 = yield* runNextTurn(codexAct, codexCtx, {
          costUsd: 0.08,
          text: "Second Codex response.",
        });
        expect(t3.sentPrompt).toBe("Second Codex turn.");

        // Switch 2: Codex -> Pi (in-place).
        const sw2 = yield* inPlaceSwitch(fx.services, {
          commandId: "cmd_sw_pi",
          sessionId: sid,
          target: { executor: EXECUTOR_IDS.pi },
        });
        expect(sw2.confirm.session.id).toBe(sid);
        expect(sw2.confirm.session.executor).toBeUndefined();
        const piAct = fx.activations[2];
        if (piAct?.kind !== "pi")
          return yield* Effect.die("Missing Pi activation.");
        expect(piAct.input.skipHistorySeed).toBe(true);
        const piCtx = openTurnContext(piAct.input.turnContext);
        yield* send("cmd_t4_pi", "Verify on Pi.");
        const t4 = yield* runNextTurn(piAct, piCtx, {
          costUsd: 0.02,
          text: "Pi verified goal.",
        });
        expect(t4.sentPrompt).toContain("<maia-goal");
        expect(t4.sentPrompt).toContain("switched codex-cli -> pi");
        expect(
          t4.sentPrompt.match(/Context handoff for Session/gu),
        ).toHaveLength(1);
        // Second turn on Pi receives neither prefix again.
        yield* send("cmd_t5_pi2", "Follow-up on Pi.");
        const t5 = yield* runNextTurn(piAct, piCtx, {
          costUsd: 0.03,
          text: "Pi follow-up done.",
        });
        expect(t5.sentPrompt).toBe("Follow-up on Pi.");

        // Switch 3: Pi -> Claude (in-place).
        const sw3 = yield* inPlaceSwitch(fx.services, {
          commandId: "cmd_sw_claude_back",
          sessionId: sid,
          target: {
            connectionId: fx.claudeConn,
            executor: EXECUTOR_IDS.claudeCode,
          },
        });
        expect(sw3.confirm.session.id).toBe(sid);
        expect(sw3.confirm.session.executor?.kind).toBe(
          EXECUTOR_IDS.claudeCode,
        );
        const claudeAct2 = fx.activations[3];
        if (claudeAct2?.kind !== "vendor")
          return yield* Effect.die("Missing second Claude activation.");
        expect(claudeAct2.input.request.kind).toBe("start");

        // Verify 3 immutable binding rows + preserved Goal state & DoD.
        const bindings = fx.rawDb
          .prepare(
            "SELECT sequence, executor FROM session_executor_bindings WHERE session_id = ? ORDER BY sequence",
          )
          .all(sid);
        expect(bindings).toEqual([
          { executor: EXECUTOR_IDS.claudeCode, sequence: 1 },
          { executor: EXECUTOR_IDS.codex, sequence: 2 },
          { executor: EXECUTOR_IDS.claudeCode, sequence: 3 },
        ]);
        const goalAfter = yield* fx.database.readSessionGoal(sid);
        expect(goalAfter?.goal?.dod[0]).toMatchObject({
          done: {
            at: expect.any(String),
            by: actorId,
            evidence: "src/switch.ts committed",
          },
        });
        expect(goalAfter?.goal?.budget).toEqual({
          limit: 5,
          unit: "turns",
          used: 5,
        });
        // Verify clean per-generation cost deltas across Claude (0.12) -> Codex (0.05, +0.03).
        const costs = fx.rawDb
          .prepare(
            "SELECT reported_cost_usd AS costUsd FROM session_turns WHERE session_id = ? ORDER BY sequence",
          )
          .all(sid)
          .map((row) => Number(row.costUsd));
        expect(costs[0]).toBeCloseTo(0.12, 6);
        expect(costs[1]).toBeCloseTo(0.05, 6);
        expect(costs[2]).toBeCloseTo(0.03, 6);

        // Verify session.events.list paginates and decodes the entire cross-generation Claude -> Codex -> Pi -> Claude history cleanly!
        const page1 = yield* fx.database.listSessionEvents({
          afterSessionCursor: "0",
          limit: 32,
          sessionId: sid,
        });
        const page2 =
          page1.nextSessionCursor === undefined
            ? { items: [] }
            : yield* fx.database.listSessionEvents({
                afterSessionCursor: page1.nextSessionCursor,
                limit: 32,
                sessionId: sid,
              });
        const allItems = [...page1.items, ...page2.items];
        expect(allItems[0]?.eventType).toBe("session.created");
        const switchEvents = allItems.filter(
          (item) => item.eventType === "session.executor.switched",
        );
        expect(switchEvents).toHaveLength(3);
        expect(switchEvents.map((event) => event.payload)).toEqual([
          {
            from: {
              connectionId: fx.claudeConn,
              executor: EXECUTOR_IDS.claudeCode,
            },
            goalCarried: true,
            to: {
              connectionId: fx.codexConn,
              executor: EXECUTOR_IDS.codex,
            },
          },
          {
            from: {
              connectionId: fx.codexConn,
              executor: EXECUTOR_IDS.codex,
            },
            goalCarried: true,
            to: {
              executor: EXECUTOR_IDS.pi,
              model: "openai-codex/gpt-5.5",
            },
          },
          {
            from: {
              executor: EXECUTOR_IDS.pi,
              model: "openai-codex/gpt-5.5",
            },
            goalCarried: true,
            to: {
              connectionId: fx.claudeConn,
              executor: EXECUTOR_IDS.claudeCode,
            },
          },
        ]);
      }),
  );
});
