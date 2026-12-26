import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  approvalListResultSchema,
  projectListResultSchema,
  turnQueueListResultSchema,
  workspaceListResultSchema,
} from "@maiaos/protocol";
import { resolveCurrentLocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import { connectNodeApi } from "@maiaos/sdk/node";
import { Effect, Option, Schedule, Schema } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { expect } from "vitest";

import type { MakeExecutorRuntimes } from "../application/index.js";
import { claudeCodeRegistration } from "../harness/claude/index.js";
import { codexCliRegistration } from "../harness/codex/index.js";
import {
  type ExecutorSessionActivationInput,
  makeConversationRuntimeService,
  type WorkerApprovalAsk,
  type WorkerApprovals,
} from "../harness/conversation/index.js";
import type { SessionRuntimeAdmission } from "../session/runtime/index.js";

import {
  interactionTestProfile,
  runInteractionTestCli,
} from "./built-interaction.js";
import { builtNodeReader } from "./built-node-environment.js";
import { FAKE_EXECUTOR_RUNTIME_NAME } from "./executors/index.js";
import { setUpAsPerson } from "./fake-executor-node.js";

/**
 * What a person does with a Session across a Node stop and start: start it,
 * queue a message, answer its worker's request, and read the Node's ledger
 * the way an operator would. Tests of a restart share it.
 */

/** One call to the Node through the SDK with the operator's credential. */
export const call = <T>(run: (signal: AbortSignal) => Promise<T>) =>
  Effect.tryPromise({
    catch: (cause) => new Error("Cleanup fixture SDK call failed.", { cause }),
    try: run,
  });

type AskingExecutor = "claude-code" | "codex-cli";

/** The worker's one question, and the answer a person gives it. */
const asksWhichDatabase = (
  approvals: WorkerApprovals,
  executor: AskingExecutor,
  turn: Pick<WorkerApprovalAsk, "sessionId" | "turnId" | "workspaceId">,
) =>
  approvals
    .ask({
      ...turn,
      executor,
      forSessionOffered: false,
      kind: "question",
      reason: "The restart test worker needs a decision.",
      summary: "Which database?",
    })
    .pipe(
      Effect.map((outcome) => ({
        responseText: `${executor} was told: ${outcome.decision === "answer" ? outcome.answer : outcome.decision}`,
      })),
    );

const askingRuntime = (
  executor: AskingExecutor,
  admission: SessionRuntimeAdmission,
  approvals: WorkerApprovals,
) =>
  makeConversationRuntimeService<ExecutorSessionActivationInput>(
    {
      executableVersion: "0.0.0-restart-test",
      openConversation: ({ activation }) =>
        Effect.succeed({
          binding: {
            runtimeSessionId: `${executor}_thread_${activation.sessionId}`,
            runtimeThreadId: `${executor}_thread_${activation.sessionId}`,
          },
          failure: Effect.never,
          prompt: (input) =>
            Effect.succeed({
              interrupt: Effect.void,
              requestId: input.requestId,
              settled: asksWhichDatabase(approvals, executor, {
                sessionId: activation.sessionId,
                turnId: input.turnId,
                workspaceId: activation.workspaceId,
              }),
            }),
        }),
      runtimeName: FAKE_EXECUTOR_RUNTIME_NAME,
    },
    { admission, requestIdFor: (turnId) => `restart.${turnId}` },
  );

/**
 * A worker that asks the same question on every prompt it gets, the way a
 * resumed worker asks again for the action its note names.
 */
export const askingExecutors: MakeExecutorRuntimes = (admission, services) =>
  Effect.gen(function* () {
    return [
      codexCliRegistration(
        yield* askingRuntime("codex-cli", admission, services.approvals),
      ),
      claudeCodeRegistration(
        yield* askingRuntime("claude-code", admission, services.approvals),
      ),
    ];
  });

const createdSessions = Schema.Struct({
  items: Schema.Array(Schema.Struct({ sessionId: Schema.String })),
});

const cliEnvelope = Schema.Struct({
  result: Schema.Struct({ result: Schema.Unknown }),
});

const CLI_EVIDENCE_CHARACTERS = 3000;

/** What a failed CLI call explains itself with: its exit code, then what it printed on each stream. */
const cliFailure = (
  argv: readonly string[],
  output: { readonly stderr: string; readonly stdout: string },
): string =>
  `${argv.slice(0, 3).join(" ")} failed; stdout: ${output.stdout.slice(0, CLI_EVIDENCE_CHARACTERS)}; stderr: ${output.stderr.slice(0, CLI_EVIDENCE_CHARACTERS)}`;

/** The result of a CLI call that may print a request in full on stderr, as `approval list` does; `input` is what it reads on stdin. A call that fails names its streams. */
export const cliResultOf = (
  root: string,
  argv: readonly string[],
  input?: string,
): Effect.Effect<unknown, unknown, ChildProcessSpawner> =>
  Effect.map(runInteractionTestCli(root, argv, input), (output) => {
    expect(
      output.code,
      output.code === 0 ? argv.slice(0, 3).join(" ") : cliFailure(argv, output),
    ).toBe(0);
    return Schema.decodeUnknownSync(cliEnvelope)(JSON.parse(output.stdout))
      .result.result;
  });

/** Reads the Node's database the way an operator would, through a second connection that cannot write. */
export const readNodeDatabase = <TValue>(
  root: string,
  read: (database: DatabaseSync) => TValue,
): Effect.Effect<TValue> =>
  Effect.sync(() => {
    const reader = new DatabaseSync(
      join(
        resolveCurrentLocalNodeProfileLocation({
          profile: interactionTestProfile,
          runtimeRootOverride: root,
        }).runtimeDirectory,
        "maia.sqlite",
      ),
      builtNodeReader,
    );
    try {
      return read(reader);
    } finally {
      reader.close();
    }
  });

export const approvalEvents = (root: string, approvalId: string) =>
  readNodeDatabase(root, (database) =>
    Schema.decodeUnknownSync(
      Schema.Array(Schema.Struct({ eventType: Schema.String })),
    )(
      database
        .prepare(
          `SELECT event_type AS eventType FROM domain_events
           WHERE aggregate_type = 'approval' AND aggregate_id = ?
           ORDER BY aggregate_sequence`,
        )
        .all(approvalId),
    ).map(({ eventType }) => eventType),
  );

/** The turns a start continued after a Node stop cut them, how each ended and what its worker answered. */
export const resumeTurns = (root: string) =>
  readNodeDatabase(root, (database) =>
    Schema.decodeUnknownSync(
      Schema.Array(
        Schema.Struct({
          responseText: Schema.NullOr(Schema.String),
          state: Schema.String,
        }),
      ),
    )(
      database
        .prepare(
          `SELECT response_text AS responseText, state FROM session_turns
           WHERE turn_id IN (SELECT turn_id FROM session_turn_resumes)
           ORDER BY sequence`,
        )
        .all(),
    ),
  );

/**
 * The turns of the Node's one Session in order: the message, how each ended,
 * what the worker answered, and the note and count of each continuation after
 * a Node stop.
 */
export const sessionTurns = (root: string) =>
  readNodeDatabase(root, (database) =>
    Schema.decodeUnknownSync(
      Schema.Array(
        Schema.Struct({
          commandId: Schema.String,
          note: Schema.NullOr(Schema.String),
          responseText: Schema.NullOr(Schema.String),
          resumes: Schema.Number,
          sessionId: Schema.String,
          state: Schema.String,
          text: Schema.String,
          turnId: Schema.String,
        }),
      ),
    )(
      database
        .prepare(
          `SELECT command_id AS commandId, resume_text AS note, response_text AS responseText,
                  (SELECT count(*) FROM session_turn_resumes AS resumes
                   WHERE resumes.turn_id = turns.turn_id) AS resumes,
                  session_id AS sessionId, state, input_text AS text, turn_id AS turnId
           FROM session_turns AS turns ORDER BY sequence`,
        )
        .all(),
    ),
  );

/** The number of receipts the Node holds for a method, such as `approval.request` or `approval.respond`. */
export const receiptCount = (root: string, method: string) =>
  readNodeDatabase(
    root,
    (database) =>
      Schema.decodeUnknownSync(Schema.Struct({ total: Schema.Number }))(
        database
          .prepare(
            "SELECT count(*) AS total FROM command_receipts WHERE method = ?",
          )
          .get(method),
      ).total,
  );

/** `session turn queue` as a person reads it: the turn that runs and the messages that wait behind it. */
export const turnQueue = (root: string, sessionId: string) =>
  Effect.map(
    cliResultOf(root, ["session", "turn", "queue", sessionId]),
    (result) => {
      const parsed = turnQueueListResultSchema.parse(result);
      return {
        active: parsed.activeTurn?.id,
        queued: parsed.queue.map(({ id }) => id),
      };
    },
  );

/** Every request the Node ever held, open or closed. */
export const allApprovalIds = (root: string) =>
  readNodeDatabase(root, (database) =>
    Schema.decodeUnknownSync(
      Schema.Array(Schema.Struct({ approvalId: Schema.String })),
    )(
      database
        .prepare(
          "SELECT approval_id AS approvalId FROM session_approvals ORDER BY created_at, approval_id",
        )
        .all(),
    ).map(({ approvalId }) => approvalId),
  );

/** Lists a Session's open requests as a person; the call also prints each in full on stderr. */
export const openRequests = (root: string, sessionId: string) =>
  Effect.map(
    cliResultOf(root, ["session", "approval", "list", "--session", sessionId]),
    (result) => approvalListResultSchema.parse(result).items,
  );

/**
 * The first open request of a Session within 30 seconds, or none: a wait that
 * runs out is a fact for the assertion, not a failure of the test.
 */
export const nextOpenRequest = (root: string, sessionId: string) =>
  openRequests(root, sessionId).pipe(
    Effect.flatMap(([first]) =>
      first === undefined
        ? Effect.fail("none open yet")
        : Effect.succeed(first),
    ),
    Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 60 }),
    Effect.option,
    Effect.map(Option.getOrUndefined),
  );

