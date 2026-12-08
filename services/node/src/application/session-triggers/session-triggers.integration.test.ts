import { it } from "@effect/vitest";
import type { LocalNodeRequestPayload } from "@maiaos/protocol";
import { Clock, Effect } from "effect";
import { describe, expect } from "vitest";

import { errorOf } from "../testing/board-session.js";
import {
  registerOtherProject,
  sessionPrincipalFixture,
} from "../testing/session-principal.js";

type PrincipalNode = Effect.Success<typeof sessionPrincipalFixture>;
const UNKNOWN_TRIGGER = `trg_${"0".repeat(32)}`;

/** A Session on the Node's executor Connection, running with its own credential. */
const triggerSession = (
  node: PrincipalNode,
  connectionId: string,
  name: string,
) =>
  Effect.gen(function* () {
    const result = yield* node.operator({
      method: "session.create",
      parameters: {
        commandId: `command_trigger_${name}`,
        connectionId,
        expectedRevision: "0",
        workspaceId: node.workspaceId,
      },
    });
    if (result.method !== "session.create")
      return yield* Effect.die("Expected a Session.");
    const sessionId = result.session.id;
    node.run(sessionId);
    const launch = yield* node.launch(sessionId);
    yield* Effect.addFinalizer(() => launch.end);
    const as = (payload: LocalNodeRequestPayload) =>
      node.asSession(launch.credential, payload);
    return { as, sessionId };
  });

/** A Node with one executor Connection its Sessions run on. */
const triggerSetup = Effect.gen(function* () {
  const node = yield* sessionPrincipalFixture;
  const connectionId = yield* node.connection(4);
  return {
    join: (name: string) => triggerSession(node, connectionId, name),
    node,
  };
});

/** A time trigger on `sessionId` due one minute from the test clock's now. */
const timeTriggerOn = (sessionId: string, commandId: string) =>
  Effect.map(Clock.currentTimeMillis, (now) => ({
    method: "trigger.create" as const,
    parameters: {
      at: new Date(now + 60_000).toISOString(),
      commandId,
      sessionId,
      source: "time" as const,
    },
  }));

const triggerIdOf = (response: unknown): string => {
  const result = (response as { readonly result?: unknown }).result;
  return (result as { readonly trigger: { readonly triggerId: string } })
    .trigger.triggerId;
};

describe("a Session's own triggers (SESSION-TRIGGERS-B)", () => {
  it.effect(
    "arms its own as an agent, and is refused another Session's trigger as it is an unknown one",
    () =>
      Effect.gen(function* () {
        const { join } = yield* triggerSetup;
        const own = yield* join("own");
        const other = yield* join("other");
        const created = yield* own.as(
          yield* timeTriggerOn(own.sessionId, "command_arm"),
        );
        expect(created).toMatchObject({
          ok: true,
          result: {
            receipt: { actorId: `actor_${own.sessionId}` },
            trigger: { origin: "agent", sessionId: own.sessionId },
          },
        });
        const triggerId = triggerIdOf(created);
        const foreignCreate = yield* timeTriggerOn(own.sessionId, "command_x");
        expect(yield* errorOf(other.as(foreignCreate))).toBe("role_denied");
        const refusals = yield* Effect.forEach(
          [triggerId, UNKNOWN_TRIGGER],
          (id) =>
            Effect.all([
              errorOf(
                other.as({
                  method: "trigger.show",
                  parameters: { triggerId: id },
                }),
              ),
              errorOf(
                other.as({
                  method: "trigger.cancel",
                  parameters: { commandId: "command_steal", triggerIds: [id] },
                }),
              ),
            ]),
        );
        expect(refusals.flat()).toEqual(
          Array.from({ length: 4 }).fill("role_denied"),
        );
        expect(
          yield* own.as({ method: "trigger.show", parameters: { triggerId } }),
        ).toMatchObject({ ok: true, result: { trigger: { state: "armed" } } });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "lists its own by default, its Project's on request, and is refused another Project's or Session's",
    () =>
      Effect.gen(function* () {
        const { join, node } = yield* triggerSetup;
        const own = yield* join("own");
        const other = yield* join("other");
        yield* own.as(yield* timeTriggerOn(own.sessionId, "command_arm_own"));
        yield* other.as(
          yield* timeTriggerOn(other.sessionId, "command_arm_other"),
        );
        const mine = yield* own.as({ method: "trigger.list", parameters: {} });
        expect(mine).toMatchObject({
          ok: true,
          result: { items: [{ sessionId: own.sessionId }] },
        });
        const project = yield* own.as({
          method: "trigger.list",
          parameters: { projectId: node.projectId },
        });
        expect(project).toMatchObject({
          ok: true,
          result: { items: [{}, {}] },
        });
        const elsewhere = yield* registerOtherProject(node.database);
        expect(
          yield* errorOf(
            own.as({
              method: "trigger.list",
              parameters: { projectId: elsewhere },
            }),
          ),
        ).toBe("role_denied");
        expect(
          yield* errorOf(
            own.as({
              method: "trigger.list",
              parameters: { sessionId: other.sessionId },
            }),
          ),
        ).toBe("role_denied");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "replays a retried cancel after the trigger ended, before checking it",
    () =>
      Effect.gen(function* () {
        const { join } = yield* triggerSetup;
        const own = yield* join("own");
        const triggerId = triggerIdOf(
          yield* own.as(yield* timeTriggerOn(own.sessionId, "command_arm")),
        );
        const cancel = {
          method: "trigger.cancel" as const,
          parameters: { commandId: "command_cancel", triggerIds: [triggerId] },
        };
        expect(yield* own.as(cancel)).toMatchObject({
          ok: true,
          result: { delivery: "new", triggers: [{ state: "cancelled" }] },
        });
        expect(yield* own.as(cancel)).toMatchObject({
          ok: true,
          result: { delivery: "duplicate", triggers: [{ state: "cancelled" }] },
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "is refused a cancel that names a trigger a person armed on it, and both triggers stay armed",
    () =>
      Effect.gen(function* () {
        const { join, node } = yield* triggerSetup;
        const own = yield* join("own");
        const mine = triggerIdOf(
          yield* own.as(yield* timeTriggerOn(own.sessionId, "command_arm_own")),
        );
        const armed = yield* node.operator(
          yield* timeTriggerOn(own.sessionId, "command_arm_person"),
        );
        const persons = triggerIdOf({ result: armed });
        const cancel = (triggerIds: readonly string[], commandId: string) =>
          errorOf(
            own.as({
              method: "trigger.cancel",
              parameters: { commandId, triggerIds: [...triggerIds] },
            }),
          );
        expect([
          yield* cancel([mine, persons], "command_cancel_both"),
          yield* cancel([persons], "command_cancel_person"),
        ]).toEqual(["role_denied", "role_denied"]);
        const states = yield* Effect.forEach([mine, persons], (triggerId) =>
          own.as({ method: "trigger.show", parameters: { triggerId } }),
        );
        expect(states).toMatchObject([
          { result: { trigger: { state: "armed" } } },
          { result: { trigger: { state: "armed" } } },
        ]);
      }).pipe(Effect.scoped),
  );
});
