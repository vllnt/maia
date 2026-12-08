import type { Connection } from "@maiaos/protocol";
import { Effect, FileSystem, Option, Redacted } from "effect";
import { PlatformError, SystemError } from "effect/PlatformError";
import { afterAll, describe, expect, it } from "vitest";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import { gatewayKeyRef } from "../../secret-store/index.js";
import {
  type FakeGateway,
  startFakeGateway,
} from "../../testing/fake-gateway.js";
import { makeMemorySecretStore } from "../../testing/memory-secret-store.js";
import type { ConversationPromptRun } from "../conversation/index.js";

import { PROC_ENVIRON_ALLOWS } from "./sandbox/index.js";
import { type ClaudeQueryFunction, openClaudeConversation } from "./session.js";
import { successResult, toolResultFrame } from "./testing/sdk-frames.js";
import {
  activation,
  connection,
  gatewayDriverPath,
  type Move,
  run,
  type Seen,
  setup,
  useSessionFixture,
} from "./testing/session-fixture.js";

useSessionFixture();

const MANAGED_SETTINGS = "/etc/claude-code/managed-settings.json";

const notFound = (path: string) =>
  new PlatformError(
    new SystemError({
      _tag: "NotFound",
      method: "read",
      module: "FileSystem",
      pathOrDescriptor: path,
    }),
  );

/** A Linux host as files: a plain kernel, and an administrator file when `managed` holds one. */
const linuxHost = (managed?: string) =>
  FileSystem.makeNoop({
    readDirectory: (path) => Effect.fail(notFound(path)),
    readFileString: (path) => {
      if (path === "/proc/version")
        return Effect.succeed("Linux version 6.8.0 (builder)");
      if (path === "/proc/sys/kernel/osrelease")
        return Effect.succeed("6.8.0-generic\n");
      return path === MANAGED_SETTINGS && managed !== undefined
        ? Effect.succeed(managed)
        : Effect.fail(notFound(path));
    },
  });

/**
 * The sandbox a coding worker on a gateway Connection launches with, on a
 * Linux host the Session reads through `hostFiles` alone.
 */
const gatewaySandbox = async (
  fake: FakeGateway,
  hostFiles: FileSystem.FileSystem,
) => {
  const context = await setup({ driver: gatewayDriverPath });
  const secrets = makeMemorySecretStore();
  await Effect.runPromise(
    secrets.put(
      gatewayKeyRef("connection_gateway"),
      Redacted.make(`fake${"0b".repeat(10)}`),
    ),
  );
  const record: Connection = {
    ...connection(context.root),
    connectionId: "connection_gateway",
    executor: "gateway",
    gateway: { baseUrl: fake.baseUrl },
    state: "enabled",
  };
  const seen: Parameters<ClaudeQueryFunction>[0]["options"][] = [];
  const { query, resolveExecutable } = context.dependencies;
  await Effect.runPromise(
    Effect.scoped(
      openClaudeConversation({
        activation: {
          ...activation(context.root),
          access: "write",
          executor: {
            connectionId: "connection_gateway",
            kind: "claude-code",
            model: "anthropic/claude-sonnet-4.5",
          },
        },
        dependencies: {
          ...context.dependencies,
          executableVersion: () => Effect.succeed(Option.some("2.1.325")),
          hostFiles,
          platform: "linux",
          query: (request) => {
            seen.push(request.options);
            return query(request);
          },
          readConnection: () => Effect.succeed(record),
          resolveExecutable: () =>
            resolveExecutable().pipe(
              Effect.map((resolved) => ({
                ...resolved,
                executableSha256: "a".repeat(64),
              })),
            ),
          secrets,
        },
      }),
    ),
  );
  return seen.at(-1)?.sandbox;
};