const sessionShown = Schema.Struct({
  session: Schema.Struct({ revision: Schema.String }),
});

/** A person's second message to a Session that is busy: it queues behind the turn that runs. */
export const queueMessage = (root: string, sessionId: string, text: string) =>
  Effect.gen(function* () {
    const { session } = Schema.decodeUnknownSync(sessionShown)(
      yield* cliResultOf(root, ["session", "show", sessionId]),
    );
    return yield* cliResultOf(
      root,
      [
        "session",
        "turn",
        "send",
        "--session",
        sessionId,
        "--prompt-stdin",
        "--expected-revision",
        session.revision,
        "--command-id",
        "command_queued_behind",
      ],
      text,
    );
  });

/** What a person does first on a started Node: add the repository and two accounts, and name the Workspace that results. */
export const setUpWorkspace = (root: string) =>
  Effect.gen(function* () {
    yield* setUpAsPerson(root, 4);
    const [project] = projectListResultSchema.parse(
      yield* cliResultOf(root, ["project", "list"]),
    ).items;
    const [workspace] = workspaceListResultSchema.parse(
      yield* cliResultOf(root, [
        "workspace",
        "list",
        "--project",
        project?.id ?? "",
      ]),
    ).items;
    return workspace?.id ?? "";
  });

/** Starts a Session on `harness` in the Workspace with its first message. */
export const startSessionOn =
  (harness: AskingExecutor) =>
  (root: string, workspaceId: string, text: string) =>
    Effect.gen(function* () {
      const [created] = Schema.decodeUnknownSync(createdSessions)(
        yield* cliResultOf(root, [
          "session",
          "create",
          "--workspace",
          workspaceId,
          "--harness",
          harness,
          "--text",
          text,
        ]),
      ).items;
      return created?.sessionId ?? "";
    });

