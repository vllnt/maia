import { mkdir, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type {
  ConversationPromptRun,
  ExecutorSessionActivationInput,
} from "../conversation/index.js";

import { type ClaudeQueryFunction, openClaudeConversation } from "./session.js";
import { successResult, toolResultFrame } from "./testing/sdk-frames.js";
import {
  activation,
  type Conversation,
  type Move,
  run,
  type Seen,
  setup,
  useSessionFixture,
} from "./testing/session-fixture.js";

useSessionFixture();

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

  it("refuses the state folder where it lies, never a sibling whose name differs in letter case on a file system that keeps them apart", async () => {
    const context = await setup({ subscriptionType: "Claude Max" });
    const state = join(context.root, "state");
    const sibling = join(context.root, "State");
    await mkdir(state);
    await mkdir(sibling);
    await writeFile(join(sibling, "notes.md"), "");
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
    expect(await answerFor(join(state, "node.sqlite"))).toContain(NODE_PRIVATE);
    expect(await answerFor(join(sibling, "notes.md"))).not.toContain(
      NODE_PRIVATE,
    );
  });
});
