import { Effect } from "effect";

import {
  type ExecutorSessionActivationInput,
  makeConversationRuntimeService,
} from "../harness/conversation/index.js";
import type { SessionRuntimeAdmission } from "../session/runtime/index.js";

import { testRegistration } from "./executor-registry.js";

/**
 * A third executor beside the two vendors, registered through the same API.
 * It answers every prompt with the prompt, so a test sees a Session run on an
 * id the Node has no vendor adapter for.
 */
export const ECHO_EXECUTOR_ID = "test-echo";

export const echoRegistration = (admission: SessionRuntimeAdmission) =>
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
            prompt: (input) =>
              Effect.succeed({
                interrupt: Effect.void,
                requestId: input.requestId,
                settled: Effect.succeed({
                  responseText: `echo: ${input.message}`,
                }),
              }),
          }),
        runtimeName: "maia_test_echo_executor",
      },
      { admission, requestIdFor: (turnId) => `echo.${turnId}` },
    ),
    (runtime) => testRegistration(ECHO_EXECUTOR_ID, runtime),
  );
