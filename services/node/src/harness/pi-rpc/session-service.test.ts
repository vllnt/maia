import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Turn } from "@maiaos/protocol";
import { Deferred, Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import type { PiManagedSessionActivationInput } from "../pi-managed/index.js";

import { type PiRpcFailure, piRpcFailure } from "./contract/index.js";
import type {
  PiRpcConversation,
  PiRpcPromptRun,
  PiRpcSettlement,
} from "./runtime-probe/index.js";
import { makePiRpcRuntimeService } from "./session-service.js";

const roots = new Set<string>();

const privateRoot = async (): Promise<string> => {
  const created = await mkdtemp(join(tmpdir(), "maia-pi-rpc-session-"));
  roots.add(created);
  return created;
};

afterEach(async () => {
  await Promise.all(
    [...roots].map(async (root) => rm(root, { force: true, recursive: true })),
  );
  roots.clear();
});

const queuedTurn = {
  createdAt: "2026-01-01T00:00:00.000Z",
  id: "turn_pi_rpc",
  input: { text: "rpc prompt" },
  revision: "1",
  schemaVersion: 1,
  sessionId: "session_pi_rpc",
  sessionRevision: "1",
  state: "dispatching",
  updatedAt: "2026-01-01T00:00:00.000Z",
} as unknown as Turn;

const fakeConversation = (input: {
  readonly content: string;
  readonly prompts: string[];
  readonly sessionFile: string;
  readonly sessionId: string;
}): PiRpcConversation => {
  const prompt = (request: {
    readonly message: string;
    readonly requestId: string;
  }): Effect.Effect<PiRpcPromptRun, PiRpcFailure> =>
    Effect.sync(() => {
      input.prompts.push(request.message);
      const settlement = {
        latestMessage: {
          content: input.content,
          role: "assistant",
        },
        messageEndCount: 1,
        messages: [],
        state: "agent_settled",
      } satisfies PiRpcSettlement;
      return {
        acceptance: "accepted" as const,
        messageEnd: Effect.succeed({
          message: settlement.latestMessage,
          state: "message_end" as const,
        }),
        requestId: request.requestId,
        settled: Effect.succeed(settlement),
      };
    });
  return {
    abort: () =>
      Effect.fail(piRpcFailure("invalid_request", "abort unused in this test")),
    activation: {
      kind: "fresh",
      promptReplay: "never",
      sessionFile: input.sessionFile,
      sessionId: input.sessionId,
    },
    cleanup: Effect.succeed({ state: "clean" }),
    failure: Effect.never,
    getState: Effect.fail(
      piRpcFailure("invalid_request", "getState unused in this test"),
    ),
    processExit: Effect.never,
    prompt,
  };
};

/** Runs one queued turn to its ledger record, whichever way it settles. */
const settleOneTurn = async (content: string) => {
  const root = await privateRoot();
  const prompts: string[] = [];
  const callbacks: string[] = [];
  let claimed = false;
  const sessionFile = join(root, "sessions", "pi_rpc.jsonl");

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const settled = yield* Deferred.make<true>();
        const service = yield* makePiRpcRuntimeService({
          executableVersion: "1.0.0",
          openConversation: () =>
            Effect.succeed(
              fakeConversation({
                content,
                prompts,
                sessionFile,
                sessionId: "pi_rpc_native",
              }),
            ),
        });
        yield* service.activateSession({
          activationAttemptId: "launching:attempt_pi_rpc",
          commandId: "command_pi_rpc",
          nodePrivateRoot: root,
          onFailed: (reason) =>
            Effect.sync(() => callbacks.push(`activation.failed:${reason}`)),
          onStarted: (binding) =>
            Effect.sync(() =>
              callbacks.push(
                `activation.started:${binding.executableVersion}:${binding.runtimeSessionId}:${binding.runtimeThreadId}`,
              ),
            ),
          provider: {
            model: "openai-codex/gpt-5.4",
            poolId: "openai-codex",
            providerId: "openai-codex",
          },
          request: { kind: "start" },
          sessionId: "session_pi_rpc",
          turns: {
            beforeDispatch: () =>
              Effect.sync(() => callbacks.push("turn.revalidated")),
            claimNext: () =>
              Effect.sync(() => {
                if (claimed) return;
                claimed = true;
                callbacks.push("turn.claimed");
                return queuedTurn;
              }),
            onCompleted: ({ responseText }) =>
              Effect.sync(() => {
                callbacks.push(`turn.completed:${responseText}`);
              }).pipe(Effect.andThen(Deferred.succeed(settled, true))),
            onFailed: ({ reason, state }) =>
              Effect.sync(() => {
                callbacks.push(`turn.failed:${reason}:${state}`);
              }).pipe(Effect.andThen(Deferred.succeed(settled, true))),
            onInterrupted: () => Effect.void,
            onStarted: ({ runtimeTurnId }) =>
              Effect.sync(() =>
                callbacks.push(`turn.started:${runtimeTurnId}`),
              ),
          },
          workingDirectory: root,
          workspaceId: "workspace_pi_rpc",
        } satisfies PiManagedSessionActivationInput);
        yield* Deferred.await(settled).pipe(Effect.timeout("2 seconds"));
      }),
    ),
  );
  return { callbacks, prompts, sessionFile };
};

describe("Pi RPC session scheduler", () => {
  it("starts a conversation, persists identity, and settles one turn", async () => {
    const { callbacks, prompts, sessionFile } =
      await settleOneTurn("durable rpc reply");

    expect(prompts).toEqual(["rpc prompt"]);
    expect(callbacks).toEqual([
      `activation.started:1.0.0:pi_rpc_native:${sessionFile}`,
      "turn.revalidated",
      "turn.claimed",
      "turn.revalidated",
      expect.stringMatching(/^turn\.started:pi\.rpc\.turn\./u),
      "turn.completed:durable rpc reply",
      "turn.revalidated",
    ]);
  });

  // Pi runs without tools here, so an assistant message with no text is a
  // failed exchange, never a turn that used tools.
  it("fails a turn whose assistant message has no text", async () => {
    const { callbacks } = await settleOneTurn("");

    expect(callbacks).toContain("turn.failed:protocol_invalid:outcome-unknown");
    expect(callbacks).not.toContain("turn.completed:");
  });
});
