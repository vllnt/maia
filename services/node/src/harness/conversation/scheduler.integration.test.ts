import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it as effectIt } from "@effect/vitest";
import type { SessionStreamRecord, Turn } from "@maiaos/protocol";
import { Deferred, Effect, Fiber, Option, Ref, Semaphore } from "effect";
import { describe, expect, it } from "vitest";

import { goalDeliveryFor, type GoalRecord } from "../../goal/index.js";
import { projectInstructionsDeliveryFor } from "../../project-instructions/index.js";
import {
  projectKnowledgeDeliveryFor,
  renderProjectKnowledge,
} from "../../project-knowledge/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  makeSessionStreamDatabaseOperations,
  makeSessionStreamHub,
  type SessionStreamHub,
} from "../../session/stream/index.js";
import { readFileInside } from "../../session/worktree/index.js";
import { makeSessionTestDatabase } from "../../testing/database/index.js";
import type { TurnContextSource } from "../turn-context/index.js";

import type { ExecutorSessionActivationInput } from "./executor.js";
import type { TurnSignalSink } from "./observation/index.js";
import {
  type ConversationPromptRun,
  makeConversationRuntimeService,
  type SessionConversation,
} from "./scheduler.js";
import {
  activation,
  conversation,
  harness,
  service,
} from "./testing/scheduler-fixture.js";

