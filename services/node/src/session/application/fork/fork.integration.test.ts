import { it } from "@effect/vitest";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";
import { expect } from "vitest";

import { grantConnectionToProject } from "../../../testing/connection-access.js";
import { parseHandoff } from "../../handoff/index.js";
import { executeSessionRequest } from "../index.js";

import {
  actorId,
  completedTurn,
  confirmation,
  confirmed,
  type Fixture,
  fixture,
  preview,
  projectId,
  sentText,
  sessionCount,
  startedSession,
} from "./testing/fixture.js";

it.effect(
  "previews a fork at the newest completed turn by default and persists nothing",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const minted = yield* preview(context);

      expect(minted).toMatchObject({
        expectedRevision: context.session.revision,
        method: "session.fork.preview",
        path: "context-handoff",
        sessionId: context.session.id,
        turnId: context.turns[2],
        validUntil: "2026-11-19T10:00:30.000Z",
      });
      expect(minted.checkpoint).toBeUndefined();
      expect(minted.inputDigest).toMatch(/^[a-f0-9]{64}$/u);
      expect(minted.proof).toMatch(/^[A-Za-z0-9_-]{43}$/u);
      expect(yield* sessionCount(context)).toBe(1);
    }),
);

it.effect(
  "forks at an earlier turn idle, leaves the source untouched, and its first message alone carries the history up to that turn",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const { database } = context.services;
      const before = yield* database.showSession(context.session.id);

      const forked = yield* confirmed(
        context,
        confirmation(yield* preview(context, { turnId: context.turns[1] })),
      );
      yield* startedSession(database, forked.session, "fork");
      const first = yield* sentText(database, forked.session.id, "what next");
      const second = yield* sentText(database, forked.session.id, "and then");

      expect(forked).toMatchObject({
        delivery: "new",
        method: "session.fork.confirm",
        path: "context-handoff",
        receipt: {
          actorId,
          method: "session.create",
          target: { id: forked.session.id, type: "session" },
        },
        sourceSessionId: context.session.id,
      });
      expect(forked.session.labels).toEqual({
        ["fork-of"]: context.session.id,
        ["fork-path"]: "context-handoff",
        ["fork-turn"]: context.turns[1],
      });
      expect(forked.handoff).toBeUndefined();
      expect(yield* sessionCount(context)).toBe(2);
      expect(yield* database.showSession(context.session.id)).toEqual(before);
      expect(
        first.startsWith(`Context handoff from Session ${context.session.id}.`),
      ).toBe(true);
      expect(parseHandoff(first, context.session.id)).toBeDefined();
      expect(first).toContain("User:\nask one");
      expect(first).toContain("Answer to ask two");
      expect(first).not.toContain("ask three");
      expect(first.endsWith("User:\nwhat next")).toBe(true);
      expect(second).toBe("and then");
    }),
);

it.effect(
  "keeps a fork's history for the message after a command line, which runs alone",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const { database } = context.services;
      const forked = yield* confirmed(
        context,
        confirmation(yield* preview(context)),
      );
      yield* startedSession(database, forked.session, "fork");

      const command = yield* sentText(database, forked.session.id, {
        command: "/compact",
      });
      const message = yield* sentText(database, forked.session.id, "go on");

      expect(command).toBe("/compact");
      expect(message).toContain("Answer to ask three");
      expect(message.endsWith("User:\ngo on")).toBe(true);
    }),
);

/** Switches a Session to a second account of its executor and returns the idle successor. */
const switched = Effect.fn("switched")(function* (
  { services }: Fixture,
  sessionId: string,
) {
  const created = yield* services.database.executeConnectionRequest(actorId, {
    method: "connection.create",
    parameters: {
      commandId: "command_account_b",
      configRootKind: "maia-managed",
      executor: EXECUTOR_IDS.codex,
      maxConcurrentSessions: 4,
      name: "team-b",
    },
  });
  if (!("connection" in created))
    return yield* Effect.die("A connection was expected.");
  const { connectionId } = created.connection;
  yield* grantConnectionToProject(services.database, {
    actorId,
    connectionId,
    projectId,
  });
  const minted = yield* executeSessionRequest(services, {
    method: "session.switch.preview",
    parameters: {
      commandId: "command_switch",
      sessionId,
      target: { connectionId },
    },
  });
  if (minted.method !== "session.switch.preview")
    return yield* Effect.die("A switch preview was expected.");
  const result = yield* executeSessionRequest(services, {
    method: "session.switch.confirm",
    parameters: {
      commandId: minted.commandId,
      expectedRevision: minted.expectedRevision,
      inputDigest: minted.inputDigest,
      proof: minted.proof,
      sessionId: minted.sessionId,
      target: minted.target,
      validUntil: minted.validUntil,
    },
  });
  if (result.method !== "session.switch.confirm")
    return yield* Effect.die("A switch result was expected.");
  return result.session;
});

