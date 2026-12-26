import { it } from "@effect/vitest";
import { sessionPermissionModes } from "@maiaos/protocol";
import { Effect } from "effect";
import { expect } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { makeSessionRuntimeAdmission } from "../../session/runtime/index.js";
import { fakeExecutorRuntimes } from "../../testing/executors/index.js";
import {
  steerUnsupported,
  testRegistration,
} from "../../testing/fake-runtimes/index.js";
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
import { maiaAgentRegistration, piRegistration } from "../pi-executor/index.js";

import {
  commandsAt,
  declareCapabilities,
  declaredCommands,
  isDeclaredCommandLine,
  makeExecutorRegistry,
  unavailableUnless,
} from "./index.js";

const runtime: ExecutorRuntimeService = {
  activateSession: () => Effect.void,
  interruptRunningTurn: () => Effect.die("A registry test never interrupts."),
  observeSessions: Effect.succeed([]),
  steerRunningTurn: steerUnsupported,
  stopSession: () => Effect.succeed(true),
  wakeSession: () => Effect.void,
};

/** The registrations the test Node registers, built on a fresh admission. */
const testNodeRegistrations = Effect.gen(function* () {
  return yield* fakeExecutorRuntimes()(yield* makeSessionRuntimeAdmission(), {
    approvals: { ask: () => Effect.die("A registry test asks no approval.") },
    sessionCredential: () => Effect.die("A registry test launches no Session."),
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
    const registry = yield* makeExecutorRegistry([
      { capabilities: declareCapabilities({}), id: "test-declared" },
    ]);
    expect(yield* Effect.flip(registry.runtime("test-declared"))).toMatchObject(
      {
        code: "command_not_implemented",
        message: "The test-declared executor has no runtime on this node.",
      },
    );
  }),
);

it.effect("every registration declares all thirteen capabilities", () =>
  Effect.gen(function* () {
    const registrations: readonly ExecutorRegistration[] = [
      claudeCodeRegistration(runtime),
      codexCliRegistration(runtime),
      maiaAgentRegistration(runtime),
      piRegistration(runtime),
      ...(yield* testNodeRegistrations),
    ];
    registrations.forEach(({ capabilities, id }) => {
      expect(Object.keys(capabilities).toSorted(), id).toEqual([
        "approvals",
        "attachments",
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

it("a capability is false unless a registration names it, and only the thirteen names exist", () => {
  const declared = declareCapabilities({ interrupt: true });
  expect(Object.values(declared).filter(Boolean)).toHaveLength(1);
  // @ts-expect-error a capability no executor defines is a type error
  declareCapabilities({ teleport: true });
});

it.effect(
  "the test Node runs the vendors on their production declarations, declares the Pi RPC executors without a runtime and adds two executors with no steer and no fork",
  () =>
    Effect.gen(function* () {
      const registrations = yield* testNodeRegistrations;
      const declared = (id: string) =>
        registrations.find((registration) => registration.id === id)
          ?.capabilities;
      expect(registrations.map(({ id }) => id).toSorted()).toEqual([
        "claude-code",
        "codex-cli",
        "maia-agent",
        "pi",
        "test-echo",
        "test-echo-quiet",
      ]);
      expect(
        registrations
          .filter(({ id }) => id === "maia-agent" || id === "pi")
          .map((registration) => "runtime" in registration),
      ).toEqual([false, false]);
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
    testRegistration("test-restart-steer", runtime, {
      interrupt: true,
      turnStart: true,
    }),
    testRegistration("test-native-fork", runtime, {
      fork: true,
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
    }),
);

it.effect(
  "an executor that declares steer and has a runtime takes the native path",
  () =>
    Effect.gen(function* () {
      const registry = yield* pathRegistry;
      expect(yield* registry.path("test-native-steer", "steer")).toBe("native");
    }),
);

it.effect(
  "an executor that declares interrupt and turn start without steer takes interrupt-restart",
  () =>
    Effect.gen(function* () {
      const registry = yield* pathRegistry;
      expect(yield* registry.path("test-restart-steer", "steer")).toBe(
        "interrupt-restart",
      );
    }),
);

it.effect.each([
  ["claude-code", claudeCodeRegistration(runtime)],
  ["codex-cli", codexCliRegistration(runtime)],
] as const)(
  "%s declares steer, interrupt and turn start, and takes the native steer path",
  ([id, registration]) =>
    Effect.gen(function* () {
      expect(registration.capabilities).toMatchObject({
        interrupt: true,
        steer: true,
        turnStart: true,
      });
      const registry = yield* makeExecutorRegistry([registration]);
      expect(yield* registry.path(id, "steer")).toBe("native");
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
  "requiring a capability passes when declared and fails naming the executor and the capability",
  () =>
    Effect.gen(function* () {
      const registry = yield* makeExecutorRegistry([
        testRegistration("test-sees", runtime, { attachments: true }),
        testRegistration("test-blind", runtime),
      ]);
      yield* registry.require("test-sees", "attachments");
      expect(
        yield* Effect.flip(registry.require("test-blind", "attachments")),
      ).toMatchObject({
        code: "command_not_implemented",
        message:
          "The test-blind executor declares no attachments on this node.",
      });
      expect(
        yield* Effect.flip(registry.require("test-missing", "attachments")),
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
      const registrations: readonly ExecutorRegistration[] =
        yield* testNodeRegistrations;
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

it.effect(
  "a steer declaration without a runtime is a configuration fault",
  () =>
    Effect.gen(function* () {
      const refusal = yield* Effect.flip(
        makeExecutorRegistry([
          {
            capabilities: declareCapabilities({
              interrupt: true,
              steer: true,
              turnStart: true,
            }),
            id: "test-unrun-steer",
          },
        ]),
      );
      expect(refusal).toMatchObject({
        code: "configuration_invalid",
        message:
          "The test-unrun-steer executor declares steer without a runtime that runs it.",
      });
    }),
);

it.effect("a native fork declaration no adapter runs still fails closed", () =>
  Effect.gen(function* () {
    const registry = yield* pathRegistry;
    expect(
      yield* Effect.flip(registry.path("test-native-fork", "fork")),
    ).toMatchObject({
      code: "command_not_implemented",
      message:
        "The test-native-fork executor declares fork natively, which no adapter runs on this node.",
    });
  }),
);

it.effect(
  "a declared command line is one the executor names, in any class; any other slash word is text",
  () =>
    Effect.gen(function* () {
      const registry = yield* makeExecutorRegistry(
        yield* testNodeRegistrations,
      );
      expect(
        [
          "/goal clear",
          "/goal Ship it",
          "/login",
          "/plan the release",
          "goal clear",
        ].map((text) => isDeclaredCommandLine(registry, "codex-cli", text)),
      ).toEqual([true, true, false, false, false]);
      expect(isDeclaredCommandLine(registry, "claude-code", "/login")).toBe(
        true,
      );
      expect(isDeclaredCommandLine(undefined, "codex-cli", "/goal")).toBe(
        false,
      );
      expect(isDeclaredCommandLine(registry, undefined, "/goal")).toBe(false);
    }),
);

it.effect(
  "each vendor declares its native commands from a harness version on, refusing what Maia owns",
  () =>
    Effect.gen(function* () {
      const registry = yield* makeExecutorRegistry(
        yield* testNodeRegistrations,
      );
      const at = (id: string, version?: string) =>
        commandsAt(declaredCommands(registry, id), version).map((command) =>
          command.class === "refused"
            ? `${command.name}:refused:${command.reason}`
            : `${command.name}:${command.class}`,
        );
      const claude = declaredCommands(registry, "claude-code");
      const codex = declaredCommands(registry, "codex-cli");

      expect([claude?.transport, codex?.transport]).toEqual([
        "agent-sdk",
        "app-server",
      ]);
      expect(at("claude-code", claude?.from)).toEqual([
        "compact:mutating",
        "goal:mutating",
        "add-dir:refused:working-directory",
        "login:refused:login",
        "logout:refused:login",
        "mcp:refused:mcp-servers",
        "permissions:refused:permissions",
      ]);
      expect(at("codex-cli", codex?.from)).toEqual([
        "compact:mutating",
        "goal:mutating",
        "review:read-only",
        "cd:refused:working-directory",
        "logout:refused:login",
        "mcp:refused:mcp-servers",
        "permissions:refused:permissions",
      ]);
      expect([
        at("claude-code", "2.1.301"),
        at("codex-cli", "0.152.9"),
        at("codex-cli"),
        at("codex-cli", "unreadable"),
        at("maia-agent", "1.0.0"),
      ]).toEqual([[], [], [], [], []]);
    }),
);

it.effect(
  "reports why an executor cannot run from the check it needs, and nothing once that check passes",
  () =>
    Effect.gen(function* () {
      const reason = "Codex is not authorized on this node.";
      const refused = unavailableUnless(() =>
        Effect.fail(makeNodeRuntimeError("command_not_implemented", reason)),
      );
      expect(yield* refused()).toBe(reason);
      expect(yield* unavailableUnless(() => Effect.succeed("path"))()).toBe(
        undefined,
      );
    }),
);