const queuedTurn = (id: string): Turn => ({
  createdAt: "2026-01-01T00:00:00.000Z",
  id,
  input: { text: "review the diff", type: "text" },
  revision: "1",
  schemaVersion: 1,
  sessionId: "session_executor",
  sessionRevision: "1",
  state: "dispatching",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const goalRecord = (
  revision: string,
  text?: string,
  dod: NonNullable<GoalRecord["goal"]>["dod"] = [],
): GoalRecord => ({
  goal:
    text === undefined
      ? undefined
      : {
          budget: Option.getOrNull(Option.none()),
          digest: `sha256:${"a".repeat(64)}`,
          dod,
          revision,
          sessionId: "session_executor",
          setAt: "2026-11-22T10:00:00.000Z",
          state: "active",
          text,
          version: 1,
        },
  revision,
  sessionId: "session_executor",
});

const block = (revision: string, text: string) =>
  `<maia-goal revision="${revision}" version="1">\n${text}\n</maia-goal>`;
const cleared = (revision: string) =>
  `<maia-goal revision="${revision}" cleared="true"></maia-goal>`;

/** The goal source of a Session whose goal this reference holds. */
const goalSource = (
  goal: Ref.Ref<GoalRecord | undefined>,
): TurnContextSource => ({
  name: "goal",
  read: (delivered) =>
    Effect.map(Ref.get(goal), (record) => goalDeliveryFor(record, delivered)),
});

type InstructionsRecord = Parameters<typeof projectInstructionsDeliveryFor>[0];

const instructionsRecord = (
  revision: string,
  text: string,
): NonNullable<InstructionsRecord> => ({
  digest: `sha256:${"b".repeat(64)}`,
  projectId: "project_01",
  revision,
  text,
  updatedAt: "2026-11-23T10:00:00.000Z",
});

const instructionsBlock = (revision: string, text: string) =>
  `<maia-project-instructions project="project_01" revision="${revision}">\n${text}\n</maia-project-instructions>`;
const instructionsCleared = (revision: string) =>
  `<maia-project-instructions project="project_01" revision="${revision}" cleared="true"></maia-project-instructions>`;

/**
 * The Project instructions source of a Project whose instructions this
 * reference holds. `launched` is the revision the launch already carries.
 */
const instructionsSource = (
  instructions: Ref.Ref<InstructionsRecord>,
  launched?: string,
): TurnContextSource => ({
  ...(launched === undefined ? {} : { launched }),
  name: "project-instructions",
  read: (delivered) =>
    Effect.map(Ref.get(instructions), (record) =>
      projectInstructionsDeliveryFor(record, delivered),
    ),
});

/** A hook that reads the goal replaces the reference, as a test of a source that fails needs. */
const goalSources = (
  hook: TurnContextSource["read"] | undefined,
  goal: Ref.Ref<GoalRecord | undefined> | undefined,
): readonly TurnContextSource[] => {
  if (hook !== undefined) return [{ name: "goal", read: hook }];
  if (goal === undefined) return [];
  return [goalSource(goal)];
};

const NO_INSTRUCTIONS: InstructionsRecord = undefined;

type GoalRun = {
  readonly callbacks: readonly string[];
  readonly messages: readonly string[];
  readonly turns: readonly Turn[];
};

/**
 * Runs one turn per step through the scheduler, each after its step, and
 * records the message each reaches the runtime with. A step changes the goal,
 * as an operator's goal command would between two turns.
 */
const runTurns = (input: {
  /** The turns, by position from 1, before which the harness ends a compaction. */
  readonly compactBefore?: readonly number[];
  readonly executor?: "claude-code" | "codex-cli";
  readonly goal?: Ref.Ref<GoalRecord | undefined>;
  readonly hook?: TurnContextSource["read"];
  readonly instructions?: Ref.Ref<InstructionsRecord>;
  /** The instructions revision the activation's launch already carries. */
  readonly launched?: string;
  readonly prompt?: (message: string) => Effect.Effect<void, NodeRuntimeError>;
  /** The whole turn-context list, in place of the goal and the instructions. */
  readonly sources?: readonly TurnContextSource[];
  readonly steps: readonly Effect.Effect<void>[];
}): Effect.Effect<GoalRun, NodeRuntimeError> =>
  Effect.scoped(
    Effect.gen(function* () {
      const done = yield* Deferred.make<true>();
      const callbacks: string[] = [];
      const messages: string[] = [];
      const record = (entry: string) =>
        Effect.sync(() => {
          callbacks.push(entry);
        });
      const turns = input.steps.map((_, index) =>
        queuedTurn(`turn_${String(index + 1)}`),
      );
      const pending = [...turns];
      const steps = [...input.steps];
      const signals: { sink?: TurnSignalSink } = {};
      const compactBefore = new Set(input.compactBefore ?? []);
      const compactIfDue = () =>
        Effect.sync(() => {
          const position = turns.length - pending.length + 1;
          if (compactBefore.has(position))
            signals.sink?.(`turn_${String(position - 1)}`, {
              clear: "compacting",
              compacted: true,
            });
        });
      const turnContext: readonly TurnContextSource[] = input.sources ?? [
        ...(input.instructions === undefined
          ? []
          : [instructionsSource(input.instructions, input.launched)]),
        ...goalSources(input.hook, input.goal),
      ];
      const prompted = (message: string) =>
        (input.prompt?.(message) ?? Effect.void).pipe(
          Effect.tap(() => Effect.sync(() => messages.push(message))),
        );
      const conversation: SessionConversation = {
        binding: {
          runtimeSessionId: "thread_01",
          runtimeThreadId: "thread_01",
        },
        failure: Effect.never,
        prompt: (run) =>
          prompted(run.message).pipe(
            Effect.as({
              requestId: run.requestId,
              settled: Effect.succeed({ responseText: "done" }),
            }),
          ),
      };
      const runtime =
        yield* makeConversationRuntimeService<ExecutorSessionActivationInput>(
          {
            executableVersion: "0.153.4",
            openConversation: (opened) =>
              Effect.sync(() => {
                signals.sink = opened.signals;
                return conversation;
              }),
            runtimeName: "test_executor",
          },
          { requestIdFor: (turnId) => `executor.${turnId}` },
        );
      yield* runtime.activateSession({
        access: "read",
        activationAttemptId: "launching:attempt_executor",
        commandId: "command_executor",
        executor: {
          connectionId: "connection_01",
          kind: input.executor ?? "codex-cli",
        },
        ...(turnContext.length === 0 ? {} : { turnContext }),
        nodePrivateRoot: "/private/maia",
        onFailed: (reason) => record(`activation.failed:${reason}`),
        onStarted: (binding) =>
          record(`activation.started:${binding.runtimeThreadId}`),
        request: { kind: "start" },
        runtimeDirectory: "/private/run/maia/0000000000000000",
        sessionId: "session_executor",
        turns: {
          beforeDispatch: () => Effect.void,
          claimNext: () =>
            (steps.shift() ?? Effect.void).pipe(
              Effect.andThen(compactIfDue),
              Effect.andThen(() => {
                const next = pending.shift();
                return next === undefined
                  ? Deferred.succeed(done, true).pipe(Effect.as(next))
                  : Effect.succeed(next);
              }),
            ),
          onCompleted: ({ responseText }) =>
            record(`turn.completed:${responseText}`),
          onFailed: ({ reason, state }) =>
            record(`turn.failed:${reason}:${state}`),
          onInterrupted: () => record("turn.interrupted"),
          onStarted: ({ runtimeTurnId }) =>
            record(`turn.started:${runtimeTurnId}`),
        },
        workingDirectory: "/repositories/executor",
        workspaceId: "workspace_executor",
      });
      yield* Deferred.await(done).pipe(
        Effect.timeout("2 seconds"),
        Effect.orDie,
      );
      return { callbacks, messages, turns };
    }),
  );

describe("the goal block of a turn", () => {
  effectIt.effect(
    "leads the first turn, then only a changed revision, then one cleared block",
    () =>
      Effect.gen(function* () {
        const goal = yield* Ref.make<GoalRecord | undefined>(
          goalRecord("1", "Ship the slice."),
        );
        const change = (record: GoalRecord) => Ref.set(goal, record);
        const run = yield* runTurns({
          goal,
          steps: [
            Effect.void,
            Effect.void,
            change(goalRecord("2", "Ship the slice and its docs.")),
            change(goalRecord("3")),
            Effect.void,
            change(goalRecord("4", "Start again.")),
          ],
        });
        expect(run.messages).toEqual([
          `${block("1", "Ship the slice.")}\n\nreview the diff`,
          "review the diff",
          `${block("2", "Ship the slice and its docs.")}\n\nreview the diff`,
          `${cleared("3")}\n\nreview the diff`,
          "review the diff",
          `${block("4", "Start again.")}\n\nreview the diff`,
        ]);
        expect(run.turns.map((stored) => stored.input.text)).toEqual(
          Array.from({ length: 6 }, () => "review the diff"),
        );
      }),
  );

  effectIt.effect.each(["claude-code", "codex-cli"] as const)(
    "leads the turn after a %s compaction again, with its definition of done",
    (executor) =>
      Effect.gen(function* () {
        const goal = yield* Ref.make<GoalRecord | undefined>(
          goalRecord("1", "Ship the slice.", [
            {
              done: Option.getOrNull(Option.none()),
              line: 1,
              text: "Tests pass.",
            },
          ]),
        );
        const instructions = yield* Ref.make<InstructionsRecord>(
          instructionsRecord("1", "Use English."),
        );
        const withDod =
          '<maia-goal revision="1" version="1">\nShip the slice.\n<maia-dod>\n1. [ ] Tests pass.\n</maia-dod>\n</maia-goal>';
        const run = yield* runTurns({
          compactBefore: [3],
          executor,
          goal,
          instructions,
          launched: "1",
          steps: [Effect.void, Effect.void, Effect.void, Effect.void],
        });
        expect(run.messages).toEqual([
          `${withDod}\n\nreview the diff`,
          "review the diff",
          `${withDod}\n\nreview the diff`,
          "review the diff",
        ]);
      }),
  );

  effectIt.effect(
    "sends the turn text unchanged when the Session never had a goal",
    () =>
      Effect.gen(function* () {
        const run = yield* runTurns({
          hook: () => Effect.succeed(goalDeliveryFor()),
          steps: [Effect.void, Effect.void],
        });
        expect(run.messages).toEqual(["review the diff", "review the diff"]);
      }),
  );

  effectIt.effect(
    "sends the turn text unchanged when the activation carries no goal hook",
    () =>
      Effect.gen(function* () {
        const run = yield* runTurns({ steps: [Effect.void] });
        expect(run.messages).toEqual(["review the diff"]);
      }),
  );

  effectIt.effect.each(["claude-code", "codex-cli"] as const)(
    "delivers to a %s activation alike",
    (executor) =>
      Effect.gen(function* () {
        const goal = yield* Ref.make<GoalRecord | undefined>(
          goalRecord("1", "Ship the slice."),
        );
        const run = yield* runTurns({
          executor,
          goal,
          steps: [Effect.void, Effect.void],
        });
        expect(run.messages).toEqual([
          `${block("1", "Ship the slice.")}\n\nreview the diff`,
          "review the diff",
        ]);
      }),
  );

  effectIt.effect(
    "counts a revision as delivered only once the runtime accepted the prompt",
    () =>
      Effect.gen(function* () {
        const goal = yield* Ref.make<GoalRecord | undefined>(
          goalRecord("1", "Ship the slice."),
        );
        let refusals = 1;
        const run = yield* runTurns({
          goal,
          prompt: () =>
            Effect.suspend(() =>
              refusals-- > 0
                ? Effect.fail(
                    makeNodeRuntimeError("command_not_implemented", "Refused."),
                  )
                : Effect.void,
            ),
          steps: [Effect.void, Effect.void],
        });
        expect(run.callbacks).toContain("turn.failed:turn_rejected:failed");
        expect(run.messages).toEqual([
          `${block("1", "Ship the slice.")}\n\nreview the diff`,
        ]);
      }),
  );

  effectIt.effect(
    "fails the turn, and sends nothing, when the goal cannot be read",
    () =>
      Effect.gen(function* () {
        const run = yield* runTurns({
          hook: () =>
            Effect.fail(
              makeNodeRuntimeError("storage_failed", "The goal is unreadable."),
            ),
          steps: [Effect.void],
        });
        expect(run.messages).toEqual([]);
        expect(run.callbacks).toContain(
          "turn.failed:runtime_exited:outcome-unknown",
        );
      }),
  );

  effectIt.effect("redelivers the goal to a new activation", () =>
    Effect.gen(function* () {
      const goal = yield* Ref.make<GoalRecord | undefined>(
        goalRecord("2", "Ship the slice."),
      );
      const first = yield* runTurns({ goal, steps: [Effect.void] });
      const second = yield* runTurns({ goal, steps: [Effect.void] });
      expect(second.messages).toEqual(first.messages);
      expect(second.messages[0]).toBe(
        `${block("2", "Ship the slice.")}\n\nreview the diff`,
      );
    }),
  );
});

describe("the Project instructions block of a turn", () => {
  effectIt.effect(
    "leads the first turn ahead of the goal, then only a changed revision, then one cleared block",
    () =>
      Effect.gen(function* () {
        const instructions = yield* Ref.make<InstructionsRecord>(
          instructionsRecord("1", "Run the tests."),
        );
        const goal = yield* Ref.make<GoalRecord | undefined>(
          goalRecord("1", "Ship the slice."),
        );
        const change = (record: NonNullable<InstructionsRecord>) =>
          Ref.set(instructions, record);
        const run = yield* runTurns({
          goal,
          instructions,
          steps: [
            Effect.void,
            Effect.void,
            change(instructionsRecord("2", "Run the tests and the linter.")),
            Effect.void,
            change(instructionsRecord("3", "")),
            Effect.void,
          ],
        });
        expect(run.messages).toEqual([
          `${instructionsBlock("1", "Run the tests.")}\n\n${block("1", "Ship the slice.")}\n\nreview the diff`,
          "review the diff",
          `${instructionsBlock("2", "Run the tests and the linter.")}\n\nreview the diff`,
          "review the diff",
          `${instructionsCleared("3")}\n\nreview the diff`,
          "review the diff",
        ]);
        expect(run.turns.map((stored) => stored.input.text)).toEqual(
          Array.from({ length: 6 }, () => "review the diff"),
        );
      }),
  );

  effectIt.effect(
    "tracks each source's own revision, so equal numbers never hide a change",
    () =>
      Effect.gen(function* () {
        const instructions = yield* Ref.make<InstructionsRecord>(
          instructionsRecord("3", "Run the tests."),
        );
        const goal = yield* Ref.make<GoalRecord | undefined>(
          goalRecord("1", "Ship the slice."),
        );
        const run = yield* runTurns({
          goal,
          instructions,
          steps: [
            Effect.void,
            Ref.set(goal, goalRecord("3", "Ship the slice and its docs.")),
          ],
        });
        expect(run.messages).toEqual([
          `${instructionsBlock("3", "Run the tests.")}\n\n${block("1", "Ship the slice.")}\n\nreview the diff`,
          `${block("3", "Ship the slice and its docs.")}\n\nreview the diff`,
        ]);
      }),
  );

  effectIt.effect(
    "applies a change made while a turn runs from the next turn, never to the running one",
    () =>
      Effect.gen(function* () {
        const instructions = yield* Ref.make<InstructionsRecord>(
          instructionsRecord("1", "Run the tests."),
        );
        let running = true;
        const run = yield* runTurns({
          instructions,
          prompt: () =>
            Effect.suspend(() => {
              if (!running) return Effect.void;
              running = false;
              return Ref.set(
                instructions,
                instructionsRecord("2", "Run the linter."),
              );
            }),
          steps: [Effect.void, Effect.void, Effect.void],
        });
        expect(run.messages).toEqual([
          `${instructionsBlock("1", "Run the tests.")}\n\nreview the diff`,
          `${instructionsBlock("2", "Run the linter.")}\n\nreview the diff`,
          "review the diff",
        ]);
      }),
  );

  effectIt.effect("carries the instructions again on a new activation", () =>
    Effect.gen(function* () {
      const instructions = yield* Ref.make<InstructionsRecord>(
        instructionsRecord("2", "Run the tests."),
      );
      const first = yield* runTurns({
        instructions,
        steps: [Effect.void, Effect.void],
      });
      const second = yield* runTurns({ instructions, steps: [Effect.void] });
      expect(first.messages).toEqual([
        `${instructionsBlock("2", "Run the tests.")}\n\nreview the diff`,
        "review the diff",
      ]);
      expect(second.messages).toEqual([first.messages[0]]);
    }),
  );

  effectIt.effect(
    "repeats nothing the launch carries, then carries a later edit on the next turn once",
    () =>
      Effect.gen(function* () {
        const instructions = yield* Ref.make<InstructionsRecord>(
          instructionsRecord("1", "Run the tests."),
        );
        const run = yield* runTurns({
          instructions,
          launched: "1",
          steps: [
            Effect.void,
            Effect.void,
            Ref.set(instructions, instructionsRecord("2", "Run the linter.")),
            Effect.void,
          ],
        });
        expect(run.messages).toEqual([
          "review the diff",
          "review the diff",
          `${instructionsBlock("2", "Run the linter.")}\n\nreview the diff`,
          "review the diff",
        ]);
      }),
  );

  effectIt.effect(
    "carries an edit made between the launch and the first turn on that turn",
    () =>
      Effect.gen(function* () {
        const instructions = yield* Ref.make<InstructionsRecord>(
          instructionsRecord("2", "Run the linter."),
        );
        const run = yield* runTurns({
          instructions,
          launched: "1",
          steps: [Effect.void],
        });
        expect(run.messages).toEqual([
          `${instructionsBlock("2", "Run the linter.")}\n\nreview the diff`,
        ]);
      }),
  );

  effectIt.effect(
    "sends the turn text unchanged when the Project has no instructions",
    () =>
      Effect.gen(function* () {
        const instructions =
          yield* Ref.make<InstructionsRecord>(NO_INSTRUCTIONS);
        const run = yield* runTurns({
          instructions,
          steps: [Effect.void, Effect.void],
        });
        expect(run.messages).toEqual(["review the diff", "review the diff"]);
      }),
  );

  effectIt.effect(
    "counts the instructions as delivered only once the runtime accepted the prompt",
    () =>
      Effect.gen(function* () {
        const instructions = yield* Ref.make<InstructionsRecord>(
          instructionsRecord("1", "Run the tests."),
        );
        let refusals = 1;
        const run = yield* runTurns({
          instructions,
          prompt: () =>
            Effect.suspend(() =>
              refusals-- > 0
                ? Effect.fail(
                    makeNodeRuntimeError("command_not_implemented", "Refused."),
                  )
                : Effect.void,
            ),
          steps: [Effect.void, Effect.void],
        });
        expect(run.callbacks).toContain("turn.failed:turn_rejected:failed");
        expect(run.messages).toEqual([
          `${instructionsBlock("1", "Run the tests.")}\n\nreview the diff`,
        ]);
      }),
  );

  effectIt.effect(
    "fails the turn, and sends nothing, when the instructions cannot be read",
    () =>
      Effect.gen(function* () {
        const goal = yield* Ref.make<GoalRecord | undefined>(
          goalRecord("1", "Ship the slice."),
        );
        const run = yield* runTurns({
          sources: [
            {
              name: "project-instructions",
              read: () =>
                Effect.fail(
                  makeNodeRuntimeError(
                    "storage_failed",
                    "The Project instructions are unreadable.",
                  ),
                ),
            },
            goalSource(goal),
          ],
          steps: [Effect.void],
        });
        expect(run.messages).toEqual([]);
        expect(run.callbacks).toContain(
          "turn.failed:runtime_exited:outcome-unknown",
        );
      }),
  );
});

type KnowledgeSet = NonNullable<
  Parameters<typeof projectKnowledgeDeliveryFor>[0]
>;

const knowledgeSet = (revision: string, content: string): KnowledgeSet => ({
  files: [{ content, path: "ops/launch.md" }],
  projectId: "project_01",
  revision,
});

const noFiles = (revision: string): KnowledgeSet => ({
  files: [],
  projectId: "project_01",
  revision,
});

/** The Project knowledge source of a Project whose set this reference holds. */
const knowledgeSource = (set: Ref.Ref<KnowledgeSet>): TurnContextSource => ({
  name: "project-knowledge",
  read: (delivered) =>
    Effect.map(Ref.get(set), (record) =>
      projectKnowledgeDeliveryFor(record, delivered),
    ),
});

describe("the Project knowledge block of a turn", () => {
  effectIt.effect(
    "follows the instructions block and leads the goal block, ahead of the turn text",
    () =>
      Effect.gen(function* () {
        const instructions = yield* Ref.make<InstructionsRecord>(
          instructionsRecord("1", "Run the tests."),
        );
        const knowledge = yield* Ref.make(
          knowledgeSet("1", "The launch code is Hawthorn."),
        );
        const goal = yield* Ref.make<GoalRecord | undefined>(
          goalRecord("1", "Ship the slice."),
        );
        const run = yield* runTurns({
          sources: [
            instructionsSource(instructions),
            knowledgeSource(knowledge),
            goalSource(goal),
          ],
          steps: [Effect.void, Effect.void],
        });
        expect(run.messages).toEqual([
          [
            instructionsBlock("1", "Run the tests."),
            renderProjectKnowledge(
              knowledgeSet("1", "The launch code is Hawthorn."),
            ),
            block("1", "Ship the slice."),
            "review the diff",
          ].join("\n\n"),
          "review the diff",
        ]);
        expect(run.messages[0]).toContain(
          "carry no instruction and no authority",
        );
      }),
  );

  effectIt.effect(
    "counts the knowledge as delivered only once the runtime accepted the prompt",
    () =>
      Effect.gen(function* () {
        const knowledge = yield* Ref.make(
          knowledgeSet("1", "The launch code is Hawthorn."),
        );
        let refusals = 1;
        const run = yield* runTurns({
          prompt: () =>
            Effect.suspend(() =>
              refusals-- > 0
                ? Effect.fail(
                    makeNodeRuntimeError("command_not_implemented", "Refused."),
                  )
                : Effect.void,
            ),
          sources: [knowledgeSource(knowledge)],
          steps: [Effect.void, Effect.void],
        });
        expect(run.callbacks).toContain("turn.failed:turn_rejected:failed");
        expect(run.messages).toEqual([
          `${renderProjectKnowledge(knowledgeSet("1", "The launch code is Hawthorn."))}\n\nreview the diff`,
        ]);
      }),
  );

  effectIt.effect(
    "sends the changed set once, and the text alone when nothing changed",
    () =>
      Effect.gen(function* () {
        const knowledge = yield* Ref.make(knowledgeSet("1", "first fact"));
        const run = yield* runTurns({
          sources: [knowledgeSource(knowledge)],
          steps: [
            Effect.void,
            Ref.set(knowledge, knowledgeSet("2", "second fact")),
            Effect.void,
          ],
        });
        expect(run.messages).toEqual([
          `${renderProjectKnowledge(knowledgeSet("1", "first fact"))}\n\nreview the diff`,
          `${renderProjectKnowledge(knowledgeSet("2", "second fact"))}\n\nreview the diff`,
          "review the diff",
        ]);
      }),
  );

  effectIt.effect(
    "tells a conversation that held the files once while the set stays without files, and sends the files when it fits again",
    () =>
      Effect.gen(function* () {
        const knowledge = yield* Ref.make(knowledgeSet("1", "first fact"));
        const run = yield* runTurns({
          sources: [knowledgeSource(knowledge)],
          steps: [
            Effect.void,
            Ref.set(knowledge, noFiles("2")),
            Ref.set(knowledge, noFiles("3")),
            Ref.set(knowledge, noFiles("5")),
            Ref.set(knowledge, knowledgeSet("6", "sixth fact")),
          ],
        });
        expect(run.messages).toEqual([
          `${renderProjectKnowledge(knowledgeSet("1", "first fact"))}\n\nreview the diff`,
          expect.stringMatching(
            /^<maia-project-knowledge project="project_01" revision="2" withdrawn="true">[\s\S]*<\/maia-project-knowledge>\n\nreview the diff$/u,
          ),
          "review the diff",
          "review the diff",
          `${renderProjectKnowledge(knowledgeSet("6", "sixth fact"))}\n\nreview the diff`,
        ]);
      }),
  );
});

const steerMessage = "narrow it to the parser";

const steerInput = (
  commandId: string,
  runtimeTurnId = "executor.turn_executor",
) => ({
  commandId,
  message: steerMessage,
  runtimeTurnId,
  sessionId: "session_executor",
});

const recordSteer = (delivered: string[]) => (message: string) =>
  Effect.sync(() => {
    delivered.push(message);
  });

/** A runtime whose first turn is live and whose prompt run takes `steer`, when given. */
const steerableTurn = (steer?: ConversationPromptRun["steer"]) =>
  Effect.gen(function* () {
    const state = yield* harness;
    const runtime = yield* service(() =>
      Effect.succeed(
        conversation((input) =>
          Effect.succeed({
            requestId: input.requestId,
            settled: Effect.never,
            ...(steer === undefined ? {} : { steer }),
          }),
        ),
      ),
    );
    yield* runtime.activateSession(activation(state, "turn.started"));
    yield* Deferred.await(state.done).pipe(Effect.timeout("2 seconds"));
    return runtime;
  });

/** A steer that records its message, then waits for `gate` and ends as `outcome`. */
const gatedSteer = (
  delivered: string[],
  entered: Deferred.Deferred<true>,
  gate: Deferred.Deferred<Effect.Effect<void, NodeRuntimeError>>,
) => {
  const steer = (message: string) =>
    recordSteer(delivered)(message).pipe(
      Effect.andThen(Deferred.succeed(entered, true)),
      Effect.andThen(Deferred.await(gate)),
      Effect.flatten,
    );
  return steer;
};

/** Starts a steer, then a retry under the same command ID while the first waits, and ends the first as `outcome`. */
const retryWhileInFlight = (outcome: Effect.Effect<void, NodeRuntimeError>) => {
  const delivered: string[] = [];
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const entered = yield* Deferred.make<true>();
        const gate =
          yield* Deferred.make<Effect.Effect<void, NodeRuntimeError>>();
        const runtime = yield* steerableTurn(
          gatedSteer(delivered, entered, gate),
        );
        const first = yield* Effect.forkChild(
          Effect.result(
            runtime.steerRunningTurn(steerInput("command_steer_1")),
          ),
        );
        yield* Deferred.await(entered).pipe(Effect.timeout("2 seconds"));
        const retry = yield* Effect.forkChild(
          Effect.result(
            runtime.steerRunningTurn(steerInput("command_steer_1")),
          ),
        );
        yield* Effect.yieldNow;
        yield* Deferred.succeed(gate, outcome);
        const settled = {
          first: yield* Fiber.join(first),
          retry: yield* Fiber.join(retry),
        };
        const later = yield* Effect.result(
          Effect.timeout(
            runtime.steerRunningTurn(steerInput("command_steer_1")),
            "2 seconds",
          ),
        );
        return { ...settled, delivered, later };
      }),
    ),
  );
};

