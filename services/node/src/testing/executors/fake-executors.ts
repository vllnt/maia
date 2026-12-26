import { readFileSync } from "node:fs";

import {
  EXECUTOR_IDS,
  SESSION_CREDENTIAL_VARIABLE,
  SESSION_NODE_ORIGIN_VARIABLE,
  type VendorExecutorId,
} from "@maiaos/protocol";
import { Deferred, Duration, Effect } from "effect";

import type {
  ExecutorTestServices,
  MakeExecutorRuntimes,
} from "../../application/index.js";
import {
  CLAUDE_CODE_COMMANDS,
  claudeCodeRegistration,
} from "../../harness/claude/index.js";
import {
  CODEX_COMMANDS,
  codexCliRegistration,
} from "../../harness/codex/index.js";
import {
  type ConversationPromptRun,
  type ExecutorKind,
  type ExecutorSessionActivationInput,
  makeConversationRuntimeService,
  type SessionConversation,
} from "../../harness/conversation/index.js";
import { declareCapabilities } from "../../harness/registry/index.js";
import type { SessionRuntimeAdmission } from "../../session/runtime/index.js";
import {
  echoRegistration,
  type EchoServices,
  FAKE_EXECUTOR_HOLD_MARKER,
  FAKE_EXECUTOR_QUESTION_MARKER,
  holdRun,
  quietEchoRegistration,
} from "../test-echo/index.js";

/**
 * Every fake runtime's name; the built `maia-node` executable must never
 * contain it (see `coordinator-mcp.integration.test.ts`).
 */
export const FAKE_EXECUTOR_RUNTIME_NAME = "maia_test_fake_executor";

/**
 * A prompt that carries this marker settles one second after it starts, the
 * way a vendor turn ends later from the vendor's own output.
 */
export const FAKE_EXECUTOR_SLOW_MARKER = "[settle after a second]";

/**
 * A prompt that carries this marker asks for a command approval, the way a
 * vendor turn does, and ends once a person answers it.
 */
export const FAKE_EXECUTOR_APPROVAL_MARKER = "[ask for approval]";

/**
 * A prompt that carries this marker runs until its turn takes a native steer,
 * then answers with the prompt and the steer, the way a vendor turn takes a
 * steer while it works.
 */
export const FAKE_EXECUTOR_STEER_MARKER = "[settle on a steer]";

/** The text a fake executor answers a prompt with. */
export const fakeExecutorAnswer = (
  kind: ExecutorKind,
  prompt: string,
): string => `${kind} answered: ${prompt}`;

/** The vendors that raise approvals. */
type FakeVendor = VendorExecutorId;

/** Each fake vendor reports the oldest version its commands hold for, so a Session lists them. */
const FAKE_VERSIONS: Readonly<Record<FakeVendor, string>> = {
  [EXECUTOR_IDS.claudeCode]: CLAUDE_CODE_COMMANDS.from,
  [EXECUTOR_IDS.codex]: CODEX_COMMANDS.from,
};

type FakeSession = {
  readonly kind: FakeVendor;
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

const commandApprovalRun = (
  session: FakeSession,
  input: { readonly requestId: string; readonly turnId: string },
): ConversationPromptRun => ({
  interrupt: Effect.void,
  requestId: input.requestId,
  settled: session.services.approvals
    .ask({
      executor: session.kind,
      forSessionOffered: false,
      kind: "command",
      reason: "The fake executor needs the network.",
      sessionId: session.sessionId,
      summary: "curl https://example.com",
      turnId: input.turnId,
      workspaceId: session.workspaceId,
    })
    .pipe(
      Effect.map((outcome) => ({
        responseText: `${session.kind} was told: ${outcome.decision}`,
      })),
    ),
});

/** A turn that settles once it takes a steer, answering with the prompt and the steer. */
const steerableRun = (
  kind: FakeVendor,
  input: { readonly message: string; readonly requestId: string },
): Effect.Effect<ConversationPromptRun> =>
  Effect.map(Deferred.make<string>(), (steered) => ({
    interrupt: Deferred.succeed(steered, "").pipe(Effect.asVoid),
    requestId: input.requestId,
    settled: Effect.map(Deferred.await(steered), (steer) => ({
      responseText: `${fakeExecutorAnswer(kind, input.message)}\n${kind} was steered: ${steer}`,
    })),
    steer: (message) => Deferred.succeed(steered, message).pipe(Effect.asVoid),
  }));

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
  if (input.message.includes(FAKE_EXECUTOR_APPROVAL_MARKER))
    return Effect.succeed(commandApprovalRun(session, input));
  if (input.message.includes(FAKE_EXECUTOR_STEER_MARKER))
    return steerableRun(kind, input);
  return input.message.includes(FAKE_EXECUTOR_HOLD_MARKER)
    ? holdRun(input.requestId)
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
  executableVersion: FAKE_VERSIONS[session.kind],
  failure: Effect.never,
  prompt: (input) => promptRun(session, input),
});