describe("Claude Code coding worker on a gateway Connection and its host's files", () => {
  let fake: FakeGateway | undefined;
  afterAll(async () => {
    await fake?.close();
  });

  it("re-allows the per-process environment files on a clean host and withholds them under a conflicting administrator policy", async () => {
    fake ??= await startFakeGateway();
    const clean = await gatewaySandbox(fake, linuxHost());
    expect(clean?.enableWeakerNestedSandbox).toBe(false);
    expect(clean?.filesystem?.allowRead).toEqual(
      expect.arrayContaining([...PROC_ENVIRON_ALLOWS]),
    );
    const conflicting = await gatewaySandbox(
      fake,
      linuxHost(
        JSON.stringify({ sandbox: { enableWeakerNestedSandbox: true } }),
      ),
    );
    expect(conflicting).not.toHaveProperty("enableWeakerNestedSandbox");
    expect(JSON.stringify(conflicting?.filesystem)).not.toContain("/environ");
  });
});

const PROMPT = {
  message: "first",
  requestId: "claude.turn.1",
  turnId: "turn_1",
} as const;

/** The running turn's steer, which the Claude adapter always offers. */
const steerOf = (
  prompted: ConversationPromptRun,
): Effect.Effect<void, NodeRuntimeError> =>
  prompted.steer === undefined
    ? Effect.die("The Claude adapter has no steer.")
    : prompted.steer("second");

/** Runs one turn, steers it at once and settles it, against a Claude that plays these moves. */
const steered = async (moves: readonly Move[]) => {
  const seen: Seen = { interrupts: 0, taken: [] };
  const { value } = await run({
    script: { moves, seen, subscriptionType: "Claude Max" },
    use: (conversation) =>
      conversation
        .prompt(PROMPT)
        .pipe(
          Effect.flatMap((prompted) =>
            steerOf(prompted).pipe(
              Effect.andThen(Effect.result(prompted.settled)),
            ),
          ),
        ),
  });
  return { seen, value };
};

describe("Claude Code native steer", () => {
  it("hands the message to the running turn, which settles once with the steered answer and is never interrupted", async () => {
    const { seen, value } = await steered([
      "take",
      toolResultFrame,
      "take",
      successResult("SECOND", 20),
    ]);
    expect(value).toMatchObject({
      success: {
        responseText: "SECOND",
        tokenUsage: { inputTokens: 20, outputTokens: 3 },
      },
    });
    expect(seen).toEqual({ interrupts: 0, taken: ["first", "second"] });
  });

  it("keeps the turn running through the result of the loop that ended before Claude took the steer", async () => {
    const { seen, value } = await steered([
      "take",
      "await",
      successResult("FIRST", 10),
      "echo",
      successResult("SECOND", 20),
    ]);
    expect(value).toMatchObject({
      success: { responseText: "SECOND", tokenUsage: { inputTokens: 20 } },
    });
    expect(seen).toEqual({ interrupts: 0, taken: ["first", "second"] });
  });

  it("refuses a steer for a turn that settled or that Maia interrupted", async () => {
    const seen: Seen = { interrupts: 0, taken: [] };
    const { value } = await run({
      script: {
        moves: ["take", successResult("DONE", 10), "take"],
        seen,
        subscriptionType: "Claude Max",
      },
      use: (conversation) =>
        Effect.gen(function* () {
          const done = yield* conversation.prompt(PROMPT);
          yield* done.settled;
          const afterSettled = yield* Effect.flip(steerOf(done));
          const running = yield* conversation.prompt({
            ...PROMPT,
            requestId: "claude.turn.2",
            turnId: "turn_2",
          });
          yield* running.interrupt ?? Effect.void;
          const afterInterrupt = yield* Effect.flip(steerOf(running));
          return { afterInterrupt, afterSettled };
        }),
    });
    const refusal = {
      code: "storage_conflict",
      message: "The Claude turn is not running.",
      retryable: false,
    };
    expect(value.afterSettled).toMatchObject(refusal);
    expect(value.afterInterrupt).toMatchObject(refusal);
    expect(seen.interrupts).toBe(1);
  });
});