/** Starts a Session on Codex in the Workspace with its first message. */
export const startSession = startSessionOn("codex-cli");

/** What a person does first on a started Node: set up, start a Session whose worker asks, and wait for the request. */
export const startAskingSession = (root: string) =>
  Effect.gen(function* () {
    const sessionId = yield* setUpWorkspace(root).pipe(
      Effect.flatMap((workspaceId) =>
        startSession(root, workspaceId, "Pick a database."),
      ),
    );
    const [asked] = yield* openRequests(root, sessionId).pipe(
      Effect.flatMap((items) =>
        items.length === 0
          ? Effect.fail("not asked yet")
          : Effect.succeed(items),
      ),
      Effect.eventually,
    );
    return { asked, sessionId };
  });

/**
 * A person's answer as Desktop sends it, through the SDK with the operator's
 * credential: the CLI asks a person at a terminal, which a test has none of.
 * Each request gets its own command, so a person can answer two.
 */
export const answerAsPerson = (
  root: string,
  asked: { readonly approvalId: string; readonly requestDigest: string },
  answer: string,
) =>
  call(async (signal) => {
    const commandId = `command_answer_${asked.approvalId}`;
    const { client } = await connectNodeApi({
      profile: interactionTestProfile,
      runtimeRootOverride: root,
      signal,
    });
    return client.respondToApproval(
      {
        answer,
        approvalId: asked.approvalId,
        commandId,
        decision: "answer",
        requestDigest: asked.requestDigest,
      },
      { messageId: `message_${commandId}`, signal },
    );
  });
