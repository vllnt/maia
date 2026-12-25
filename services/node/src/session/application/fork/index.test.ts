import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  CurrentNodeSettings,
  defaultNodeSettings,
} from "../../../settings/index.js";
import type { NodeDatabaseResource } from "../../../storage/database/index.js";
import { executeSessionRequest } from "../index.js";

import {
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

it.effect(
  "refuses a confirmation that is not what this Node's preview minted",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const minted = confirmation(
        yield* preview(context, { turnId: context.turns[1] }),
      );
      const forged = [
        { ...minted, proof: "A".repeat(43) },
        { ...minted, inputDigest: "0".repeat(64) },
        { ...minted, turnId: context.turns[0] ?? "" },
        { ...minted, validUntil: "2026-11-19T11:00:00.000Z" },
        { ...minted, commandId: "command_other" },
      ];
      const switchMinted = yield* executeSessionRequest(context.services, {
        method: "session.switch.preview",
        parameters: {
          commandId: "command_fork",
          sessionId: context.session.id,
          target: { model: "model-b" },
        },
      });
      if (switchMinted.method !== "session.switch.preview")
        return yield* Effect.die("A preview was expected.");

      const refused = yield* Effect.forEach(
        [
          ...forged,
          {
            ...minted,
            inputDigest: switchMinted.inputDigest,
            proof: switchMinted.proof,
            validUntil: switchMinted.validUntil,
          },
        ],
        (parameters) => Effect.flip(confirm(context, parameters)),
      );

      expect(refused.map(({ code }) => code)).toEqual(
        Array.from({ length: forged.length + 1 }, () => "storage_conflict"),
      );
      expect(yield* sessionCount(context)).toBe(1);
    }),
);

it.effect("refuses an expired preview and creates nothing", () =>
  Effect.gen(function* () {
    const context = yield* fixture;
    const parameters = confirmation(yield* preview(context));
    yield* TestClock.adjust("31 seconds");

    const refused = yield* Effect.flip(confirm(context, parameters));

    expect(refused).toMatchObject({
      code: "storage_conflict",
      message:
        "The fork confirmation no longer matches its preview or has expired.",
    });
    expect(yield* sessionCount(context)).toBe(1);
  }),
);

it.effect("refuses a confirmation after the Session moved on", () =>
  Effect.gen(function* () {
    const context = yield* fixture;
    const parameters = confirmation(yield* preview(context));
    yield* completedTurn(
      context.services.database,
      context.session.id,
      "ask four",
    );

    const refused = yield* Effect.flip(confirm(context, parameters));

    expect(refused).toMatchObject({
      code: "storage_conflict",
      message: "The Session changed since the fork preview.",
      retryable: true,
    });
    expect(yield* sessionCount(context)).toBe(1);
  }),
);

it.effect(
  "refuses the Session's new revision under the old preview's proof, by the digest",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const parameters = confirmation(yield* preview(context));
      yield* completedTurn(
        context.services.database,
        context.session.id,
        "ask four",
      );
      const { session: moved } = yield* context.services.database.showSession(
        context.session.id,
      );
      expect(moved.revision).not.toBe(parameters.expectedRevision);

      // The revision is current, so the compare-and-set alone would let it through.
      const refused = yield* Effect.flip(
        confirm(context, { ...parameters, expectedRevision: moved.revision }),
      );

      expect(refused).toMatchObject({
        code: "storage_conflict",
        message:
          "The fork confirmation no longer matches its preview or has expired.",
        retryable: false,
      });
      expect(yield* sessionCount(context)).toBe(1);
    }),
);

it.effect(
  "refuses at the preview to reuse a command ID for a fork at another turn",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      yield* confirmed(
        context,
        confirmation(yield* preview(context, { turnId: context.turns[0] })),
      );

      const refused = yield* Effect.flip(
        preview(context, { turnId: context.turns[1] }),
      );

      expect(refused.code).toBe("storage_conflict");
      expect(yield* sessionCount(context)).toBe(2);
    }),
);

/** A Node whose one active Session, the source, fills its limit. */
const fullNode = fixture.pipe(
  Effect.provideService(CurrentNodeSettings, {
    ...defaultNodeSettings,
    maxActiveSessions: 1,
  }),
);

