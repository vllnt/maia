import { createHash } from "node:crypto";

import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Deferred, Effect } from "effect";

import {
  type ConversationAttachment,
  type ConversationPromptRun,
  type ConversationRuntimeApplication,
  type ExecutorSessionActivationInput,
  makeConversationRuntimeService,
  type SessionConversation,
  type WorkerApprovals,
} from "../../harness/conversation/index.js";
import type { ExecutorCommands } from "../../harness/registry/index.js";
import type { SessionRuntimeAdmission } from "../../session/runtime/index.js";
import type {
  SessionItemSink,
  SessionStreamHub,
} from "../../session/stream/index.js";
import { testRegistration } from "../fake-runtimes/index.js";

/** A prompt that carries this marker runs until someone interrupts its turn. */
export const FAKE_EXECUTOR_HOLD_MARKER = "[hold until interrupted]";

/**
 * A prompt that carries this marker raises a question and waits for its
 * answer, the way a vendor turn waits on an approval; its response is the
 * answer.
 */
export const FAKE_EXECUTOR_QUESTION_MARKER = "[ask a question]";

/** A prompt that carries this marker reports one tool call before it settles. */
export const FAKE_EXECUTOR_TOOL_MARKER = "[call a tool]";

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

/**
 * The echo executor's commands, one of each class: it echoes a command line
 * like any prompt, so a test sees the exact line the Node sent.
 */
export const ECHO_COMMANDS: ExecutorCommands = {
  commands: [
    { class: "read-only", name: "echo" },
    { class: "mutating", name: "reset" },
    {
      class: "refused",
      name: "login",
      operation: "connection.login.start",
      reason: "login",
    },
  ],
  from: "0.0.0",
  transport: "echo",
};

/** What the Node gives the echo executor beside the admission; each is optional. */
export type EchoServices = {
  readonly approvals?: WorkerApprovals;
  /** The executor appends every prompt it receives here, so a test counts the calls it got. */
  readonly received?: string[];
  readonly streams?: Pick<SessionStreamHub, "openIngest">;
};

type EchoSession = {
  readonly approvals?: WorkerApprovals;
  readonly id: string;
  readonly items?: SessionItemSink;
  readonly received?: string[];
  readonly sessionId: string;
  readonly workspaceId: string;
};

type EchoTurn = {
  readonly attachments?: readonly ConversationAttachment[];
  readonly message: string;
  readonly requestId: string;
  readonly turnId: string;
};

/** What the echo says of the files it received, so a test reads the bytes the executor got. */
const attachedNote = ({ attachments }: EchoTurn): string =>
  attachments === undefined
    ? ""
    : ` [attached: ${attachments
        .map(
          ({ content, mediaType, name }) =>
            `${name} ${mediaType} ${createHash("sha256").update(content).digest("hex")}`,
        )
        .join(", ")}]`;

const settledWith = (requestId: string, responseText: string) => ({
  interrupt: Effect.void,
  requestId,
  settled: Effect.succeed({ responseText }),
});

/** The approval stands in for a vendor's, so it names the first vendor, as the vendor doubles do. */
const questionRun = (
  session: EchoSession,
  approvals: WorkerApprovals,
  input: EchoTurn,
): ConversationPromptRun => ({
  interrupt: Effect.void,
  requestId: input.requestId,
  settled: approvals
    .ask(
      {
        executor: EXECUTOR_IDS.claudeCode,
        forSessionOffered: false,
        kind: "question",
        reason: "The echo executor needs a decision.",
        sessionId: session.sessionId,
        summary: "Which database?",
        turnId: input.turnId,
        workspaceId: session.workspaceId,
      },
      session.items,
    )
    .pipe(
      Effect.map((outcome) => ({
        responseText: `${session.id} was told: ${outcome.decision === "answer" ? outcome.answer : outcome.decision}`,
      })),
    ),
});

