import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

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
import type {
  ConversationPromptRun,
  ExecutorSessionActivationInput,
} from "../conversation/index.js";

import { PROC_ENVIRON_ALLOWS } from "./sandbox/index.js";
import { type ClaudeQueryFunction, openClaudeConversation } from "./session.js";
import { successResult, toolResultFrame } from "./testing/sdk-frames.js";
import {
  activation,
  connection,
  type Conversation,
  gatewayDriverPath,
  type Move,
  run,
  type Seen,
  setup,
  useSessionFixture,
} from "./testing/session-fixture.js";

useSessionFixture();

const MANAGED_SETTINGS = "/etc/claude-code/managed-settings.json";

/** Whether the temporary folder's volume folds letter case, probed with a file of its own. */
const foldsCase = (() => {
  const probe = mkdtempSync(join(tmpdir(), "maia-case-"));
  writeFileSync(join(probe, "probe"), "");
  const folds = existsSync(join(probe, "PROBE"));
  rmSync(probe, { force: true, recursive: true });
  return folds;
})();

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

const settle = (conversation: Conversation, message: string) =>
  conversation
    .prompt({ message, requestId: "claude.turn.1", turnId: "turn_1" })
    .pipe(Effect.flatMap((prompted) => Effect.result(prompted.settled)));

