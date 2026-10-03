import { Deferred, Duration, Effect, type Scope } from "effect";

import {
  type ConversationPromptRun,
  type ExecutorKind,
  type ExecutorRuntimes,
  type ExecutorSessionActivationInput,
  makeConversationRuntimeService,
  type SessionConversation,
} from "../harness/conversation/index.js";
import type { SessionRuntimeAdmission } from "../session/runtime/index.js";

/**
 * Every fake runtime's name; the built `maia-node` executable must never
 * contain it (see `coordinator-mcp.integration.test.ts`).
 */
export const FAKE_EXECUTOR_RUNTIME_NAME = "maia_test_fake_executor";

/** A prompt that carries this marker runs until someone interrupts its turn. */
export const FAKE_EXECUTOR_HOLD_MARKER = "[hold until interrupted]";

/**
 * A prompt that carries this marker settles one second after it starts, the
 * way a vendor turn ends later from the vendor's own output.
 */
export const FAKE_EXECUTOR_SLOW_MARKER = "[settle after a second]";

/** The text a fake executor answers a prompt with. */
export const fakeExecutorAnswer = (
  kind: ExecutorKind,
  prompt: string,
): string => `${kind} answered: ${prompt}`;

const promptRun = (
  kind: ExecutorKind,
  input: { readonly message: string; readonly requestId: string },
): Effect.Effect<ConversationPromptRun> =>
  input.message.includes(FAKE_EXECUTOR_HOLD_MARKER)
    ? Effect.map(Deferred.make<true>(), (interrupted) => ({
        interrupt: Deferred.succeed(interrupted, true).pipe(Effect.asVoid),
        requestId: input.requestId,
        settled: Effect.as(Deferred.await(interrupted), { responseText: "" }),
      }))
    : Effect.succeed({
        requestId: input.requestId,
        settled: Effect.succeed({
          responseText: fakeExecutorAnswer(kind, input.message),
        }).pipe(
          Effect.delay(
            input.message.includes(FAKE_EXECUTOR_SLOW_MARKER)
              ? Duration.seconds(1)
              : Duration.zero,
          ),
        ),
      });

/** One vendor thread per Session, so a resume continues the same thread. */
const conversation = (
  kind: ExecutorKind,
  sessionId: string,
): SessionConversation => ({
  binding: {
    runtimeSessionId: `${kind}_thread_${sessionId}`,
    runtimeThreadId: `${kind}_thread_${sessionId}`,
  },
  failure: Effect.never,
  prompt: (input) => promptRun(kind, input),
});

const fakeRuntime = (kind: ExecutorKind, admission: SessionRuntimeAdmission) =>
  makeConversationRuntimeService<ExecutorSessionActivationInput>(
    {
      executableVersion: "0.0.0-fake",
      openConversation: ({ activation }) =>
        Effect.succeed(conversation(kind, activation.sessionId)),
      runtimeName: FAKE_EXECUTOR_RUNTIME_NAME,
    },
    { admission, requestIdFor: (turnId) => `fake.${turnId}` },
  );

/**
 * Codex CLI and Claude Code executors that stand in for the vendor processes:
 * the Node's own scheduler, admission and turn ledger run unchanged, while
 * each conversation answers at once, or holds a marked prompt until an
 * interrupt. Pass these runtimes to `runDesktopNodeWithExecutors`.
 */
export const makeFakeExecutorRuntimes = (
  admission: SessionRuntimeAdmission,
): Effect.Effect<ExecutorRuntimes, never, Scope.Scope> =>
  Effect.gen(function* () {
    const codex = yield* fakeRuntime("codex-cli", admission);
    const claude = yield* fakeRuntime("claude-code", admission);
    return (kind) => (kind === "codex-cli" ? codex : claude);
  });
