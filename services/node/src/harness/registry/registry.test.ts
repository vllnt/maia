import { it } from "@effect/vitest";
import { sessionPermissionModes } from "@maiaos/protocol";
import { Effect } from "effect";
import { expect } from "vitest";

import { makeSessionRuntimeAdmission } from "../../session/runtime/index.js";
import { testRegistration } from "../../testing/executor-registry.js";
import { fakeExecutorRuntimes } from "../../testing/fake-executors.js";
import {
  claudeCodeRegistration,
  claudeHostPermission,
} from "../claude/index.js";
import {
  codexCliRegistration,
  codexHostApprovalPolicy,
} from "../codex/index.js";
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
  "the test Node runs the vendors on their production declarations and adds two executors with no steer and no fork",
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
        "test-echo-quiet",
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
      expect(declared("test-echo-quiet")).toMatchObject({
        interrupt: false,
        steer: false,
        turnStart: true,
      });
    }),
);

const pathRegistry = Effect.gen(function* () {
  return yield* makeExecutorRegistry([
    ...(yield* testNodeRegistrations),
    testRegistration("test-native-steer", runtime, {
      interrupt: true,
      steer: true,
      turnStart: true,
    }),
  ]);
});

it.effect(
  "an executor without native steer or fork takes the fallback of each and the path names it",
  () =>
    Effect.gen(function* () {
      const registry = yield* pathRegistry;
      expect(yield* registry.path("test-echo", "steer")).toBe(
        "interrupt-restart",
      );
      expect(yield* registry.path("test-echo", "fork")).toBe("context-handoff");
      expect(yield* registry.path("claude-code", "steer")).toBe(
        "interrupt-restart",
      );
    }),
);

it.effect.each([
  ["claude-code", claudeCodeRegistration(runtime)],
  ["codex-cli", codexCliRegistration(runtime)],
] as const)(
  "%s declares interrupt and turn start but no native steer, so its steer takes interrupt-restart",
  ([id, registration]) =>
    Effect.gen(function* () {
      expect(registration.capabilities).toMatchObject({
        interrupt: true,
        steer: false,
        turnStart: true,
      });
      const registry = yield* makeExecutorRegistry([registration]);
      expect(yield* registry.path(id, "steer")).toBe("interrupt-restart");
    }),
);

const registrationsOffering = (
  registrations: readonly ExecutorRegistration[],
) => registrations.filter(({ id }) => sessionPermissionModes(id).length > 0);

it.effect(
  "an executor that offers permission modes without enforcing policy is a configuration fault",
  () =>
    Effect.gen(function* () {
      const refusal = yield* Effect.flip(
        makeExecutorRegistry([
          {
            capabilities: declareCapabilities({ turnStart: true }),
            id: "claude-code",
            runtime,
          },
        ]),
      );
      expect(refusal).toMatchObject({
        code: "configuration_invalid",
        message:
          "The claude-code executor offers permission modes without enforcing policy.",
      });
    }),
);

it.effect(
  "a capability call the executor cannot take fails naming the executor and the capability",
  () =>
    Effect.gen(function* () {
      const registry = yield* pathRegistry;
      expect(
        yield* Effect.flip(registry.path("test-echo-quiet", "steer")),
      ).toMatchObject({
        code: "command_not_implemented",
        message:
          "The test-echo-quiet executor cannot steer: it declares no steer and no interrupt for the interrupt-restart fallback on this node.",
      });
      expect(
        yield* Effect.flip(registry.path("test-missing", "fork")),
      ).toMatchObject({
        code: "command_not_implemented",
        message: "The test-missing executor is not registered on this node.",
      });
    }),
);

it.effect(
  "every registration that offers permission modes declares policy enforcement and its adapter passes each mode through",
  () =>
    Effect.gen(function* () {
      const registrations: readonly ExecutorRegistration[] = [
        ...spawnHarnessRegistrations,
        ...(yield* testNodeRegistrations),
      ];
      yield* makeExecutorRegistry(registrations);
      expect(
        registrationsOffering(registrations)
          .map(({ id }) => id)
          .toSorted(),
      ).toEqual(["claude-code", "codex-cli"]);
      const enforces = {
        ["claude-code"]: claudeHostPermission,
        ["codex-cli"]: (mode: string) =>
          codexHostApprovalPolicy({ hostAuthority: { permission: mode } }),
      };
      Object.entries(enforces).forEach(([id, enforce]) => {
        sessionPermissionModes(id).forEach((mode) => {
          expect(enforce(mode), `${id} ${mode}`).toBe(mode);
        });
        expect(enforce("on-failure"), `${id} on-failure`).not.toBe(
          "on-failure",
        );
      });
    }),
);

it.effect(
  "an executor with neither fork nor turnStart cannot fork and the failure names both",
  () =>
    Effect.gen(function* () {
      const registry = yield* makeExecutorRegistry([
        testRegistration("test-no-turns", runtime, { interrupt: true }),
      ]);
      expect(
        yield* Effect.flip(registry.path("test-no-turns", "fork")),
      ).toMatchObject({
        code: "command_not_implemented",
        message:
          "The test-no-turns executor cannot fork: it declares no fork and no turnStart for the context-handoff fallback on this node.",
      });
    }),
);

it.effect("a native declaration no adapter runs fails closed", () =>
  Effect.gen(function* () {
    const registry = yield* pathRegistry;
    expect(
      yield* Effect.flip(registry.path("test-native-steer", "steer")),
    ).toMatchObject({
      code: "command_not_implemented",
      message:
        "The test-native-steer executor declares steer natively, which no adapter runs on this node.",
    });
  }),
);
