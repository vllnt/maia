import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import type { NodeDatabaseResource } from "../../../storage/database/index.js";
import { turnSendRequestDigest } from "../../turn/storage/index.js";

import {
  actorId,
  completedTurn,
  confirm,
  confirmation,
  confirmed,
  fixture,
  preview,
  sentText,
  sessionCount,
  startedSession,
} from "./testing/fixture.js";

/** Runs a turn on a started Session until it fails, so a fork can rerun it. */
const failedTurn = Effect.fn("failedTurn")(function* (
  database: NodeDatabaseResource,
  sessionId: string,
  text: string,
) {
  const { session } = yield* database.showSession(sessionId);
  const parameters = {
    commandId: `command_turn_${text.replaceAll(" ", "_")}`,
    expectedRevision: session.revision,
    input: { text, type: "text" as const },
    sessionId,
  };
  const { turn } = yield* database.sendTurn({
    actorId,
    parameters,
    requestDigest: turnSendRequestDigest(parameters),
  });
  yield* database.claimNextQueuedTurn(sessionId);
  yield* database.markTurnRunning({
    runtimeTurnId: `runtime_${turn.id}`,
    turnId: turn.id,
  });
  yield* database.failTurn({
    reason: "runtime_failed",
    state: "failed",
    turnId: turn.id,
  });
  return turn.id;
});

it.effect(
  "retries a turn in a fork that stops before it and ends with its prompt",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;

      const minted = yield* preview(context, {
        rerun: {},
        turnId: context.turns[2],
      });
      const forked = yield* confirmed(context, confirmation(minted));

      expect(minted.rerun).toEqual({});
      expect(forked.session.labels).toEqual({
        ["fork-of"]: context.session.id,
        ["fork-path"]: "context-handoff",
        ["fork-rerun"]: "retry",
        ["fork-turn"]: context.turns[2],
      });
      expect(forked.handoff).toContain("Answer to ask two");
      expect(forked.handoff).not.toContain("Answer to ask three");
      expect(forked.handoff?.endsWith("User:\nask three")).toBe(true);
      const { database } = context.services;
      yield* startedSession(database, forked.session, "rerun");
      expect(yield* sentText(database, forked.session.id, "other")).toBe(
        "other",
      );
    }),
);

it.effect(
  "edits a turn in a fork that ends with the edited prompt, and a first turn alone is the prompt",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;

      const edited = yield* confirmed(
        context,
        confirmation(
          yield* preview(context, {
            rerun: { text: "ask two, edited" },
            turnId: context.turns[1],
          }),
        ),
      );
      const first = yield* confirmed(
        context,
        confirmation(
          yield* preview(context, {
            commandId: "command_fork_first",
            rerun: { text: "ask one, edited" },
            turnId: context.turns[0],
          }),
        ),
      );

      expect(edited.handoff).toContain("Answer to ask one");
      expect(edited.handoff).not.toContain("Answer to ask two");
      expect(edited.handoff?.endsWith("User:\nask two, edited")).toBe(true);
      expect(edited.session.labels?.["fork-rerun"]).toMatch(
        /^edit:[a-f0-9]{16}$/u,
      );
      expect(first.handoff).toBe("ask one, edited");
    }),
);

it.effect("retries a failed turn, which a plain fork cannot stop at", () =>
  Effect.gen(function* () {
    const context = yield* fixture;
    const failed = yield* failedTurn(
      context.services.database,
      context.session.id,
      "ask four",
    );
    const { session } = yield* context.services.database.showSession(
      context.session.id,
    );
    const moved = { ...context, session };

    const plain = yield* Effect.flip(preview(moved, { turnId: failed }));
    const retried = yield* confirmed(
      moved,
      confirmation(
        yield* preview(moved, {
          commandId: "command_retry",
          rerun: {},
          turnId: failed,
        }),
      ),
    );

    expect(plain.code).toBe("resource_not_found");
    expect(retried.handoff).toContain("Answer to ask three");
    expect(retried.handoff?.endsWith("User:\nask four")).toBe(true);
  }),
);