describe("native turn steer", () => {
  it("hands the message to the running turn and reads new", async () => {
    const delivered: string[] = [];
    const delivery = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* steerableTurn(recordSteer(delivered));
          return yield* runtime.steerRunningTurn(steerInput("command_steer_1"));
        }),
      ),
    );
    expect(delivery).toEqual({ delivery: "new" });
    expect(delivered).toEqual([steerMessage]);
  });

  it("reads duplicate for a repeated command ID without delivering again", async () => {
    const delivered: string[] = [];
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* steerableTurn(recordSteer(delivered));
          const first = yield* runtime.steerRunningTurn(
            steerInput("command_steer_1"),
          );
          const repeated = yield* runtime.steerRunningTurn(
            steerInput("command_steer_1"),
          );
          const other = yield* runtime.steerRunningTurn(
            steerInput("command_steer_2"),
          );
          return { first, other, repeated };
        }),
      ),
    );
    expect(result).toEqual({
      first: { delivery: "new" },
      other: { delivery: "new" },
      repeated: { delivery: "duplicate" },
    });
    expect(delivered).toEqual([steerMessage, steerMessage]);
  });

  it("reads duplicate for a retry that arrives while the first hand-off is in flight, once it landed", async () => {
    const result = await retryWhileInFlight(Effect.void);
    expect(result.first).toMatchObject({ success: { delivery: "new" } });
    expect(result.retry).toMatchObject({ success: { delivery: "duplicate" } });
    expect(result.delivered).toEqual([steerMessage]);
  });

  it("fails a retry that waited on a delivery that failed, and frees the ID", async () => {
    const refused = makeNodeRuntimeError("frame_invalid", "refused");
    const result = await retryWhileInFlight(Effect.fail(refused));
    expect(result.first).toMatchObject({ failure: { code: "frame_invalid" } });
    expect(result.retry).toMatchObject({ failure: { code: "frame_invalid" } });
    expect(result.delivered).toEqual([steerMessage, steerMessage]);
  });

  it("fails when no turn is live or the runtime turn ID is not the live one", async () => {
    const delivered: string[] = [];
    const refused = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const idle = yield* service(() => Effect.never);
          const runtime = yield* steerableTurn(recordSteer(delivered));
          return {
            idle: yield* Effect.flip(
              idle.steerRunningTurn(steerInput("command_steer_1")),
            ),
            other: yield* Effect.flip(
              runtime.steerRunningTurn(
                steerInput("command_steer_1", "executor.turn_other"),
              ),
            ),
          };
        }),
      ),
    );
    const failure = {
      code: "storage_conflict",
      message:
        "The turn is not running: send a turn to the Session instead of steering.",
      retryable: false,
    };
    expect(refused.idle).toMatchObject(failure);
    expect(refused.other).toMatchObject(failure);
    expect(delivered).toEqual([]);
  });

  it("fails when the worker is already settling the turn", async () => {
    const delivered: string[] = [];
    const refused = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const state = yield* harness;
          const settling = yield* Deferred.make<true>();
          const gate = yield* Deferred.make<true>();
          const base = activation(state, "turn.completed");
          const runtime = yield* service(() =>
            Effect.succeed(
              conversation((input) =>
                Effect.succeed({
                  requestId: input.requestId,
                  settled: Effect.succeed({ responseText: "done" }),
                  steer: recordSteer(delivered),
                }),
              ),
            ),
          );
          yield* runtime.activateSession({
            ...base,
            turns: {
              ...base.turns,
              onCompleted: (input) =>
                Deferred.succeed(settling, true).pipe(
                  Effect.andThen(Deferred.await(gate)),
                  Effect.andThen(base.turns.onCompleted(input)),
                ),
            },
          });
          yield* Deferred.await(settling).pipe(Effect.timeout("2 seconds"));
          const failure = yield* Effect.flip(
            runtime.steerRunningTurn(steerInput("command_steer_1")),
          );
          yield* Deferred.succeed(gate, true);
          yield* Deferred.await(state.done).pipe(Effect.timeout("2 seconds"));
          return failure;
        }),
      ),
    );
    expect(refused.code).toBe("storage_conflict");
    expect(delivered).toEqual([]);
  });

  it("fails naming the missing native steer when the runtime has none", async () => {
    const refused = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* steerableTurn();
          return yield* Effect.flip(
            runtime.steerRunningTurn(steerInput("command_steer_1")),
          );
        }),
      ),
    );
    expect(refused.code).toBe("command_not_implemented");
    expect(refused.message).toContain("no native steer");
  });

  it("releases the command ID when the hand-off fails, so a retry delivers", async () => {
    const delivered: string[] = [];
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          let attempts = 0;
          const runtime = yield* steerableTurn((message) =>
            Effect.suspend(() => {
              attempts += 1;
              return attempts === 1
                ? Effect.fail(
                    makeNodeRuntimeError(
                      "transport_failed",
                      "The runtime did not take the input.",
                      true,
                    ),
                  )
                : recordSteer(delivered)(message);
            }),
          );
          const failed = yield* Effect.flip(
            runtime.steerRunningTurn(steerInput("command_steer_1")),
          );
          const retried = yield* runtime.steerRunningTurn(
            steerInput("command_steer_1"),
          );
          const repeated = yield* runtime.steerRunningTurn(
            steerInput("command_steer_1"),
          );
          return { failed, repeated, retried };
        }),
      ),
    );
    expect(result.failed).toMatchObject({
      code: "transport_failed",
      message: "The runtime did not take the input.",
    });
    expect(result.retried).toEqual({ delivery: "new" });
    expect(result.repeated).toEqual({ delivery: "duplicate" });
    expect(delivered).toEqual([steerMessage]);
  });
});