/**
 * Launch credentials of the Sessions that opened a conversation, by Session:
 * the credential the Node wrote to the launch's file, as the two variables a
 * CLI reads, and `credentialFile`, the path `maia mcp --worker` reads.
 */
export type FakeLaunchCredentials = Map<
  string,
  Readonly<Record<string, string>>
>;

/** The launch's credential file and origin, as a CLI's two variables plus the file's path. */
const launchRecord = (launched: {
  readonly credentialFile: string;
  readonly origin: string;
}): Readonly<Record<string, string>> => ({
  credentialFile: launched.credentialFile,
  [SESSION_CREDENTIAL_VARIABLE]: readFileSync(
    launched.credentialFile,
    "utf8",
  ).trim(),
  [SESSION_NODE_ORIGIN_VARIABLE]: launched.origin,
});

type FakeRuntimeInput = {
  readonly admission: SessionRuntimeAdmission;
  readonly credentials?: FakeLaunchCredentials;
  readonly kind: FakeVendor;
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
          if (credentials !== undefined)
            credentials.set(
              activation.sessionId,
              launchRecord(
                yield* services.sessionCredential(activation.sessionId),
              ),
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
 * The Pi RPC executors, declared without a runtime: a test Node launches no
 * Pi process, so `runtime(id)` refuses a Session on one.
 */
const PI_RPC_DECLARATIONS = [EXECUTOR_IDS.maiaAgent, EXECUTOR_IDS.pi].map(
  (id) => ({
    capabilities: declareCapabilities({ interrupt: true, turnStart: true }),
    id,
  }),
);

/**
 * Codex CLI and Claude Code executors that stand in for the vendor processes:
 * the Node's own scheduler, admission and turn ledger run unchanged, while
 * each conversation answers at once, holds a marked prompt until an
 * interrupt, or raises a question and answers with the reply. With
 * `credentials`, the runtime stores each Session's launch credential for the
 * test to hand to a CLI. With `streams`, the echo executor reports its
 * items to them. Pass these runtimes to `runDesktopNodeWithExecutors`.
 */
export const fakeExecutorRuntimes =
  (
    credentials?: FakeLaunchCredentials,
    streams?: EchoServices["streams"],
  ): MakeExecutorRuntimes =>
  (admission, services) =>
    Effect.gen(function* () {
      const input = {
        admission,
        services,
        ...(credentials === undefined ? {} : { credentials }),
      };
      return [
        codexCliRegistration(
          yield* fakeRuntime({ ...input, kind: "codex-cli" }),
        ),
        claudeCodeRegistration(
          yield* fakeRuntime({ ...input, kind: "claude-code" }),
        ),
        yield* echoRegistration(admission, {
          approvals: services.approvals,
          ...(streams === undefined ? {} : { streams }),
        }),
        yield* quietEchoRegistration(admission),
        ...PI_RPC_DECLARATIONS,
      ];
    });

export const makeFakeExecutorRuntimes = fakeExecutorRuntimes();

export {
  FAKE_EXECUTOR_HOLD_MARKER,
  FAKE_EXECUTOR_QUESTION_MARKER,
} from "../test-echo/index.js";
