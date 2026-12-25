import { it } from "@effect/vitest";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import { executeSessionRequest } from "../../index.js";

import { actorId } from "./testing/node-database.js";
import {
  confirm,
  confirmation,
  confirmed,
  fixture,
  noTurns,
  preview,
  sessionCount,
} from "./testing/successor.js";

it.effect("previews a switch to the second account and persists nothing", () =>
  Effect.gen(function* () {
    const context = yield* fixture;
    const minted = yield* preview(context, {
      connectionId: context.second,
    });

    expect(minted).toMatchObject({
      expectedRevision: context.source.revision,
      method: "session.switch.preview",
      path: "context-handoff",
      sessionId: context.source.id,
      validUntil: "2026-11-19T10:00:30.000Z",
    });
    expect(minted.inputDigest).toMatch(/^[a-f0-9]{64}$/u);
    expect(minted.proof).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(yield* sessionCount(context)).toBe(1);
  }),
);

it.effect(
  "confirms a switch to each of two accounts of one executor under a create receipt",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const toSecond = yield* confirmed(
        context,
        confirmation(yield* preview(context, { connectionId: context.second })),
      );

      expect(toSecond).toMatchObject({
        delivery: "new",
        method: "session.switch.confirm",
        path: "context-handoff",
        receipt: {
          actorId,
          method: "session.create",
          target: { id: toSecond.session.id, type: "session" },
        },
        sourceSessionId: context.source.id,
      });
      expect(toSecond.session.executor).toEqual({
        connectionId: context.second,
        kind: EXECUTOR_IDS.codex,
      });
      expect(toSecond.session.labels).toEqual({
        ["fork-of"]: context.source.id,
        ["fork-path"]: "context-handoff",
      });
      expect(toSecond.handoff).toBeUndefined();

      const back = yield* confirmed(
        context,
        confirmation(
          yield* preview(
            { ...context, source: toSecond.session },
            { connectionId: context.first },
            "command_switch_back",
          ),
        ),
      );
      expect(back.session.executor?.connectionId).toBe(context.first);

      const shown = yield* context.services.database.showSession(
        context.source.id,
      );
      expect(shown.session).toMatchObject({
        executor: context.source.executor,
        revision: context.source.revision,
      });
      expect(yield* sessionCount(context)).toBe(3);
    }),
);

it.effect(
  "carries the source's role and parent wakes to its successor, so a worker's successor stays a worker (D-480)",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const created = Effect.fn("created")(function* (
        commandId: string,
        extra: { readonly role?: "worker"; readonly wakeOnChildSettle?: false },
      ) {
        const result = yield* executeSessionRequest(context.services, {
          method: "session.create",
          parameters: {
            commandId,
            connectionId: context.first,
            expectedRevision: "0",
            workspaceId: "workspace_01",
            ...extra,
          },
        });
        if (result.method !== "session.create")
          return yield* Effect.die("A create result was expected.");
        return result.session;
      });
      const sources = [
        yield* created("command_worker", { role: "worker" }),
        yield* created("command_quiet", { wakeOnChildSettle: false }),
        context.source,
      ];
      const successors = yield* Effect.forEach(sources, (source) =>
        Effect.gen(function* () {
          const switched = yield* confirmed(
            context,
            confirmation(
              yield* preview(
                { ...context, source },
                { connectionId: context.second },
                `command_switch_${source.id}`,
              ),
            ),
          );
          const { role } = yield* context.services.database.readSessionLineage(
            switched.session.id,
          );
          return [role, switched.session.wakeOnChildSettle];
        }),
      );
      expect(successors).toEqual([
        ["worker", undefined],
        ["orchestrator", undefined],
        ["orchestrator", true],
      ]);
    }),
);

it.effect("leaves the new executor's account to the Node", () =>
  Effect.gen(function* () {
    const context = yield* fixture;
    const switched = yield* confirmed(
      context,
      confirmation(
        yield* preview(context, { executor: EXECUTOR_IDS.claudeCode }),
      ),
    );

    expect(switched.session.executor).toEqual({
      connectionId: context.other,
      kind: EXECUTOR_IDS.claudeCode,
    });
  }),
);

it.effect("replays a confirmed switch after its preview expires", () =>
  Effect.gen(function* () {
    const context = yield* fixture;
    const parameters = confirmation(
      yield* preview(context, { connectionId: context.second }),
    );
    const first = yield* confirmed(context, parameters);
    yield* TestClock.adjust("31 seconds");

    const retried = yield* confirmed(context, parameters);

    expect(retried).toMatchObject({
      delivery: "duplicate",
      receipt: { receiptId: first.receipt.receiptId },
    });
    expect(retried.session.id).toBe(first.session.id);
    expect(yield* sessionCount(context)).toBe(2);
  }),
);