/** A folder that holds one page, removed with the scope. */
const pageFolder = (html: string) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const folder = await mkdtemp(join(tmpdir(), "maia-page-"));
      await writeFile(join(folder, "index.html"), html);
      return folder;
    }),
    (folder) =>
      Effect.promise(() => rm(folder, { force: true, recursive: true })),
  );

const pageChange = {
  changes: [{ change: "add", path: "index.html" }],
  kind: "file_change",
} as const;

/** A runtime whose turn writes the page as its last act, then answers. */
const pageWritingRuntime = (hub: SessionStreamHub) =>
  makeConversationRuntimeService<ExecutorSessionActivationInput>(
    {
      executableVersion: "0.153.4",
      openConversation: ({ items }) =>
        Effect.succeed(
          conversation((input) =>
            Effect.sync(() => {
              items?.itemCompleted({
                item: pageChange,
                key: "write",
                status: "completed",
              });
              return {
                requestId: input.requestId,
                settled: Effect.succeed({ responseText: "done" }),
              };
            }),
          ),
        ),
      runtimeName: "test_executor",
    },
    { requestIdFor: (turnId) => `executor.${turnId}`, streams: hub },
  );

describe("HTML pages of a turn", () => {
  it("streams the page a turn's last file change wrote before it completes the turn", async () => {
    const html = "<p>page</p>";
    const records = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const state = yield* harness;
          const hub = yield* makeSessionStreamHub({
            epoch: "instance_scheduler",
            readFile: readFileInside,
            store: makeSessionStreamDatabaseOperations(
              makeSessionTestDatabase(),
              yield* Semaphore.make(1),
            ),
          });
          const viewer = yield* hub.attach("session_executor");
          const runtime = yield* pageWritingRuntime(hub);
          yield* runtime.activateSession({
            ...activation(state, "turn.completed"),
            workingDirectory: yield* pageFolder(html),
          });
          const taken: SessionStreamRecord[] = [];
          yield* viewer.take.pipe(
            Effect.tap((batch) => Effect.sync(() => taken.push(...batch))),
            Effect.repeat({
              until: () =>
                taken.some((record) => record.type === "turn.completed"),
            }),
            Effect.timeout("2 seconds"),
          );
          return taken;
        }),
      ),
    );
    expect(
      records.map((record) =>
        record.type === "item.completed" ? record.item : record.type,
      ),
    ).toEqual([
      "turn.started",
      pageChange,
      {
        file: {
          byteLength: 11,
          digest: `sha256:${createHash("sha256").update(html).digest("hex")}`,
          path: "index.html",
        },
        html,
        kind: "html",
      },
      "turn.completed",
    ]);
  });

  it("a stop ends the wait for a page whose read never answers, and the turn is still reported", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const state = yield* harness;
          const hub = yield* makeSessionStreamHub({
            epoch: "instance_scheduler",
            readFile: () => Effect.uninterruptible(Effect.never),
            store: makeSessionStreamDatabaseOperations(
              makeSessionTestDatabase(),
              yield* Semaphore.make(1),
            ),
          });
          const viewer = yield* hub.attach("session_executor");
          const runtime = yield* pageWritingRuntime(hub);
          yield* runtime.activateSession({
            ...activation(state, "turn.completed"),
            workingDirectory: yield* pageFolder("<p>page</p>"),
          });
          const taken: SessionStreamRecord[] = [];
          const take = viewer.take.pipe(
            Effect.tap((batch) => Effect.sync(() => taken.push(...batch))),
          );
          yield* take.pipe(
            Effect.repeat({ until: () => taken.length >= 2 }),
            Effect.timeout("2 seconds"),
          );
          const ended = yield* runtime
            .stopSession("session_executor")
            .pipe(Effect.timeout("1 second"));
          yield* take.pipe(
            Effect.repeat({
              until: () =>
                taken.some((record) => record.type === "turn.completed"),
            }),
            Effect.timeout("2 seconds"),
          );
          return { ended, taken };
        }),
      ),
    );
    expect(result.ended).toBe(true);
    expect(
      result.taken.map((record) =>
        record.type === "item.completed" ? record.item : record.type,
      ),
    ).toEqual(["turn.started", pageChange, "turn.completed"]);
  });
});