describe("Claude Code worker and the Node's state folder", () => {
  it("refuses a read of the Node's state folder inside the worktree through either access, and keeps the worktree readable", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const state = join(context.root, "state");
    await mkdir(join(state, "accounts"), { recursive: true });
    await writeFile(join(state, "node.sqlite"), "");
    await writeFile(join(context.root, "notes.md"), "");
    const query = context.dependencies.query;
    const guardFor = (access: ExecutorSessionActivationInput["access"]) => {
      const seen: Parameters<ClaudeQueryFunction>[0]["options"][] = [];
      return Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: {
              ...activation(context.root),
              access,
              workingDirectory: context.root,
            },
            dependencies: {
              ...context.dependencies,
              query: (request) => {
                seen.push(request.options);
                return query(request);
              },
            },
          }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
        ),
      ).then(() => seen.at(-1)?.hooks?.PreToolUse?.[0]?.hooks[0]);
    };
    const read = async (
      guard: Awaited<ReturnType<typeof guardFor>>,
      path: string,
    ) =>
      JSON.stringify(
        await guard?.(
          Object.fromEntries([
            ["cwd", context.root],
            ["hook_event_name", "PreToolUse"],
            ["session_id", "s"],
            ["tool_input", Object.fromEntries([["file_path", path]])],
            ["tool_name", "Read"],
            ["tool_use_id", "t"],
            ["transcript_path", ""],
          ]) as Parameters<NonNullable<typeof guard>>[0],
          undefined,
          { signal: new AbortController().signal },
        ),
      );
    const answers = await Promise.all(
      (["read", "write"] as const).map(async (access) => {
        const guard = await guardFor(access);
        return Promise.all(
          [
            join(state, "node.sqlite"),
            join(state, "accounts", "claude.json"),
            join(context.root, "notes.md"),
          ].map((path) => read(guard, path)),
        );
      }),
    );
    expect(
      answers.map((paths) =>
        paths.map((answer) =>
          answer.includes(
            "The path belongs to the Maia Node; no Session reads it.",
          ),
        ),
      ),
    ).toEqual([
      [true, true, false],
      [true, true, false],
    ]);
  });

  it("refuses a coding worker whose worktree or start folder is one of the Node's private folders or lies in one, named through a link too", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const state = join(context.root, "state");
    const link = join(context.root, "state-link");
    const runtime = join(context.root, "runtime");
    await mkdir(join(state, "inner"), { recursive: true });
    await mkdir(runtime);
    await symlink(state, link);
    const inner = await stat(join(state, "inner"));
    const codeFor = (overrides: Partial<ExecutorSessionActivationInput>) =>
      Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: {
              ...activation(context.root),
              access: "write",
              nodePrivateRoot: state,
              ...overrides,
            },
            dependencies: { ...context.dependencies, readDenials: [runtime] },
          }).pipe(
            Effect.flatMap((conversation) => settle(conversation, "hi")),
            Effect.flip,
            Effect.map((error) => error.code),
          ),
        ),
      );
    expect(
      await Promise.all([
        codeFor({ workingDirectory: state }),
        codeFor({ workingDirectory: join(state, "inner") }),
        codeFor({ nodePrivateRoot: link, workingDirectory: state }),
        codeFor({ workingDirectory: link }),
        codeFor({ workingDirectory: runtime }),
        codeFor({
          startDirectory: {
            dev: inner.dev,
            ino: inner.ino,
            path: join(state, "inner"),
          },
          workingDirectory: context.root,
        }),
      ]),
    ).toEqual(Array.from({ length: 6 }, () => "configuration_invalid"));
  });

  it("refuses a worktree that does not exist yet, a link to a private folder not made yet, and one past a step up below a missing name", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const state = join(context.root, "state");
    const pending = join(context.root, "pending");
    await mkdir(state);
    await symlink(join(state, "harness", "claude", "next"), pending);
    const codeFor = (workingDirectory: string) =>
      Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: {
              ...activation(context.root),
              access: "write",
              nodePrivateRoot: state,
              workingDirectory,
            },
            dependencies: context.dependencies,
          }).pipe(
            Effect.flatMap((conversation) => settle(conversation, "hi")),
            Effect.flip,
            Effect.map((error) => error.code),
          ),
        ),
      );
    expect(
      await Promise.all([
        codeFor(pending),
        codeFor(join(context.root, "not-yet")),
        codeFor(`${context.root}/missing/..`),
      ]),
    ).toEqual(Array.from({ length: 3 }, () => "configuration_invalid"));
  });

  it("checks the worktree again right before the spawn and refuses one swapped for a link into the state folder", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const state = join(context.root, "state");
    const worktree = join(context.root, "tree");
    await mkdir(state);
    await mkdir(worktree);
    const code = await Effect.runPromise(
      Effect.scoped(
        openClaudeConversation({
          activation: {
            ...activation(context.root),
            access: "write",
            nodePrivateRoot: state,
            workingDirectory: worktree,
          },
          dependencies: {
            ...context.dependencies,
            resolveExecutable: () =>
              Effect.promise(async () => {
                await rm(worktree, { recursive: true });
                await symlink(state, worktree);
              }).pipe(Effect.andThen(context.dependencies.resolveExecutable())),
          },
        }).pipe(
          Effect.flatMap((conversation) => settle(conversation, "hi")),
          Effect.flip,
          Effect.map((error) => error.code),
        ),
      ),
    );
    expect(code).toBe("configuration_invalid");
  });

  it.skipIf(!foldsCase)(
    "refuses a read of a denial not created yet, named in another letter case, where the volume folds case",
    async () => {
      const context = await setup({ subscriptionType: "Claude Max" });
      const home = join(context.root, "home");
      await mkdir(home);
      const seen: Parameters<ClaudeQueryFunction>[0]["options"][] = [];
      const query = context.dependencies.query;
      await Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: {
              ...activation(context.root),
              access: "write",
              workingDirectory: context.root,
            },
            dependencies: {
              ...context.dependencies,
              query: (request) => {
                seen.push(request.options);
                return query(request);
              },
              readDenials: [join(home, "auth.json")],
            },
          }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
        ),
      );
      const guard = seen.at(-1)?.hooks?.PreToolUse?.[0]?.hooks[0];
      const answer = JSON.stringify(
        await guard?.(
          Object.fromEntries([
            ["cwd", context.root],
            ["hook_event_name", "PreToolUse"],
            ["session_id", "s"],
            [
              "tool_input",
              Object.fromEntries([["file_path", join(home, "AUTH.JSON")]]),
            ],
            ["tool_name", "Read"],
            ["tool_use_id", "t"],
            ["transcript_path", ""],
          ]) as Parameters<NonNullable<typeof guard>>[0],
          undefined,
          { signal: new AbortController().signal },
        ),
      );
      expect(answer).toContain(
        "The path belongs to the Maia Node; no Session reads it.",
      );
    },
  );

  it.skipIf(foldsCase)(
    "refuses the state folder where it lies, never a sibling whose name differs in letter case on a file system that keeps them apart",
    async () => {
      const context = await setup({ subscriptionType: "Claude Max" });
      const state = join(context.root, "state");
      const sibling = join(context.root, "State");
      await mkdir(state);
      await mkdir(sibling);
      await writeFile(join(sibling, "notes.md"), "");
      /* A denial not created yet beside a file named in another case: the volume's case probe alone tells them apart. */
      await writeFile(join(context.root, "AUTH.JSON"), "");
      const query = context.dependencies.query;
      const seen: Parameters<ClaudeQueryFunction>[0]["options"][] = [];
      await Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: {
              ...activation(context.root),
              access: "write",
              workingDirectory: context.root,
            },
            dependencies: {
              ...context.dependencies,
              platform: "darwin",
              query: (request) => {
                seen.push(request.options);
                return query(request);
              },
              readDenials: [join(context.root, "auth.json")],
            },
          }).pipe(Effect.flatMap((conversation) => settle(conversation, "hi"))),
        ),
      );
      const guard = seen.at(-1)?.hooks?.PreToolUse?.[0]?.hooks[0];
      const answerFor = async (path: string) =>
        JSON.stringify(
          await guard?.(
            Object.fromEntries([
              ["cwd", context.root],
              ["hook_event_name", "PreToolUse"],
              ["session_id", "s"],
              ["tool_input", Object.fromEntries([["file_path", path]])],
              ["tool_name", "Read"],
              ["tool_use_id", "t"],
              ["transcript_path", ""],
            ]) as Parameters<NonNullable<typeof guard>>[0],
            undefined,
            { signal: new AbortController().signal },
          ),
        );
      const NODE_PRIVATE =
        "The path belongs to the Maia Node; no Session reads it.";
      expect(await answerFor(join(state, "node.sqlite"))).toContain(
        NODE_PRIVATE,
      );
      expect(await answerFor(join(sibling, "notes.md"))).not.toContain(
        NODE_PRIVATE,
      );
      expect(await answerFor(join(context.root, "auth.json"))).toContain(
        NODE_PRIVATE,
      );
      expect(await answerFor(join(context.root, "AUTH.JSON"))).not.toContain(
        NODE_PRIVATE,
      );
    },
  );

  it("denies every Session's temporary root where it lies to a coding worker's Bash, and refuses a worktree in it", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const real = join(context.root, "r");
    /* Beside the Session root, so the temporary root stays short enough for sandbox sockets. */
    const linked = join(dirname(context.root), "tl");
    await mkdir(real);
    await symlink(real, linked);
    const runtimeDirectory = join(linked, "0".repeat(16));
    const seen: Parameters<ClaudeQueryFunction>[0]["options"][] = [];
    const query = context.dependencies.query;
    const open = (workingDirectory?: string) =>
      Effect.runPromise(
        Effect.scoped(
          openClaudeConversation({
            activation: {
              ...activation(context.root),
              access: "write",
              runtimeDirectory,
              ...(workingDirectory === undefined ? {} : { workingDirectory }),
            },
            dependencies: {
              ...context.dependencies,
              query: (request) => {
                seen.push(request.options);
                return query(request);
              },
            },
          }).pipe(
            Effect.flatMap((conversation) => settle(conversation, "hi")),
            Effect.as("started"),
            Effect.catch((error) => Effect.succeed(error.code)),
          ),
        ),
      );
    expect(await open()).toBe("started");
    expect(seen.at(-1)?.sandbox?.filesystem?.denyRead).toEqual(
      expect.arrayContaining([join(linked, "ct"), join(real, "ct")]),
    );
    const inside = join(real, "ct", "worktree");
    await mkdir(inside, { recursive: true });
    expect(await open(inside)).toBe("configuration_invalid");
  });
});
