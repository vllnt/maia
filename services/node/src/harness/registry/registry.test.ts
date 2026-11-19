import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import { makeSessionRuntimeAdmission } from "../../session/runtime/index.js";
import { testRegistration } from "../../testing/executor-registry.js";
import { fakeExecutorRuntimes } from "../../testing/fake-executors.js";
import { claudeCodeRegistration } from "../claude/index.js";
import { codexCliRegistration } from "../codex/index.js";
import type {
  ExecutorRegistration,
  ExecutorRuntimeService,
} from "../conversation/index.js";

import {
  declareCapabilities,
  makeExecutorRegistry,
  spawnHarnessRegistrations,
} from "./index.js";

const runtime: ExecutorRuntimeService = {
  activateSession: () => Effect.void,
  interruptRunningTurn: () => Effect.die("A registry test never interrupts."),
  observeSessions: Effect.succeed([]),
  stopSession: () => Effect.succeed(true),
  wakeSession: () => Effect.void,
};

/** The registrations the test Node registers, built on a fresh admission. */
const testNodeRegistrations = Effect.gen(function* () {
  return yield* fakeExecutorRuntimes()(yield* makeSessionRuntimeAdmission(), {
    approvals: { ask: () => Effect.die("A registry test asks no approval.") },
    sessionCredential: () => Effect.succeed({}),
  });
}).pipe(Effect.scoped);

it.effect("a second registration of one id is a configuration fault", () =>
  Effect.gen(function* () {
    const refusal = yield* Effect.flip(
      makeExecutorRegistry([
        testRegistration("test-twice", runtime),
        testRegistration("test-twice", runtime),
      ]),
    );
    expect(refusal).toMatchObject({
      code: "configuration_invalid",
      message: "The test-twice executor is registered twice.",
    });
  }),
);

it.effect("an unregistered id fails closed and names the id", () =>
  Effect.gen(function* () {
    const registry = yield* makeExecutorRegistry([
      testRegistration("test-known", runtime),
    ]);
    expect(yield* Effect.flip(registry.runtime("test-missing"))).toMatchObject({
      code: "command_not_implemented",
      message: "The test-missing executor is not registered on this node.",
    });
    expect(yield* registry.runtime("test-known")).toBe(runtime);
  }),
);

it.effect("a registered id without a runtime fails naming the id", () =>
  Effect.gen(function* () {
    const registry = yield* makeExecutorRegistry(spawnHarnessRegistrations);
    expect(registry.registrations.map(({ id }) => id)).toEqual([
      "maia-agent",
      "pi",
    ]);
    expect(yield* Effect.flip(registry.runtime("pi"))).toMatchObject({
      code: "command_not_implemented",
      message: "The pi executor has no runtime on this node.",
    });
  }),
);

it.effect("every registration declares all twelve capabilities", () =>
  Effect.gen(function* () {
    const registrations: readonly ExecutorRegistration[] = [
      claudeCodeRegistration(runtime),
      codexCliRegistration(runtime),
      ...spawnHarnessRegistrations,
      ...(yield* testNodeRegistrations),
    ];
    registrations.forEach(({ capabilities, id }) => {
      expect(Object.keys(capabilities).toSorted(), id).toEqual([
        "approvals",
        "contextHandoff",
        "fork",
        "interrupt",
        "planMode",
        "policyEnforcement",
        "queue",
        "resume",
        "steer",
        "streaming",
        "toolsAndMcp",
        "turnStart",
      ]);
      expect(
        Object.values(capabilities).every(
          (value) => typeof value === "boolean",
        ),
        id,
      ).toBe(true);
    });
  }),
);

it("a capability is false unless a registration names it, and only the twelve names exist", () => {
  const declared = declareCapabilities({ interrupt: true });
  expect(Object.values(declared).filter(Boolean)).toHaveLength(1);
  // @ts-expect-error a capability no executor defines is a type error
  declareCapabilities({ teleport: true });
});

it.effect(
  "the test Node runs the vendors on their production declarations and adds a third executor with no steer and no fork",
  () =>
    Effect.gen(function* () {
      const registrations = yield* testNodeRegistrations;
      const declared = (id: string) =>
        registrations.find((registration) => registration.id === id)
          ?.capabilities;
      expect(registrations.map(({ id }) => id).toSorted()).toEqual([
        "claude-code",
        "codex-cli",
        "test-echo",
      ]);
      expect(declared("claude-code")).toEqual(
        claudeCodeRegistration(runtime).capabilities,
      );
      expect(declared("codex-cli")).toEqual(
        codexCliRegistration(runtime).capabilities,
      );
      expect(declared("test-echo")).toMatchObject({
        fork: false,
        steer: false,
        turnStart: true,
      });
    }),
);