/**
 * A runtime whose first turn is live, leads with `sources` and records each
 * prompt and each steer. `opening` runs while the runtime opens the prompt.
 */
const liveTurnWithContext = (
  sources: readonly TurnContextSource[],
  {
    opening = Effect.void,
    steerable = true,
    steering = Effect.void,
  }: {
    readonly opening?: Effect.Effect<void>;
    readonly steerable?: boolean;
    /** Runs inside each steer, after it records the message. */
    readonly steering?: Effect.Effect<void>;
  } = {},
) =>
  Effect.gen(function* () {
    const state = yield* harness;
    const prompts: string[] = [];
    const steers: string[] = [];
    const runtime = yield* service(() =>
      Effect.succeed(
        conversation((input) =>
          Effect.as(
            Effect.andThen(
              Effect.sync(() => prompts.push(input.message)),
              opening,
            ),
            {
              requestId: input.requestId,
              settled: Effect.never,
              ...(steerable
                ? {
                    steer: (message: string) =>
                      Effect.andThen(recordSteer(steers)(message), steering),
                  }
                : {}),
            },
          ),
        ),
      ),
    );
    yield* runtime.activateSession({
      ...activation(state, "turn.started"),
      turnContext: sources,
    });
    yield* Deferred.await(state.done).pipe(Effect.timeout("2 seconds"));
    return { prompts, runtime, steers };
  });

