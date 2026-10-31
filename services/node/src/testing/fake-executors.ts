import { Deferred, Duration, Effect } from "effect";

import type {
  ExecutorTestServices,
  MakeExecutorRuntimes,
} from "../application/index.js";
import {
  type ConversationPromptRun,
  type ExecutorKind,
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

/**
 * A prompt that carries this marker raises a question and waits for its
 * answer, the way a vendor turn waits on an approval; its response is the
 * answer.
 */
export const FAKE_EXECUTOR_QUESTION_MARKER = "[ask a question]";

/** The text a fake executor answers a prompt with. */
export const fakeExecutorAnswer = (
  kind: ExecutorKind,
  prompt: string,
): string => `${kind} answered: ${prompt}`;

type FakeSession = {
  readonly kind: ExecutorKind;
  readonly services: ExecutorTestServices;
  readonly sessionId: string;
  readonly workspaceId: string;
};

const questionRun = (
  session: FakeSession,
  input: { readonly requestId: string; readonly turnId: string },
): ConversationPromptRun => ({
  interrupt: Effect.void,
  requestId: input.requestId,
  settled: session.services.approvals
    .ask({
      executor: session.kind,
      forSessionOffered: false,
      kind: "question",
      reason: "The fake executor needs a decision.",
      sessionId: session.sessionId,
      summary: "Which database?",
      turnId: input.turnId,
      workspaceId: session.workspaceId,
    })
    .pipe(
      Effect.map((outcome) => ({
        responseText: `${session.kind} was told: ${outcome.decision === "answer" ? outcome.answer : outcome.decision}`,
      })),
    ),
});

const promptRun = (
  session: FakeSession,
  input: {
    readonly message: string;
    readonly requestId: string;
    readonly turnId: string;
  },
): Effect.Effect<ConversationPromptRun> => {
  const { kind } = session;
  if (input.message.includes(FAKE_EXECUTOR_QUESTION_MARKER))
    return Effect.succeed(questionRun(session, input));
  return input.message.includes(FAKE_EXECUTOR_HOLD_MARKER)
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
};

/** One vendor thread per Session, so a resume continues the same thread. */
const conversation = (session: FakeSession): SessionConversation => ({
  binding: {
    runtimeSessionId: `${session.kind}_thread_${session.sessionId}`,
    runtimeThreadId: `${session.kind}_thread_${session.sessionId}`,
  },
  failure: Effect.never,
  prompt: (input) => promptRun(session, input),
});

/** Launch credentials of the orchestrators that opened a conversation, by Session. */
export type FakeLaunchCredentials = Map<
  string,
  Readonly<Record<string, string>>
>;

type FakeRuntimeInput = {
  readonly admission: SessionRuntimeAdmission;
  readonly credentials?: FakeLaunchCredentials;
  readonly kind: ExecutorKind;
  readonly services: ExecutorTestServices;
};

const fakeRuntime = ({
  admission,
  credentials,
  kind,
  services,
}: FakeRuntimeInput) =>
  makeConversationRuntimeService<ExecutorSessionActivationInput>(
    {
      executableVersion: "0.0.0-fake",
      openConversation: ({ activation }) =>
        Effect.gen(function* () {
          if (credentials !== undefined && activation.role === "orchestrator")
            credentials.set(
              activation.sessionId,
              yield* services.sessionCredential(activation.sessionId),
            );
          return conversation({
            kind,
            services,
            sessionId: activation.sessionId,
            workspaceId: activation.workspaceId,
          });
        }),
      runtimeName: FAKE_EXECUTOR_RUNTIME_NAME,
    },
    { admission, requestIdFor: (turnId) => `fake.${turnId}` },
  );

/**
 * Codex CLI and Claude Code executors that stand in for the vendor processes:
 * the Node's own scheduler, admission and turn ledger run unchanged, while
 * each conversation answers at once, holds a marked prompt until an
 * interrupt, or raises a question and answers with the reply. With
 * `credentials`, the runtime stores each orchestrator's launch credential
 * for the test to hand to a CLI. Pass these runtimes to `runDesktopNodeWithExecutors`.
 */
export const fakeExecutorRuntimes =
  (credentials?: FakeLaunchCredentials): MakeExecutorRuntimes =>
  (admission, services) =>
    Effect.gen(function* () {
      const input = {
        admission,
        services,
        ...(credentials === undefined ? {} : { credentials }),
      };
      const codex = yield* fakeRuntime({ ...input, kind: "codex-cli" });
      const claude = yield* fakeRuntime({ ...input, kind: "claude-code" });
      return (kind) => (kind === "codex-cli" ? codex : claude);
    });

export const makeFakeExecutorRuntimes = fakeExecutorRuntimes();