it.effect(
  "refuses a confirmation whose rerun differs from its preview, creating nothing",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const retry = confirmation(
        yield* preview(context, { rerun: {}, turnId: context.turns[1] }),
      );

      const refused = yield* Effect.flip(
        confirm(context, { ...retry, rerun: { text: "other text" } }),
      );

      expect(refused).toMatchObject({
        code: "storage_conflict",
        message:
          "The fork confirmation no longer matches its preview or has expired.",
      });
      expect(yield* sessionCount(context)).toBe(1);
    }),
);

it.effect(
  "refuses to rerun a turn that sent files, which its handoff cannot carry",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const png = Buffer.from("89504e470d0a1a0a010203", "hex");
      const withFile = yield* completedTurn(
        context.services.database,
        context.session.id,
        {
          attachments: [
            {
              data: png.toString("base64"),
              mediaType: "image/png",
              name: "a.png",
            },
          ],
          text: "look at this",
        },
      );

      const refused = yield* Effect.flip(
        preview(context, { rerun: {}, turnId: withFile }),
      );

      expect(refused.code).toBe("command_not_implemented");
      expect(refused.message).toContain("files");
      expect(yield* sessionCount(context)).toBe(1);
    }),
);

it.effect(
  "refuses at the preview to reuse an edit's command ID for other text",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const edit = (text: string) =>
        preview(context, { rerun: { text }, turnId: context.turns[1] });
      yield* confirmed(context, confirmation(yield* edit("first text")));

      const refused = yield* Effect.flip(edit("second text"));

      expect(refused.code).toBe("storage_conflict");
      expect(yield* sessionCount(context)).toBe(2);
    }),
);

it.effect(
  "replays a confirmed fork after its preview expires and more turns",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const parameters = confirmation(
        yield* preview(context, { turnId: context.turns[1] }),
      );
      const first = yield* confirmed(context, parameters);
      yield* completedTurn(
        context.services.database,
        context.session.id,
        "ask four",
      );
      yield* TestClock.adjust("31 seconds");

      const retried = yield* confirmed(context, parameters);

      const { database } = context.services;
      yield* startedSession(database, first.session, "fork");
      const message = yield* sentText(database, first.session.id, "next");

      expect(retried).toMatchObject({
        delivery: "duplicate",
        receipt: { receiptId: first.receipt.receiptId },
      });
      expect(retried.session.id).toBe(first.session.id);
      expect(yield* sessionCount(context)).toBe(2);
      expect(message).toContain("Answer to ask two");
      expect(message).not.toContain("ask three");
      expect(message).not.toContain("ask four");
    }),
);

it.effect("refuses a fork at a turn the Session lacks, creating nothing", () =>
  Effect.gen(function* () {
    const context = yield* fixture;
    const absent = { turnId: "turn_absent" };
    const forged = {
      commandId: "command_fork",
      expectedRevision: context.session.revision,
      inputDigest: "0".repeat(64),
      proof: "A".repeat(43),
      sessionId: context.session.id,
      turnId: "turn_absent",
      validUntil: "2026-11-19T10:00:30.000Z",
    };

    const refusals = [
      yield* Effect.flip(preview(context, absent)),
      yield* Effect.flip(
        preview({
          ...context,
          session: { ...context.session, id: "session_none" },
        }),
      ),
      yield* Effect.flip(confirm(context, forged)),
    ];

    expect(refusals.map(({ code }) => code)).toEqual([
      "resource_not_found",
      "resource_not_found",
      "storage_conflict",
    ]);
    expect(yield* sessionCount(context)).toBe(1);
  }),
);

it.effect(
  "refuses a fork at a completed turn of another Session, creating nothing",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const { database } = context.services;
      const other = yield* confirmed(
        context,
        confirmation(yield* preview(context, { turnId: context.turns[0] })),
      );
      yield* startedSession(database, other.session, "other");
      const foreign = yield* completedTurn(
        database,
        other.session.id,
        "other ask",
      );

      const refused = yield* Effect.flip(
        preview(context, {
          commandId: "command_fork_foreign",
          turnId: foreign,
        }),
      );

      expect(refused).toMatchObject({
        code: "resource_not_found",
        message: "The Session has no completed turn with that ID.",
      });
      expect(yield* sessionCount(context)).toBe(2);
    }),
);