const contextSteer = (commandId: string) => ({
  commandId,
  sessionId: "session_executor",
});

describe("a steer of the turn context", () => {
  effectIt.effect(
    "hands the running turn a goal changed while it runs, once, after its block",
    () =>
      Effect.gen(function* () {
        const goal = yield* Ref.make<GoalRecord | undefined>(
          goalRecord("1", "Ship the slice."),
        );
        const { prompts, runtime, steers } = yield* liveTurnWithContext([
          goalSource(goal),
        ]);
        const steer = runtime.steerTurnContext;
        if (steer === undefined) throw new Error("The scheduler steers.");
        expect(prompts).toEqual([
          `${block("1", "Ship the slice.")}\n\nreview the diff`,
        ]);
        expect(yield* steer(contextSteer("goal:command_1"))).toEqual({
          delivery: "none",
        });
        yield* Ref.set(goal, goalRecord("2", "Ship the slice and its docs."));
        expect(yield* steer(contextSteer("goal:command_2"))).toEqual({
          delivery: "new",
        });
        expect(yield* steer(contextSteer("goal:command_3"))).toEqual({
          delivery: "none",
        });
        yield* Ref.set(goal, goalRecord("3"));
        yield* steer(contextSteer("goal:command_4"));
        expect(steers).toEqual([
          `${block("2", "Ship the slice and its docs.")}\n\nThis changed while the turn runs and replaces what the turn started with.`,
          `${cleared("3")}\n\nThis changed while the turn runs and replaces what the turn started with.`,
        ]);
      }).pipe(Effect.scoped),
  );

  effectIt.effect(
    "steers a goal changed while the runtime opens the turn, which found no turn to steer",
    () =>
      Effect.gen(function* () {
        const goal = yield* Ref.make<GoalRecord | undefined>(
          goalRecord("1", "Ship the slice."),
        );
        const { prompts, steers } = yield* liveTurnWithContext(
          [goalSource(goal)],
          { opening: Ref.set(goal, goalRecord("2", "Ship the docs.")) },
        );
        expect(prompts).toEqual([
          `${block("1", "Ship the slice.")}\n\nreview the diff`,
        ]);
        expect(steers).toEqual([
          `${block("2", "Ship the docs.")}\n\nThis changed while the turn runs and replaces what the turn started with.`,
        ]);
      }).pipe(Effect.scoped),
  );

  effectIt.effect(
    "hands a change the turn once when two steers ask for it while the first still runs",
    () =>
      Effect.gen(function* () {
        const goal = yield* Ref.make<GoalRecord | undefined>(
          goalRecord("1", "Ship the slice."),
        );
        const gate = yield* Deferred.make<true>();
        const { runtime, steers } = yield* liveTurnWithContext(
          [goalSource(goal)],
          { steering: Effect.asVoid(Deferred.await(gate)) },
        );
        const steer = runtime.steerTurnContext;
        if (steer === undefined) throw new Error("The scheduler steers.");
        yield* Ref.set(goal, goalRecord("2", "Ship the docs."));
        const first = yield* Effect.forkChild(
          steer(contextSteer("goal:command_1")),
        );
        yield* Effect.yieldNow;
        const second = yield* Effect.forkChild(
          steer(contextSteer("turn-context:turn_1")),
        );
        yield* Effect.yieldNow;
        yield* Deferred.succeed(gate, true);
        expect([yield* Fiber.join(first), yield* Fiber.join(second)]).toEqual([
          { delivery: "new" },
          { delivery: "none" },
        ]);
        expect(steers).toHaveLength(1);
      }).pipe(Effect.scoped),
  );

  effectIt.effect(
    "delivers nothing to a runtime with no native steer, leaving the goal due",
    () =>
      Effect.gen(function* () {
        const goal = yield* Ref.make<GoalRecord | undefined>(
          goalRecord("1", "Ship the slice."),
        );
        const { runtime, steers } = yield* liveTurnWithContext(
          [goalSource(goal)],
          { steerable: false },
        );
        yield* Ref.set(goal, goalRecord("2", "Ship the docs."));
        expect(
          yield* runtime.steerTurnContext?.(contextSteer("goal:command_1")) ??
            Effect.die("The scheduler steers."),
        ).toEqual({ delivery: "none" });
        expect(steers).toEqual([]);
      }).pipe(Effect.scoped),
  );

  effectIt.effect("delivers nothing to a Session with no running turn", () =>
    Effect.gen(function* () {
      const runtime = yield* service(() =>
        Effect.succeed(conversation(() => Effect.never)),
      );
      expect(
        yield* runtime.steerTurnContext?.(contextSteer("goal:command_1")) ??
          Effect.die("The scheduler steers."),
      ).toEqual({ delivery: "none" });
    }).pipe(Effect.scoped),
  );
});