it.effect(
  "previews a switch this command already created again on a full Node, so its retry replays",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const target = { connectionId: context.second };
      const first = yield* confirmed(
        context,
        confirmation(yield* preview(context, target)),
      );
      const full = {
        ...context,
        services: {
          ...context.services,
          database: {
            ...context.services.database,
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

      const retried = yield* confirmed(
        full,
        confirmation(yield* preview(full, target)),
      );
      const other = yield* Effect.flip(preview(full, target, "command_other"));

      expect(retried.session.id).toBe(first.session.id);
      expect(retried.delivery).toBe("duplicate");
      expect(other.code).toBe("saturated");
      expect(yield* sessionCount(context)).toBe(2);
    }),
);

it.effect("refuses an expired preview and creates nothing", () =>
  Effect.gen(function* () {
    const context = yield* fixture;
    const parameters = confirmation(
      yield* preview(context, { connectionId: context.second }),
    );
    yield* TestClock.adjust("31 seconds");

    const refused = yield* Effect.flip(confirm(context, parameters));

    expect(refused).toMatchObject({
      code: "storage_conflict",
      message:
        "The switch confirmation no longer matches its preview or has expired.",
    });
    expect(yield* sessionCount(context)).toBe(1);
  }),
);

it.effect(
  "refuses a confirmation that is not what this Node's preview minted",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const minted = confirmation(
        yield* preview(context, { connectionId: context.second }),
      );
      const forged = [
        { ...minted, proof: "A".repeat(43) },
        { ...minted, inputDigest: "0".repeat(64) },
        { ...minted, target: { connectionId: context.first } },
        { ...minted, validUntil: "2026-11-19T11:00:00.000Z" },
        { ...minted, commandId: "command_other" },
      ];

      const refused = yield* Effect.forEach(forged, (parameters) =>
        Effect.flip(confirm(context, parameters)),
      );

      expect(refused.map(({ code }) => code)).toEqual(
        forged.map(() => "storage_conflict"),
      );
      expect(yield* sessionCount(context)).toBe(1);
    }),
);

it.effect("refuses a confirmation after the Session moved on", () =>
  Effect.gen(function* () {
    const context = yield* fixture;
    const parameters = confirmation(
      yield* preview(context, { connectionId: context.second }),
    );
    yield* executeSessionRequest(context.services, {
      method: "session.rename",
      parameters: {
        commandId: "command_rename",
        expectedRevision: context.source.revision,
        sessionId: context.source.id,
        title: "Renamed",
      },
    });

    const refused = yield* Effect.flip(confirm(context, parameters));

    expect(refused).toMatchObject({
      code: "storage_conflict",
      message: "The Session changed since the switch preview.",
      retryable: true,
    });
    expect(yield* sessionCount(context)).toBe(1);
  }),
);

it.effect(
  "refuses a switch to an executor without a turn start, naming the executor and the capability",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const target = { executor: noTurns };
      const forged = {
        commandId: "command_switch",
        expectedRevision: context.source.revision,
        inputDigest: "0".repeat(64),
        proof: "A".repeat(43),
        sessionId: context.source.id,
        target,
        validUntil: "2026-11-19T10:00:30.000Z",
      };

      const refusals = [
        yield* Effect.flip(preview(context, target)),
        yield* Effect.flip(confirm(context, forged)),
      ];

      refusals.forEach((refusal) => {
        expect(refusal.code).toBe("command_not_implemented");
        expect(refusal.message).toContain(`The ${noTurns} executor`);
        expect(refusal.message).toContain("cannot fork");
        expect(refusal.message).toContain("turnStart");
      });
      expect(yield* sessionCount(context)).toBe(1);
    }),
);

it.effect("refuses a switch that leaves the Session where it runs", () =>
  Effect.gen(function* () {
    const context = yield* fixture;

    const refused = yield* Effect.flip(
      preview(context, { connectionId: context.first }),
    );

    expect(refused).toMatchObject({
      code: "storage_conflict",
      message:
        "The Session already runs on that executor, connection and model.",
    });
  }),
);

it.effect("refuses an account the Node does not have at the preview", () =>
  Effect.gen(function* () {
    const context = yield* fixture;

    const refused = yield* Effect.flip(
      preview(context, { connectionId: "connection_missing" }),
    );

    expect(refused.code).toBe("resource_not_found");
    expect(yield* sessionCount(context)).toBe(1);
  }),
);

it.effect(
  "refuses at the preview an account of another executor, with the reason a create gives",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;

      const refused = yield* Effect.flip(
        preview(context, { connectionId: context.other }),
      );

      expect(refused).toMatchObject({
        code: "configuration_invalid",
        message: "The connection is a claude-code account, not codex-cli.",
      });
      expect(yield* sessionCount(context)).toBe(1);
    }),
);