const count = (text: string, part: string) => text.split(part).length - 1;

it.effect(
  "hands a fork of a switched Session each earlier turn once, under one header, then the message",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const { database } = context.services;
      const successor = yield* switched(context, context.session.id);
      yield* startedSession(database, successor, "switch");
      yield* completedTurn(database, successor.id, "ask four");
      const { session } = yield* database.showSession(successor.id);
      const forked = yield* confirmed(
        { ...context, session },
        confirmation(yield* preview({ ...context, session })),
      );
      yield* startedSession(database, forked.session, "fork");

      const first = yield* sentText(database, forked.session.id, "ask five");

      expect(count(first, "Context handoff from Session")).toBe(1);
      ["ask one", "ask two", "ask three", "ask four"].forEach((asked) => {
        expect(count(first, `User:\n${asked}\n`)).toBe(1);
        expect(count(first, `Answer to ${asked}`)).toBe(1);
      });
      expect(first.indexOf("ask three")).toBeLessThan(
        first.indexOf("ask four"),
      );
      expect(parseHandoff(first, successor.id)).toMatchObject({
        message: "ask five",
        truncated: false,
      });
    }),
);

it.effect(
  "reruns a switched Session's first message, again or edited, with the turns its handoff carried",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const { database } = context.services;
      const successor = yield* switched(context, context.session.id);
      yield* startedSession(database, successor, "switch");
      const firstTurn = yield* completedTurn(
        database,
        successor.id,
        "ask four",
      );
      const { session } = yield* database.showSession(successor.id);

      const handoffs = yield* Effect.forEach(
        [{ text: "ask four, edited" }, {}],
        (rerun, index) =>
          Effect.gen(function* () {
            const minted = yield* preview(
              { ...context, session },
              {
                commandId: `command_rerun_${String(index)}`,
                rerun,
                turnId: firstTurn,
              },
            );
            const forked = yield* confirmed(
              { ...context, session },
              confirmation(minted),
            );
            return forked.handoff ?? "";
          }),
      );

      expect(
        handoffs.map((handoff) => parseHandoff(handoff, successor.id)?.message),
      ).toEqual(["ask four, edited", "ask four"]);
      handoffs.forEach((handoff) => {
        expect(count(handoff, "Context handoff from Session")).toBe(1);
        ["ask one", "ask two", "ask three"].forEach((asked) => {
          expect(count(handoff, `User:\n${asked}\n`)).toBe(1);
        });
      });
    }),
);

it.effect(
  "carries whole a later message of a switched Session that pastes its first message's handoff",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const { database } = context.services;
      const successor = yield* switched(context, context.session.id);
      yield* startedSession(database, successor, "switch");
      yield* completedTurn(database, successor.id, "ask four");
      const [stored] = yield* database.listCompletedTurns({
        asOf: "2100-01-01T00:00:00.000Z",
        limit: 1,
        sessionId: successor.id,
      });
      const pasted = stored?.inputText ?? "";
      yield* completedTurn(database, successor.id, {
        commandId: "command_turn_pasted",
        text: pasted,
      });
      const { session } = yield* database.showSession(successor.id);
      const forked = yield* confirmed(
        { ...context, session },
        confirmation(yield* preview({ ...context, session })),
      );
      yield* startedSession(database, forked.session, "fork");

      const first = yield* sentText(database, forked.session.id, "ask six");

      const keys = yield* database.readSessionTurnKeys(successor.id);
      expect(keys.map(({ handoffFrom }) => handoffFrom)).toEqual([
        context.session.id,
        undefined,
      ]);
      expect(count(pasted, "Context handoff from Session")).toBe(1);
      expect(first).toContain(
        `User:\n${pasted}\n\nAssistant:\nAnswer to ${pasted}`,
      );
      expect(parseHandoff(first, successor.id)?.message).toBe("ask six");
    }),
);