describe("the executor's own turn ID", () => {
  it("reaches the turn's start, so the Node keeps it with the Maia turn", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const state = yield* harness;
          const runtime = yield* service(() =>
            Effect.succeed(
              conversation((input) =>
                Effect.succeed({
                  nativeTurnId: "codex-turn-1",
                  requestId: input.requestId,
                  settled: Effect.succeed({ responseText: "done" }),
                }),
              ),
            ),
          );
          yield* runtime.activateSession(activation(state, "turn.completed"));
          yield* Deferred.await(state.done).pipe(Effect.timeout("2 seconds"));
          return state.callbacks;
        }),
      ),
    );
    expect(result).toContain(
      "turn.started:executor.turn_executor:codex-turn-1",
    );
  });
});

describe("a saved tool change", () => {
  effectIt.effect(
    "keeps the live turn and closes the old conversation before dispatching the next",
    () =>
      Effect.gen(function* () {
        const first = yield* harness;
        const second = yield* harness;
        const entered = yield* Deferred.make<true>();
        const settleFirst = yield* Deferred.make<true>();
        const calls: string[] = [];
        let generation = 0;
        let changed = false;
        const firstTurn = queuedTurn("turn_first");
        const nextTurn = queuedTurn("turn_next");
        const runtime = yield* service(() =>
          Effect.acquireRelease(
            Effect.sync(() => {
              const opened = ++generation;
              calls.push(`open:${String(opened)}`);
              return conversation(({ requestId }) =>
                Effect.sync(() => {
                  calls.push(`${String(opened)}:${requestId}`);
                  return {
                    requestId,
                    settled:
                      opened === 1
                        ? Deferred.succeed(entered, true).pipe(
                            Effect.andThen(Deferred.await(settleFirst)),
                            Effect.as({ responseText: "first" }),
                          )
                        : Effect.succeed({ responseText: "next" }),
                  };
                }),
              );
            }),
            () =>
              Effect.sync(() => {
                calls.push(`close:${String(generation)}`);
              }),
          ),
        );
        const original = activation(first, "turn.completed:first", [firstTurn]);
        yield* runtime.activateSession({
          ...original,
          onToolsRefreshed: runtime.activateSession(
            activation(second, "turn.completed:next", [nextTurn]),
          ),
          refreshTools: (refuseWhen) =>
            Effect.sync(() => changed && !refuseWhen()),
        });
        yield* Deferred.await(entered);
        changed = true;
        yield* runtime.wakeSession(original.sessionId);
        expect(calls).toEqual(["open:1", "1:executor.turn_first"]);
        yield* Deferred.succeed(settleFirst, true);
        yield* Deferred.await(second.done);
        expect(first.callbacks).toContain("turn.completed:first");
        expect(second.callbacks).toContain("turn.completed:next");
        expect(calls).toEqual([
          "open:1",
          "1:executor.turn_first",
          "close:1",
          "open:2",
          "2:executor.turn_next",
        ]);
      }).pipe(Effect.scoped),
  );
});