const toolItem = { kind: "tool_call", name: "echo_tool" } as const;

const toolRun = (
  items: SessionItemSink | undefined,
  input: EchoTurn,
): ConversationPromptRun => ({
  interrupt: Effect.void,
  requestId: input.requestId,
  settled: Effect.sync(() => {
    const key = `${input.turnId}.tool`;
    items?.itemStarted({ item: toolItem, key });
    items?.itemCompleted({
      item: { ...toolItem, arguments: "{}", output: "ok" },
      key,
      status: "completed",
    });
  }).pipe(Effect.as({ responseText: `echo: ${input.message}` })),
});

const echoRun = (
  session: EchoSession,
  input: EchoTurn,
): Effect.Effect<ConversationPromptRun> => {
  if (input.message.includes(FAKE_EXECUTOR_HOLD_MARKER))
    return holdRun(input.requestId);
  if (
    session.approvals !== undefined &&
    input.message.includes(FAKE_EXECUTOR_QUESTION_MARKER)
  )
    return Effect.succeed(questionRun(session, session.approvals, input));
  return Effect.succeed(
    input.message.includes(FAKE_EXECUTOR_TOOL_MARKER)
      ? toolRun(session.items, input)
      : settledWith(
          input.requestId,
          `echo: ${input.message}${attachedNote(input)}`,
        ),
  );
};

const echoConversation = (session: EchoSession): SessionConversation => ({
  binding: {
    runtimeSessionId: `echo_thread_${session.sessionId}`,
    runtimeThreadId: `echo_thread_${session.sessionId}`,
  },
  failure: Effect.never,
  prompt: (input) => {
    session.received?.push(input.message);
    return echoRun(session, input);
  },
});

const echoApplication = (
  id: string,
  services: EchoServices,
): ConversationRuntimeApplication<ExecutorSessionActivationInput> => ({
  executableVersion: "0.0.0-echo",
  openConversation: ({ activation, items }) =>
    Effect.succeed(
      echoConversation({
        ...(services.approvals === undefined
          ? {}
          : { approvals: services.approvals }),
        id,
        ...(items === undefined ? {} : { items }),
        ...(services.received === undefined
          ? {}
          : { received: services.received }),
        sessionId: activation.sessionId,
        workspaceId: activation.workspaceId,
      }),
    ),
  runtimeName: "maia_test_echo_executor",
});

type EchoExecutor = {
  readonly attachments: boolean;
  readonly id: string;
  readonly interrupt: boolean;
};

const echoCapabilities = (executor: EchoExecutor, services: EchoServices) => ({
  approvals: services.approvals !== undefined,
  attachments: executor.attachments,
  interrupt: executor.interrupt,
  queue: true,
  resume: true,
  streaming: services.streams !== undefined,
  turnStart: true,
});

const echoExecutor = (
  admission: SessionRuntimeAdmission,
  executor: EchoExecutor,
  services: EchoServices,
) =>
  Effect.map(
    makeConversationRuntimeService<ExecutorSessionActivationInput>(
      echoApplication(executor.id, services),
      {
        admission,
        requestIdFor: (turnId) => `${executor.id}.${turnId}`,
        ...(services.streams === undefined
          ? {}
          : { streams: services.streams }),
      },
    ),
    (runtime) => ({
      ...testRegistration(
        executor.id,
        runtime,
        echoCapabilities(executor, services),
      ),
      commands: ECHO_COMMANDS,
    }),
  );

export const echoRegistration = (
  admission: SessionRuntimeAdmission,
  services: EchoServices = {},
) =>
  echoExecutor(
    admission,
    { attachments: true, id: ECHO_EXECUTOR_ID, interrupt: true },
    services,
  );

export const quietEchoRegistration = (admission: SessionRuntimeAdmission) =>
  echoExecutor(
    admission,
    { attachments: false, id: QUIET_ECHO_EXECUTOR_ID, interrupt: false },
    {},
  );