it.effect(
  "refuses a fork or switch the Node has no room to start, creating nothing on any retry",
  () =>
    Effect.gen(function* () {
      const context = yield* fullNode;
      const switchPreview = executeSessionRequest(context.services, {
        method: "session.switch.preview",
        parameters: {
          commandId: "command_switch",
          sessionId: context.session.id,
          target: { model: "model-b" },
        },
      });

      const refusals = [
        yield* Effect.flip(preview(context)),
        yield* Effect.flip(preview(context, { commandId: "command_retry" })),
        yield* Effect.flip(switchPreview),
      ];

      expect(refusals.map(({ code, message }) => [code, message])).toEqual(
        Array.from({ length: 3 }, () => [
          "saturated",
          "The active session capacity is exhausted.",
        ]),
      );
      expect(yield* sessionCount(context)).toBe(1);
    }),
);

it.effect(
  "refuses a confirmation once the Node filled up after the preview, creating nothing, and a retry of a created fork still replays",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const { database } = context.services;
      const minted = confirmation(yield* preview(context));
      const fillerParameters = confirmation(
        yield* preview(context, { commandId: "command_filler" }),
      );
      const filler = yield* confirmed(context, fillerParameters);
      const full = {
        ...context,
        services: {
          ...context.services,
          database: {
            ...database,
            requireSuccessorStart: () =>
              Effect.fail(
                makeNodeRuntimeError(
                  "saturated",
                  "The active session capacity is exhausted.",
                  true,
                ),
              ),
          },
        },
      };

      const refused = yield* Effect.flip(confirm(full, minted));
      const previewedAgain = yield* preview(full, {
        commandId: "command_filler",
      });
      const replayed = yield* confirmed(full, fillerParameters);

      expect(refused.code).toBe("saturated");
      expect(previewedAgain.commandId).toBe("command_filler");
      expect(replayed.session.id).toBe(filler.session.id);
      expect(yield* sessionCount(context)).toBe(2);
    }),
);

/** A successor's first message as its turn carries it, and the title it leaves, as the successor's creation set it. */
const firstMessage = Effect.fn("firstMessage")(function* (
  database: NodeDatabaseResource,
  successor: {
    readonly session: { readonly id: string; readonly revision: string };
  },
  label: string,
) {
  yield* startedSession(database, successor.session, label);
  const text = yield* sentText(
    database,
    successor.session.id,
    `first message ${label}`,
  );
  const { title } = (yield* database.showSession(successor.session.id)).session;
  return { text, title };
});

it.effect(
  "titles a fork or switch after its source at its creation, which a later rename or first message leaves as it is, and a retry still replays",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const { database } = context.services;
      const forkParameters = confirmation(yield* preview(context));
      const forked = yield* confirmed(context, forkParameters);
      const switched = yield* executeSessionRequest(context.services, {
        method: "session.switch.preview",
        parameters: {
          commandId: "command_switch",
          sessionId: context.session.id,
          target: { model: "model-b" },
        },
      }).pipe(
        Effect.flatMap((minted) =>
          minted.method === "session.switch.preview"
            ? executeSessionRequest(context.services, {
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
              })
            : Effect.die("A preview was expected."),
        ),
      );
      if (switched.method !== "session.switch.confirm")
        return yield* Effect.die("A switch was expected.");
      const { session: source } = yield* database.showSession(
        context.session.id,
      );
      yield* executeSessionRequest(context.services, {
        method: "session.rename",
        parameters: {
          commandId: "command_rename",
          expectedRevision: source.revision,
          sessionId: source.id,
          title: "ask renamed",
        },
      });

      const replayed = yield* confirmed(context, forkParameters);

      expect(forked.session.title).toBe("ask one (fork)");
      expect(switched.session.title).toBe("ask one");
      expect(replayed.session.id).toBe(forked.session.id);
      const fromFork = yield* firstMessage(database, forked, "fork");
      const fromSwitch = yield* firstMessage(database, switched, "switch");
      expect(fromFork.title).toBe("ask one (fork)");
      expect(fromSwitch.title).toBe("ask one");
      expect(fromSwitch.text).toContain("Answer to ask three");
      expect(fromSwitch.text.endsWith("User:\nfirst message switch")).toBe(
        true,
      );
    }),
);
