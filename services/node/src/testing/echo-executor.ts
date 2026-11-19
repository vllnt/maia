import { Deferred, Effect } from "effect";

import {
  type ConversationPromptRun,
  type ExecutorSessionActivationInput,
  makeConversationRuntimeService,
} from "../harness/conversation/index.js";
import type { SessionRuntimeAdmission } from "../session/runtime/index.js";

import { testRegistration } from "./executor-registry.js";

/** A prompt that carries this marker runs until someone interrupts its turn. */
export const FAKE_EXECUTOR_HOLD_MARKER = "[hold until interrupted]";

/** A turn that settles with no text once its interrupt runs. */
export const holdRun = (
  requestId: string,
): Effect.Effect<ConversationPromptRun> =>
  Effect.map(Deferred.make<true>(), (interrupted) => ({
    interrupt: Deferred.succeed(interrupted, true).pipe(Effect.asVoid),
    requestId,
    settled: Effect.as(Deferred.await(interrupted), { responseText: "" }),
  }));

/**
 * A third executor beside the two vendors, registered through the same API.
 * It answers every prompt with the prompt, so a test sees a Session run on an
 * id the Node has no vendor adapter for. A prompt that carries the hold marker
 * runs until an interrupt.
 */
export const ECHO_EXECUTOR_ID = "test-echo";

/** The same executor without `interrupt`, so a steer has no fallback to take. */
export const QUIET_ECHO_EXECUTOR_ID = "test-echo-quiet";

const echoRun = (input: {
  readonly message: string;
  readonly requestId: string;
}) =>
  input.message.includes(FAKE_EXECUTOR_HOLD_MARKER)
    ? holdRun(input.requestId)
    : Effect.succeed({
        interrupt: Effect.void,
        requestId: input.requestId,
        settled: Effect.succeed({ responseText: `echo: ${input.message}` }),
      });

const echoExecutor = (
  admission: SessionRuntimeAdmission,
  id: string,
  interrupt: boolean,
) =>
  Effect.map(
    makeConversationRuntimeService<ExecutorSessionActivationInput>(
      {
        executableVersion: "0.0.0-echo",
        openConversation: ({ activation }) =>
          Effect.succeed({
            binding: {
              runtimeSessionId: `echo_thread_${activation.sessionId}`,
              runtimeThreadId: `echo_thread_${activation.sessionId}`,
            },
            failure: Effect.never,
            prompt: echoRun,
          }),
        runtimeName: "maia_test_echo_executor",
      },
      { admission, requestIdFor: (turnId) => `${id}.${turnId}` },
    ),
    (runtime) =>
      testRegistration(id, runtime, {
        interrupt,
        queue: true,
        turnStart: true,
      }),
  );

export const echoRegistration = (admission: SessionRuntimeAdmission) =>
  echoExecutor(admission, ECHO_EXECUTOR_ID, true);

export const quietEchoRegistration = (admission: SessionRuntimeAdmission) =>
  echoExecutor(admission, QUIET_ECHO_EXECUTOR_ID, false);
