import { it } from "@effect/vitest";
import {
  AGENT_AGGREGATE_TYPE,
  BOARD_AGGREGATE_TYPE,
  BOARD_TASK_AGGREGATE_TYPE,
  BOARD_THREAD_AGGREGATE_TYPE,
  type LocalNodeRequestPayload,
  PAIRING_AGGREGATE_TYPE,
  PROJECT_INSTRUCTIONS_AGGREGATE_TYPE,
  PROJECT_PAGE_AGGREGATE_TYPE,
  ROUTINE_AGGREGATE_TYPE,
  SESSION_GOAL_TARGET_TYPE,
  type SessionRole,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { agentMemoryDeliveryFor } from "../../project-page/index.js";
import {
  type CallerGate,
  CallerOperations,
  OPERATOR_CALLER,
} from "../../runtime/node-api/request/index.js";
import { seedTestAgent } from "../../testing/seeds/index.js";
import { createBoardTask, workerWithTask } from "../testing/board-session.js";
import {
  driver,
  errorOf,
  launched,
  sessionOf,
  setGuards,
  startedChild,
} from "../testing/orchestrator.js";
import { post } from "../testing/session-fixture-http.js";
import { bearer, callOverHttp, serve } from "../testing/session-http.js";
import {
  registerOtherProject,
  registerOtherWorkspace,
  sessionPrincipalFixture,
} from "../testing/session-principal.js";

type Node = Effect.Success<typeof sessionPrincipalFixture>;
type Request = Parameters<Node["operator"]>[0];
type AgentChange = Extract<
  Request,
  { readonly method: "agents.change.preview" }
>["parameters"]["change"];

const ACTOR = "actor_local_user";

/** A change record as the stream carries it: its type, its ID and its revision. */
const signal = (type: string, id: string, revision: number) =>
  `${type} ${id} ${String(revision)}`;

const cursorOf = (node: Node) =>
  Effect.map(
    node.database.readEventJournalSnapshot([]),
    ({ eventCursor }) => eventCursor,
  );

const signalsAfter = (node: Node, afterCursor: string) =>
  Effect.map(
    node.database.listObservationRecords({ afterCursor, limit: 64 }),
    (records) =>
      records.map(({ aggregateId, aggregateRevision, aggregateType }) =>
        signal(aggregateType, aggregateId, Number(aggregateRevision)),
      ),
  );

/** What a request answered and the change records it appended to the stream. */
const observed = <TValue, TError>(
  node: Node,
  request: Effect.Effect<TValue, TError>,
) =>
  Effect.gen(function* () {
    const cursor = yield* cursorOf(node);
    const value = yield* request;
    return [value, yield* signalsAfter(node, cursor)] as const;
  });

/** A read, a preview or a replay: it answers and appends no change record. */
const quiet = <TValue, TError>(
  node: Node,
  request: Effect.Effect<TValue, TError>,
) =>
  Effect.gen(function* () {
    const [value, signals] = yield* observed(node, request);
    expect(signals).toEqual([]);
    return value;
  });

/** A mutation the Node refuses appends no change record. */
const refused = <TValue, TError>(
  node: Node,
  request: Effect.Effect<TValue, TError>,
) =>
  Effect.gen(function* () {
    const cursor = yield* cursorOf(node);
    const outcome = yield* Effect.result(request);
    expect([outcome._tag, yield* signalsAfter(node, cursor)]).toEqual([
      "Failure",
      [],
    ]);
  });

/** The answer of a request, typed by the method it asked. */
const asked = <
  TAnswer extends { readonly method: string },
  TError,
  TMethod extends string,
>(
  request: Effect.Effect<TAnswer, TError>,
  method: TMethod,
): Effect.Effect<Extract<TAnswer, { readonly method: TMethod }>, TError> =>
  Effect.flatMap(request, (answer) => {
    const matches = (
      value: TAnswer,
    ): value is Extract<TAnswer, { readonly method: TMethod }> =>
      value.method === method;
    return matches(answer)
      ? Effect.succeed(answer)
      : Effect.die(`Expected the answer of ${method}.`);
  });

const call = <TMethod extends Request["method"]>(
  node: Node,
  request: Request & { readonly method: TMethod },
) => asked(node.operator(request), request.method);

/** The types of the records a request appended, sorted. */
const typesOf = (signals: readonly string[]) =>
  signals.map((entry) => entry.split(" ")[0]).sort();

const spec = {
  accountableActorId: ACTOR,
  harness: "claude-code",
  instruction: "Review pull requests.",
  name: "Reviewer",
  placement: "local",
} as const;

/** The confirmation of an agent change, from a preview that signals nothing. */
const agentConfirmation = (
  node: Node,
  change: AgentChange,
  commandId: string,
) =>
  Effect.map(
    quiet(
      node,
      call(node, {
        method: "agents.change.preview",
        parameters: { change, commandId },
      }),
    ),
    ({ inputDigest, proof }) =>
      ({
        method: "agents.change.confirm",
        parameters: { change, commandId, inputDigest, proof },
      }) as const,
  );

/** The confirmation of an instructions change, from a preview that signals nothing. */
const instructionsConfirmation = (
  node: Node,
  change: {
    readonly commandId: string;
    readonly expectedRevision: string;
    readonly text: string;
  },
) => {
  const parameters = { ...change, projectId: node.projectId };
  return Effect.map(
    quiet(
      node,
      call(node, { method: "project.instructions.change.preview", parameters }),
    ),
    ({ inputDigest, proof, validUntil }) =>
      ({
        method: "project.instructions.change.confirm",
        parameters: { ...parameters, inputDigest, proof, validUntil },
      }) as const,
  );
};

describe("change records (OBS-1)", () => {
  it.effect(
    "signals a routine once per confirmed create, pause, resume and disable",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const node = yield* sessionPrincipalFixture;
          const shown = yield* quiet(
            node,
            call(node, {
              method: "routine.create.preview",
              parameters: {
                commandId: "command_routine_1",
                name: "Morning digest",
                schedule: { expression: "*/15 * * * *", timezone: "UTC" },
                template: {
                  executor: "claude-code",
                  projectId: node.projectId,
                  prompt: "Summarize.",
                },
              },
            }),
          );
          const create = call(node, {
            method: "routine.create.confirm",
            parameters: {
              commandId: shown.commandId,
              inputDigest: shown.inputDigest,
              name: shown.name,
              proof: shown.proof,
              schedule: shown.schedule,
              template: shown.template,
            },
          });
          const [created, first] = yield* observed(node, create);
          const routineId = created.routine.id;
          const routine = (revision: number) =>
            signal(ROUTINE_AGGREGATE_TYPE, routineId, revision);
          expect(first).toEqual([routine(1)]);
          yield* quiet(node, create);

          const target = (commandId: string, expectedRevision: string) => ({
            commandId,
            expectedRevision,
            routineId,
          });
          const [paused, second] = yield* observed(
            node,
            call(node, {
              method: "routine.pause",
              parameters: target("command_routine_2", created.routine.revision),
            }),
          );
          expect(second).toEqual([routine(2)]);
          yield* refused(
            node,
            call(node, {
              method: "routine.resume",
              parameters: target("command_routine_3", created.routine.revision),
            }),
          );
          const [resumed, third] = yield* observed(
            node,
            call(node, {
              method: "routine.resume",
              parameters: target("command_routine_4", paused.routine.revision),
            }),
          );
          expect(third).toEqual([routine(3)]);

          const disabling = target(
            "command_routine_5",
            resumed.routine.revision,
          );
          const { inputDigest, proof } = yield* quiet(
            node,
            call(node, {
              method: "routine.disable.preview",
              parameters: disabling,
            }),
          );
          const [, fourth] = yield* observed(
            node,
            call(node, {
              method: "routine.disable.confirm",
              parameters: { ...disabling, inputDigest, proof },
            }),
          );
          expect(fourth).toEqual([routine(4)]);
        }),
      ),
  );

  it.effect(
    "signals a routine once per confirmed update and move, and never for a preview, a refusal or a retry",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const node = yield* sessionPrincipalFixture;
          node.raw
            .prepare(
              `INSERT INTO projects(project_id, name, revision, created_at, updated_at, container_id)
               SELECT 'project_sibling', 'Sibling', 1, created_at, updated_at, container_id
               FROM projects WHERE project_id = ?`,
            )
            .run(node.projectId);
          const shown = yield* call(node, {
            method: "routine.create.preview",
            parameters: {
              commandId: "command_edit_1",
              name: "Morning digest",
              schedule: { expression: "*/15 * * * *", timezone: "UTC" },
              template: {
                executor: "claude-code",
                projectId: node.projectId,
                prompt: "Summarize.",
              },
            },
          });
          const { routine: created } = yield* call(node, {
            method: "routine.create.confirm",
            parameters: {
              commandId: shown.commandId,
              inputDigest: shown.inputDigest,
              name: shown.name,
              proof: shown.proof,
              schedule: shown.schedule,
              template: shown.template,
            },
          });
          const routine = (revision: number) =>
            signal(ROUTINE_AGGREGATE_TYPE, created.id, revision);
          const updating = {
            commandId: "command_edit_2",
            expectedRevision: created.revision,
            prompt: "List the open reviews.",
            routineId: created.id,
          };
          const previewed = yield* quiet(
            node,
            call(node, {
              method: "routine.update.preview",
              parameters: updating,
            }),
          );
          const update = call(node, {
            method: "routine.update.confirm",
            parameters: {
              ...updating,
              inputDigest: previewed.inputDigest,
              proof: previewed.proof,
            },
          });
          const [updated, second] = yield* observed(node, update);
          expect(second).toEqual([routine(2)]);
          yield* quiet(node, update);

          const moving = {
            commandId: "command_edit_3",
            expectedRevision: updated.routine.revision,
            projectId: "project_sibling",
            routineId: created.id,
          };
          yield* refused(
            node,
            call(node, {
              method: "routine.move.preview",
              parameters: { ...moving, expectedRevision: created.revision },
            }),
          );
          const { inputDigest, proof } = yield* quiet(
            node,
            call(node, { method: "routine.move.preview", parameters: moving }),
          );
          const move = call(node, {
            method: "routine.move.confirm",
            parameters: { ...moving, inputDigest, proof },
          });
          const [moved, third] = yield* observed(node, move);
          expect(third).toEqual([routine(3)]);
          expect(moved.routine.template.projectId).toBe("project_sibling");
          yield* quiet(node, move);
          const listed = yield* call(node, {
            method: "routine.list",
            parameters: { limit: 50, projectId: "project_sibling" },
          });
          expect(listed.items).toEqual([moved.routine]);
        }),
      ),
  );

  it.effect(
    "signals an agent once per confirmed create, revision and disable",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const node = yield* sessionPrincipalFixture;
          const create = yield* agentConfirmation(
            node,
            { kind: "create", projectId: node.projectId, spec },
            "command_agent_1",
          );
          const [created, first] = yield* observed(node, call(node, create));
          const agentId = created.agent.id;
          const agent = (revision: number) =>
            signal(AGENT_AGGREGATE_TYPE, agentId, revision);
          expect(first).toEqual([
            signal(PROJECT_PAGE_AGGREGATE_TYPE, agentId, 1),
            agent(1),
          ]);
          yield* quiet(node, call(node, create));

          const revising = (instruction: string) =>
            ({
              agentId,
              expectedRevision: created.agent.revision,
              kind: "revise",
              spec: { ...spec, instruction },
            }) as const;
          const revise = yield* agentConfirmation(
            node,
            revising("Review and merge."),
            "command_agent_2",
          );
          const late = yield* agentConfirmation(
            node,
            revising("Review and close."),
            "command_agent_3",
          );
          const [revised, second] = yield* observed(node, call(node, revise));
          expect(second).toEqual([agent(2)]);
          yield* refused(node, call(node, late));

          const disable = yield* agentConfirmation(
            node,
            {
              agentId,
              expectedRevision: revised.agent.revision,
              kind: "disable",
            },
            "command_agent_4",
          );
          const [, third] = yield* observed(node, call(node, disable));
          expect(third).toEqual([agent(3)]);
        }),
      ),
  );

  it.effect(
    "signals a board task once per create, claim, renewal, release, settlement, reopening, dependency change and assignment",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const node = yield* sessionPrincipalFixture;
          const [created, first] = yield* observed(
            node,
            call(node, {
              method: "board.task.create",
              parameters: {
                commandId: "command_task_1",
                path: "dev",
                text: "Do the work.",
                workspaceId: node.workspaceId,
              },
            }),
          );
          const taskId = created.task.id;
          const task = (revision: number) =>
            signal(BOARD_TASK_AGGREGATE_TYPE, taskId, revision);
          const at = (commandId: string, expectedRevision: string) => ({
            commandId,
            expectedRevision,
            taskId,
          });
          expect(first).toEqual([task(1)]);

          const [claimed, second] = yield* observed(
            node,
            call(node, {
              method: "board.task.claim",
              parameters: at("command_task_2", created.task.revision),
            }),
          );
          expect(second).toEqual([task(2)]);
          yield* refused(
            node,
            call(node, {
              method: "board.task.claim",
              parameters: at("command_task_3", created.task.revision),
            }),
          );
          const [renewed, third] = yield* observed(
            node,
            call(node, {
              method: "board.task.renew",
              parameters: {
                ...at("command_task_4", claimed.task.revision),
                claimToken: claimed.claimToken,
                leaseSeconds: 600,
              },
            }),
          );
          expect(third).toEqual([task(3)]);
          const [released, fourth] = yield* observed(
            node,
            call(node, {
              method: "board.task.release",
              parameters: {
                ...at("command_task_5", renewed.task.revision),
                claimToken: claimed.claimToken,
              },
            }),
          );
          expect(fourth).toEqual([task(4)]);
          const [again, fifth] = yield* observed(
            node,
            call(node, {
              method: "board.task.claim",
              parameters: at("command_task_6", released.task.revision),
            }),
          );
          expect(fifth).toEqual([task(5)]);
          const [completed, sixth] = yield* observed(
            node,
            call(node, {
              method: "board.task.complete",
              parameters: {
                ...at("command_task_7", again.task.revision),
                claimToken: again.claimToken,
              },
            }),
          );
          expect(sixth).toEqual([task(6)]);
          const [reopened, seventh] = yield* observed(
            node,
            call(node, {
              method: "board.task.reopen",
              parameters: at("command_task_8", completed.task.revision),
            }),
          );
          expect(seventh).toEqual([task(7)]);
          const [, eighth] = yield* observed(
            node,
            call(node, {
              method: "board.task.cancel",
              parameters: at("command_task_9", reopened.task.revision),
            }),
          );
          expect(eighth).toEqual([task(8)]);

          const [, planned] = yield* observed(
            node,
            call(node, {
              method: "board.task.plan",
              parameters: {
                commandId: "command_task_10",
                tasks: [
                  { key: "a", path: "dev", text: "First." },
                  { key: "b", needs: ["a"], path: "dev", text: "Second." },
                ],
                workspaceId: node.workspaceId,
              },
            }),
          );
          expect(typesOf(planned)).toEqual([
            BOARD_AGGREGATE_TYPE,
            BOARD_TASK_AGGREGATE_TYPE,
            BOARD_TASK_AGGREGATE_TYPE,
          ]);
          const [, posted] = yield* observed(
            node,
            call(node, {
              method: "board.message.post",
              parameters: {
                commandId: "command_task_11",
                path: "dev",
                text: "Plan the release.",
                workspaceId: node.workspaceId,
              },
            }),
          );
          expect(typesOf(posted)).toEqual([BOARD_THREAD_AGGREGATE_TYPE]);

          const [moved, ninth] = yield* observed(
            node,
            call(node, {
              method: "board.task.create",
              parameters: {
                commandId: "command_task_12",
                path: "dev",
                text: "Move the work.",
                workspaceId: node.workspaceId,
              },
            }),
          );
          const other = (revision: number) =>
            signal(BOARD_TASK_AGGREGATE_TYPE, moved.task.id, revision);
          expect(ninth).toEqual([other(1)]);
          const [waiting, tenth] = yield* observed(
            node,
            call(node, {
              method: "board.task.needs.replace",
              parameters: {
                commandId: "command_task_13",
                expectedRevision: moved.task.revision,
                needs: [taskId],
                taskId: moved.task.id,
              },
            }),
          );
          expect(tenth).toEqual([other(2)]);
          const [, eleventh] = yield* observed(
            node,
            call(node, {
              method: "board.task.assign",
              parameters: {
                commandId: "command_task_14",
                expectedRevision: waiting.task.revision,
                pool: true,
                taskId: moved.task.id,
              },
            }),
          );
          expect(eleventh).toEqual([other(3)]);
        }),
      ),
  );

  it.effect(
    "signals a Session's goal once per set, update, line mark, transition and clear",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const node = yield* sessionPrincipalFixture;
          const connectionId = yield* node.connection(2, {
            executor: "claude-code",
          });
          const { session } = yield* call(node, {
            method: "session.create",
            parameters: {
              commandId: "command_goal_session",
              connectionId,
              expectedRevision: "0",
              workspaceId: node.workspaceId,
            },
          });
          const sessionId = session.id;
          const goal = (revision: number) =>
            signal(SESSION_GOAL_TARGET_TYPE, sessionId, revision);
          const at = (commandId: string, expectedRevision: string) => ({
            commandId,
            expectedRevision,
            sessionId,
          });

          const [set, first] = yield* observed(
            node,
            call(node, {
              method: "goal.set",
              parameters: {
                commandId: "command_goal_1",
                dod: [{ text: "Tests pass." }, { text: "Docs updated." }],
                sessionId,
                text: "Ship the slice.",
              },
            }),
          );
          expect(first).toEqual([goal(1)]);
          const [updated, second] = yield* observed(
            node,
            call(node, {
              method: "goal.update",
              parameters: {
                ...at("command_goal_2", set.goal.revision),
                text: "Ship the slice and its page.",
              },
            }),
          );
          expect(second).toEqual([goal(2)]);
          yield* refused(
            node,
            call(node, {
              method: "goal.update",
              parameters: {
                ...at("command_goal_3", set.goal.revision),
                text: "Ship something else.",
              },
            }),
          );
          const [marked, third] = yield* observed(
            node,
            call(node, {
              method: "goal.mark",
              parameters: {
                ...at("command_goal_4", updated.goal.revision),
                evidence: "commit 1111111",
                line: 1,
              },
            }),
          );
          expect(third).toEqual([goal(3)]);
          const [moved, fourth] = yield* observed(
            node,
            call(node, {
              method: "goal.transition",
              parameters: {
                ...at("command_goal_5", marked.goal.revision),
                state: "paused",
              },
            }),
          );
          expect(fourth).toEqual([goal(4)]);
          const [, fifth] = yield* observed(
            node,
            call(node, {
              method: "goal.clear",
              parameters: at("command_goal_6", moved.goal.revision),
            }),
          );
          expect(fifth).toEqual([goal(5)]);
        }),
      ),
  );

  it.effect("signals a Project's instructions once per confirmed change", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const node = yield* sessionPrincipalFixture;
        const instructions = (revision: number) =>
          signal(PROJECT_INSTRUCTIONS_AGGREGATE_TYPE, node.projectId, revision);
        const first = yield* instructionsConfirmation(node, {
          commandId: "command_instructions_1",
          expectedRevision: "0",
          text: "Use tabs.",
        });
        expect((yield* observed(node, call(node, first)))[1]).toEqual([
          instructions(1),
        ]);
        yield* quiet(node, call(node, first));

        const second = yield* instructionsConfirmation(node, {
          commandId: "command_instructions_2",
          expectedRevision: "1",
          text: "Use spaces.",
        });
        const late = yield* instructionsConfirmation(node, {
          commandId: "command_instructions_3",
          expectedRevision: "1",
          text: "Use both.",
        });
        expect((yield* observed(node, call(node, second)))[1]).toEqual([
          instructions(2),
        ]);
        yield* refused(node, call(node, late));
      }),
    ),
  );

  it.effect(
    "signals a pairing once per confirmed code, redemption and revocation",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const node = yield* sessionPrincipalFixture;
          const shown = yield* quiet(
            node,
            node.database.previewPairing(ACTOR, {
              change: { kind: "create", role: "reader" },
              commandId: "command_pair_1",
            }),
          );
          const [{ pairingId }, first] = yield* observed(
            node,
            node.database.confirmPairing(ACTOR, shown),
          );
          const pairing = (revision: number) =>
            signal(PAIRING_AGGREGATE_TYPE, pairingId, revision);
          expect(first).toEqual([pairing(1)]);
          yield* quiet(node, node.database.confirmPairing(ACTOR, shown));

          const redeem = (commandId: string) =>
            node.database.redeemPairing({
              clientId: "laptop",
              commandId,
              pairingId,
            });
          expect((yield* observed(node, redeem("command_use_1")))[1]).toEqual([
            pairing(2),
          ]);
          yield* refused(node, redeem("command_use_2"));

          const revoking = yield* quiet(
            node,
            node.database.previewPairing(ACTOR, {
              change: { kind: "revoke", pairingId },
              commandId: "command_pair_2",
            }),
          );
          const revoke = node.database.confirmPairing(ACTOR, revoking);
          expect((yield* observed(node, revoke))[1]).toEqual([pairing(3)]);
          yield* quiet(node, revoke);
        }),
      ),
  );
});

describe("an orchestrator Session's child queue", () => {
  it.effect(
    "lists, edits, promotes and cancels its child's queued turns, edits only the turns it queued, and reaches no other Session's queue",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* setGuards(fixture, { maxDepth: 2, maxLiveChildren: 8 });
        const connectionId = yield* fixture.connection(3);
        const lead = yield* launched(fixture, "command_lead", "orchestrator");
        const actorId = `actor_${lead.sessionId}`;
        const sibling = yield* launched(
          fixture,
          "command_other",
          "orchestrator",
        );
        const own = yield* startedChild(fixture, lead, {
          connectionId,
          name: "own",
        });
        const foreign = yield* startedChild(fixture, sibling, {
          connectionId,
          name: "foreign",
        });
        const as = (payload: LocalNodeRequestPayload) =>
          fixture
            .asSession(lead.credential, payload)
            .pipe(
              Effect.map(
                (answer) =>
                  (answer as { readonly result: Record<string, unknown> })
                    .result,
              ),
            );
        const shown = (yield* as({
          method: "turn.show",
          parameters: { turnId: own },
        })) as { readonly turn: { readonly sessionId: string } };
        const childId = shown.turn.sessionId;
        const child = sessionOf(
          yield* fixture.asSession(lead.credential, {
            method: "session.show",
            parameters: { sessionId: childId },
          }),
        );
        const person = (yield* fixture.operator({
          method: "turn.send",
          parameters: {
            commandId: "command_person_turn",
            expectedRevision: child.revision,
            input: { text: "From the person.", type: "text" },
            sessionId: childId,
          },
        })) as { readonly turn: { readonly id: string } };
        const listed = (yield* as({
          method: "turn.queue.list",
          parameters: { sessionId: childId },
        })) as {
          readonly queue: readonly {
            readonly id: string;
            readonly revision: string;
          }[];
        };
        expect(listed.queue.map(({ id }) => id)).toEqual([own, person.turn.id]);
        const [ownRow, personRow] = listed.queue;
        const edit = (turnId: string, revision: string) => ({
          method: "turn.queue.edit" as const,
          parameters: {
            commandId: `command_edit_${turnId}`,
            expectedRevision: revision,
            input: { text: "Begin, then test.", type: "text" as const },
            turnId,
          },
        });
        expect(yield* as(edit(own, ownRow?.revision ?? ""))).toMatchObject({
          method: "turn.queue.edit",
          receipt: { actorId },
          turn: { id: own, input: { text: "Begin, then test." } },
        });
        expect(
          yield* errorOf(
            fixture.asSession(
              lead.credential,
              edit(person.turn.id, personRow?.revision ?? ""),
            ),
          ),
        ).toBe("role_denied");
        expect(
          yield* as({
            method: "turn.queue.promote",
            parameters: {
              commandId: "command_promote_person",
              expectedRevision: personRow?.revision ?? "",
              turnId: person.turn.id,
            },
          }),
        ).toMatchObject({
          outcome: "promoted",
          receipt: { actorId },
          turn: { id: person.turn.id, state: "queued" },
        });
        const promoted = (yield* as({
          method: "turn.queue.list",
          parameters: { sessionId: childId },
        })) as typeof listed;
        expect(promoted.queue.map(({ id }) => id)).toEqual([
          person.turn.id,
          own,
        ]);
        expect(
          yield* as({
            method: "turn.cancel",
            parameters: {
              commandId: "command_cancel_own",
              expectedRevision: promoted.queue[1]?.revision ?? "",
              turnId: own,
            },
          }),
        ).toMatchObject({
          outcome: "cancelled",
          receipt: { actorId },
          turn: { id: own },
        });
        const foreignSession = (
          (yield* fixture.asSession(sibling.credential, {
            method: "turn.show",
            parameters: { turnId: foreign },
          })) as {
            readonly result: { readonly turn: { readonly sessionId: string } };
          }
        ).result.turn.sessionId;
        expect(
          yield* Effect.forEach(
            [
              {
                method: "turn.queue.list",
                parameters: { sessionId: foreignSession },
              },
              edit(foreign, "1"),
              {
                method: "turn.queue.promote",
                parameters: {
                  commandId: "command_promote_foreign",
                  expectedRevision: "1",
                  turnId: foreign,
                },
              },
              {
                method: "turn.cancel",
                parameters: {
                  commandId: "command_cancel_foreign",
                  expectedRevision: "1",
                  turnId: foreign,
                },
              },
            ] as const,
            (payload) => errorOf(fixture.asSession(lead.credential, payload)),
          ),
        ).toEqual(Array.from({ length: 4 }).fill("role_denied"));
      }).pipe(Effect.scoped),
  );
});

/** A Session the operator created on `connectionId` with `role`, running, with its credential. */
const launchedOn = (
  node: Node,
  input: {
    readonly commandId: string;
    readonly connectionId: string;
    readonly role: "orchestrator" | "worker";
  },
) =>
  Effect.gen(function* () {
    const { session } = yield* call(node, {
      method: "session.create",
      parameters: {
        commandId: input.commandId,
        connectionId: input.connectionId,
        expectedRevision: "0",
        ...(input.role === "orchestrator"
          ? { labels: { owner: input.commandId } }
          : {}),
        role: input.role,
        workspaceId: node.workspaceId,
      },
    });
    node.run(session.id);
    return { ...(yield* node.launch(session.id)), sessionId: session.id };
  });

const liveBlock = (
  id: string,
  body: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> => ({
  body,
  id,
  keeper: "node",
  purpose: `The live block ${id}.`,
  type: "live",
});

/** A Page with goal and inbox bindings, a metric fresh for an hour from the clock's start and one never measured. */
const PAGE_BLOCKS = [
  liveBlock("blk_goals", { operation: "goal.list", view: "goal" }),
  liveBlock("blk_old_goal", { operation: "goal.show", view: "goal" }),
  liveBlock("blk_inbox", { operation: "inbox.list", view: "inbox" }),
  {
    body: {
      freshness: "PT1H",
      measuredAt: "1970-01-01T00:00:00.000Z",
      unit: "min",
      value: 12,
    },
    id: "blk_ci",
    keeper: "node",
    purpose: "How long CI takes.",
    type: "metric",
  },
  {
    body: { freshness: "P1D" },
    id: "blk_never",
    keeper: "node",
    purpose: "A metric nobody measured yet.",
    type: "metric",
  },
];

type Shown = Extract<
  Effect.Success<ReturnType<Node["operator"]>>,
  { readonly method: "project.page.show" }
>;

/** The Sessions whose goals a live goal block shows, sorted. */
const goalRows = (shown: Shown, blockId: string): readonly string[] => {
  const live = shown.live[blockId];
  return live !== undefined &&
    "result" in live &&
    live.result.method === "goal.list"
    ? live.result.items.map(({ sessionId }) => sessionId).toSorted()
    : [];
};

/** A person's Page show behind an explicit caller gate: the operator's unless a test names another. */
const showAs = (
  node: Node,
  parameters: { readonly projectId: string; readonly slug: string },
  gate: CallerGate = OPERATOR_CALLER,
) =>
  call(node, { method: "project.page.show", parameters }).pipe(
    Effect.provideService(CallerOperations, gate),
  );

const shownOf = (payload: unknown): Shown => {
  const value = payload as { readonly ok: boolean; readonly result: Shown };
  return value.result;
};

describe("Project Page live blocks and goal.list (K2)", () => {
  it.effect(
    "evaluates each live block as its reader, reads a metric stale past its freshness and refuses a binding to another Project",
    () =>
      Effect.gen(function* () {
        const node = yield* sessionPrincipalFixture;
        const connectionId = yield* node.connection(4, {
          executor: "claude-code",
        });
        const worker = yield* launchedOn(node, {
          commandId: "command_worker",
          connectionId,
          role: "worker",
        });
        const peer = yield* launchedOn(node, {
          commandId: "command_peer",
          connectionId,
          role: "worker",
        });
        yield* Effect.forEach([worker, peer], ({ sessionId }) =>
          call(node, {
            method: "goal.set",
            parameters: {
              commandId: `command_goal_${sessionId}`,
              dod: [{ text: "Tests pass." }],
              sessionId,
              text: `Ship the slice of ${sessionId}.`,
            },
          }),
        );
        const projectId = node.projectId;
        const created = yield* call(node, {
          method: "project.page.create",
          parameters: {
            blocks: PAGE_BLOCKS as never,
            commandId: "command_page",
            projectId,
            purpose: "What the agents work toward.",
            slug: "goals",
            title: "Goals",
          },
        });
        const show = { projectId, slug: "goals" } as const;
        const asPerson = yield* showAs(node, show);
        const everyone = [worker.sessionId, peer.sessionId].toSorted();
        expect(goalRows(asPerson, "blk_goals")).toEqual(everyone);
        expect(goalRows(asPerson, "blk_old_goal")).toEqual(everyone);
        expect(asPerson.live.blk_inbox).toMatchObject({
          result: { method: "inbox.list" },
        });
        expect(asPerson.metrics).toEqual({
          ["blk_ci"]: { stale: false },
          ["blk_never"]: { stale: true },
        });

        // Acceptance 1: a worker reader sees its own rows alone.
        const asWorker = shownOf(
          yield* node.asSession(worker.credential, {
            method: "project.page.show",
            parameters: show,
          }),
        );
        expect(goalRows(asWorker, "blk_goals")).toEqual([worker.sessionId]);
        expect(asWorker.live.blk_inbox).toEqual({ refused: "role_denied" });
        expect(
          yield* node.asSession(worker.credential, {
            method: "goal.list",
            parameters: { projectId },
          }),
        ).toMatchObject({
          ok: true,
          result: {
            items: [
              { dod: { done: 0, total: 1 }, sessionId: worker.sessionId },
            ],
          },
        });

        // Acceptance 2: past its freshness under the test clock, the metric reads stale.
        yield* TestClock.adjust("61 minutes");
        const later = yield* showAs(node, show);
        expect(later.metrics.blk_ci).toEqual({ stale: true });

        // Acceptance 3: the Node refuses a binding that names another Project.
        const other = yield* registerOtherProject(node.database);
        const foreign = {
          method: "project.page.patch",
          parameters: {
            commandId: "command_foreign",
            expectedStructureRevision: created.page.structureRevision,
            ops: [
              {
                block: liveBlock("blk_foreign", {
                  operation: "session.list",
                  params: { projectId: other },
                  view: "sessions",
                }),
                op: "block.add",
              },
            ],
            pageId: created.page.id,
            projectId,
          },
        } as const;
        expect(yield* errorOf(node.operator(foreign as never))).toBe(
          "frame_invalid",
        );
        expect(
          yield* errorOf(
            node.asSession(worker.credential, {
              method: "goal.list",
              parameters: { projectId: other },
            }),
          ),
        ).toBe("role_denied");
      }).pipe(Effect.scoped),
  );
});

/** A Page of the fixture's Project the operator creates with `blocks`. */
const pageWith = (
  node: Node,
  slug: string,
  blocks: readonly Readonly<Record<string, unknown>>[],
) =>
  call(node, {
    method: "project.page.create",
    parameters: {
      blocks: blocks as never,
      commandId: `command_page_${slug}`,
      projectId: node.projectId,
      purpose: `The ${slug} page.`,
      slug,
      title: slug,
    },
  });

const showAsPerson = (node: Node, slug: string, gate?: CallerGate) =>
  showAs(node, { projectId: node.projectId, slug }, gate);

/** The ids of a board block's tasks, or its refusal. */
const boardIds = (shown: Shown, blockId: string) => {
  const live = shown.live[blockId];
  if (live === undefined || "refused" in live) return live;
  return live.result.method === "board.task.list"
    ? live.result.items.map(({ id }) => id)
    : [];
};

describe("Project Page live blocks through the Node's own handlers (K2)", () => {
  it.effect(
    "shows every open task of the Project's Workspaces on a board block, none of another Project's, and a worker its own Workspace's",
    () =>
      Effect.gen(function* () {
        const node = yield* sessionPrincipalFixture;
        const open = yield* createBoardTask(node, "command_task_open");
        const ready = yield* createBoardTask(node, "command_task_ready");
        node.raw
          .prepare(
            `INSERT INTO workspaces(workspace_id, project_id, name, kind, state, revision, created_at, updated_at)
             VALUES ('workspace_sibling', ?, 'Sibling', 'git-worktree', 'ready', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
          )
          .run(node.projectId);
        const sibling = yield* call(node, {
          method: "board.task.create",
          parameters: {
            commandId: "command_task_sibling",
            path: "dev",
            text: "A task in the Project's other Workspace.",
            workspaceId: "workspace_sibling",
          },
        });
        const elsewhere = yield* call(node, {
          method: "board.task.create",
          parameters: {
            commandId: "command_task_elsewhere",
            path: "dev",
            text: "Another Project's task.",
            workspaceId: yield* registerOtherWorkspace(node.database),
          },
        });
        yield* pageWith(node, "work", [
          liveBlock("blk_board", {
            operation: "board.task.list",
            view: "board",
          }),
          liveBlock("blk_routines", {
            operation: "routine.list",
            view: "routines",
          }),
        ]);
        const asPerson = yield* showAsPerson(node, "work");
        expect(boardIds(asPerson, "blk_board")).toEqual([
          open.id,
          ready.id,
          sibling.task.id,
        ]);
        expect(boardIds(asPerson, "blk_board")).not.toContain(
          elsewhere.task.id,
        );
        expect(asPerson.live.blk_routines).toEqual({
          result: { items: [], method: "routine.list" },
        });

        const connectionId = yield* node.connection(2, {
          executor: "claude-code",
        });
        const worker = yield* launchedOn(node, {
          commandId: "command_board_worker",
          connectionId,
          role: "worker",
        });
        const asWorker = shownOf(
          yield* node.asSession(worker.credential, {
            method: "project.page.show",
            parameters: { projectId: node.projectId, slug: "work" },
          }),
        );
        expect(boardIds(asWorker, "blk_board")).toEqual([open.id, ready.id]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a create that binds another Project, and answers a read the Node refuses at show time with its code",
    () =>
      Effect.gen(function* () {
        const node = yield* sessionPrincipalFixture;
        const other = yield* registerOtherProject(node.database);
        expect(
          yield* errorOf(
            pageWith(node, "foreign", [
              liveBlock("blk_foreign", {
                operation: "routine.list",
                params: { projectId: other },
                view: "routines",
              }),
            ]),
          ),
        ).toBe("frame_invalid");
        yield* pageWith(node, "refusals", [
          liveBlock("blk_state", {
            operation: "goal.list",
            params: { state: "asleep" },
            view: "goal",
          }),
          liveBlock("blk_pulls", {
            operation: "pr.status",
            view: "pull-requests",
          }),
          liveBlock("blk_inbox", { operation: "inbox.list", view: "inbox" }),
        ]);
        const shown = yield* showAsPerson(node, "refusals");
        expect(shown.live).toMatchObject({
          ["blk_inbox"]: { result: { method: "inbox.list" } },
          ["blk_pulls"]: { refused: "command_not_implemented" },
          ["blk_state"]: { refused: "frame_invalid" },
        });

        // A paired reader's live blocks read within its role's operations.
        const paired = yield* showAsPerson(node, "refusals", {
          kind: "role",
          operations: new Set(["project.page.show", "goal.list"]),
          role: "reader",
        });
        expect(paired.live.blk_inbox).toEqual({ refused: "role_denied" });

        // A show no executor named a gate for reads none of its live blocks.
        const ungated = yield* call(node, {
          method: "project.page.show",
          parameters: { projectId: node.projectId, slug: "refusals" },
        });
        expect(ungated.live.blk_inbox).toEqual({ refused: "role_denied" });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "lets an orchestrator list its own goal and its child's with its own credential, not a peer's or another Project's",
    () =>
      Effect.gen(function* () {
        const node = yield* sessionPrincipalFixture;
        const connectionId = yield* node.connection(4, {
          executor: "claude-code",
        });
        const lead = yield* launchedOn(node, {
          commandId: "command_lead",
          connectionId,
          role: "orchestrator",
        });
        const peer = yield* launchedOn(node, {
          commandId: "command_peer",
          connectionId,
          role: "worker",
        });
        const child = yield* driver(node, lead).create("command_child", {
          connectionId,
        });
        yield* Effect.forEach(
          [lead.sessionId, peer.sessionId, child.id],
          (sessionId) =>
            call(node, {
              method: "goal.set",
              parameters: {
                commandId: `command_goal_${sessionId}`,
                sessionId,
                text: `The goal of ${sessionId}.`,
              },
            }),
        );
        const listed = yield* node.asSession(lead.credential, {
          method: "goal.list",
          parameters: { projectId: node.projectId },
        });
        expect(
          (
            listed as {
              readonly result: {
                readonly items: readonly { readonly sessionId: string }[];
              };
            }
          ).result.items
            .map(({ sessionId }) => sessionId)
            .toSorted(),
        ).toEqual([child.id, lead.sessionId].toSorted());
        expect(
          yield* errorOf(
            node.asSession(lead.credential, {
              method: "goal.list",
              parameters: {
                projectId: yield* registerOtherProject(node.database),
              },
            }),
          ),
        ).toBe("role_denied");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "persists Agent X memory across Sessions with Session 1 provenance and refuses Agent Y writes",
    () =>
      Effect.gen(function* () {
        const fixture = yield* sessionPrincipalFixture;
        yield* fixture.connection(4);
        const launchAs = (
          agentId: string,
          commandId: string,
          role: SessionRole,
        ) =>
          Effect.gen(function* () {
            const created = yield* fixture.operator({
              method: "session.create",
              parameters: {
                agentId,
                commandId,
                expectedRevision: "0",
                ...(role === "orchestrator"
                  ? { labels: { owner: "mem" } }
                  : {}),
                role,
                workspaceId: fixture.workspaceId,
              },
            });
            const sessionId =
              created.method === "session.create" ? created.session.id : "";
            fixture.run(sessionId);
            return { ...(yield* fixture.launch(sessionId)), sessionId };
          });
        const agentX = `agent_${"d".repeat(32)}`;
        const agentY = `agent_${"e".repeat(32)}`;
        seedTestAgent(fixture.raw, {
          agentId: agentX,
          projectId: fixture.projectId,
        });
        seedTestAgent(fixture.raw, {
          agentId: agentY,
          projectId: fixture.projectId,
        });
        const session1 = yield* launchAs(agentX, "command_mem_s1", "worker");
        const session2 = yield* launchAs(agentX, "command_mem_s2", "worker");
        const sessionY = yield* launchAs(
          agentY,
          "command_mem_sy",
          "orchestrator",
        );
        expect(
          yield* fixture.database.ensureSessionAgentMemoryPage(
            session1.sessionId,
          ),
        ).toBe(true);
        const patched = yield* fixture.asSession(session1.credential, {
          method: "project.page.patch",
          parameters: {
            commandId: "command_mem_patch_s1",
            ops: [
              {
                blockId: "blk_memory",
                body: { text: "Keep migrations additive and atomic." },
                expectedRevision: "1",
                op: "block.set",
                type: "markdown",
              },
            ],
            pageId: agentX,
            projectId: fixture.projectId,
          },
        });
        expect(patched).toMatchObject({
          ok: true,
          result: { outcome: "applied" },
        });
        const delivery = agentMemoryDeliveryFor(
          yield* fixture.database.readSessionAgentMemory(session2.sessionId),
        );
        expect(delivery?.revision).toBe("2");
        expect(delivery?.block).toContain(
          `<maia-agent-memory project="${fixture.projectId}" agent="${agentX}" page="${agentX}"`,
        );
        expect(delivery?.block).toContain(
          `updated-by-session="${session1.sessionId}"`,
        );
        expect(delivery?.block).toContain(
          "Keep migrations additive and atomic.",
        );
        expect(
          yield* errorOf(
            fixture.asSession(sessionY.credential, {
              method: "project.page.patch",
              parameters: {
                commandId: "command_mem_y_set",
                ops: [
                  {
                    blockId: "blk_memory",
                    body: { text: "Poisoned." },
                    expectedRevision: "2",
                    op: "block.set",
                    type: "markdown",
                  },
                ],
                pageId: agentX,
                projectId: fixture.projectId,
              },
            }),
          ),
        ).toBe("role_denied");
        expect(
          yield* errorOf(
            fixture.asSession(sessionY.credential, {
              method: "project.page.patch",
              parameters: {
                commandId: "command_mem_y_add",
                expectedStructureRevision: "1",
                ops: [
                  {
                    block: {
                      body: { text: "Injected." },
                      id: "blk_notes",
                      purpose: "Notes.",
                      type: "markdown",
                    },
                    op: "block.add",
                  },
                ],
                pageId: agentX,
                projectId: fixture.projectId,
              },
            }),
          ),
        ).toBe("role_denied");
      }).pipe(Effect.scoped),
  );
});

/** A create's result over HTTP, or `undefined` for any other answer. */
const createdOf = (payload: Effect.Success<ReturnType<typeof callOverHttp>>) =>
  payload.ok && payload.result.method === "board.task.create"
    ? payload.result
    : undefined;

describe("board changes over the Node's HTTP door", () => {
  it.effect(
    "answers a stale cancel, assign, reopen, update and needs replace with 409 and a self need with 422, writing nothing, then assigns, cancels, reopens, updates and replaces needs through the kernel",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { fixture, origin } = yield* serve;
          const task = yield* createBoardTask(fixture, "command_http_create");
          const answered = (call: {
            readonly method: string;
            readonly parameters: object;
          }) =>
            quiet(
              fixture,
              Effect.all([
                post(origin, [bearer], call),
                Effect.map(callOverHttp(origin, [bearer], call), (payload) =>
                  payload.ok ? payload.result.method : payload.error.code,
                ),
              ]),
            );
          const stale = { expectedRevision: "2", taskId: task.id };
          expect(
            yield* answered({
              method: "board.task.cancel",
              parameters: { ...stale, commandId: "command_http_cancel" },
            }),
          ).toEqual([409, "board_revision_conflict"]);
          expect(
            yield* answered({
              method: "board.task.assign",
              parameters: {
                ...stale,
                commandId: "command_http_assign",
                pool: true,
              },
            }),
          ).toEqual([409, "board_revision_conflict"]);
          expect(
            yield* answered({
              method: "board.task.reopen",
              parameters: { ...stale, commandId: "command_http_reopen" },
            }),
          ).toEqual([409, "board_revision_conflict"]);
          expect(
            yield* answered({
              method: "board.task.update",
              parameters: {
                ...stale,
                commandId: "command_http_update",
                priority: "high",
              },
            }),
          ).toEqual([409, "board_revision_conflict"]);
          expect(
            yield* answered({
              method: "board.task.needs.replace",
              parameters: {
                ...stale,
                commandId: "command_http_needs",
                needs: [],
              },
            }),
          ).toEqual([409, "board_revision_conflict"]);
          expect(
            yield* answered({
              method: "board.task.needs.replace",
              parameters: {
                commandId: "command_http_needs_self",
                expectedRevision: "1",
                needs: [task.id],
                taskId: task.id,
              },
            }),
          ).toEqual([422, "board_needs_invalid"]);
          const [assigned, records] = yield* observed(
            fixture,
            callOverHttp(origin, [bearer], {
              method: "board.task.assign",
              parameters: {
                commandId: "command_http_assign_person",
                expectedRevision: task.revision,
                personAssignee: "person_01",
                taskId: task.id,
              },
            }),
          );
          expect(assigned).toMatchObject({
            ok: true,
            result: {
              delivery: "new",
              method: "board.task.assign",
              task: { personAssignee: "person_01", revision: "2" },
            },
          });
          expect(records).toEqual([
            signal(BOARD_TASK_AGGREGATE_TYPE, task.id, 2),
          ]);
          yield* callOverHttp(origin, [bearer], {
            method: "board.task.cancel",
            parameters: {
              commandId: "command_http_cancel_person",
              expectedRevision: "2",
              taskId: task.id,
            },
          });
          const [reopened, reopenRecords] = yield* observed(
            fixture,
            callOverHttp(origin, [bearer], {
              method: "board.task.reopen",
              parameters: {
                commandId: "command_http_reopen_person",
                expectedRevision: "3",
                taskId: task.id,
              },
            }),
          );
          expect(reopened).toMatchObject({
            ok: true,
            result: {
              delivery: "new",
              method: "board.task.reopen",
              task: { revision: "4", state: "ready" },
            },
          });
          expect(reopenRecords).toEqual([
            signal(BOARD_TASK_AGGREGATE_TYPE, task.id, 4),
          ]);
          const [changed, updateRecords] = yield* observed(
            fixture,
            callOverHttp(origin, [bearer], {
              method: "board.task.update",
              parameters: {
                commandId: "command_http_update_person",
                expectedRevision: "4",
                path: "dev/http",
                priority: "high",
                taskId: task.id,
              },
            }),
          );
          expect(changed).toMatchObject({
            ok: true,
            result: {
              delivery: "new",
              method: "board.task.update",
              task: { path: "dev/http", priority: "high", revision: "5" },
            },
          });
          expect(updateRecords).toEqual([
            signal(BOARD_TASK_AGGREGATE_TYPE, task.id, 5),
          ]);
          const other = yield* createBoardTask(
            fixture,
            "command_http_create_need",
          );
          const [waiting, needsRecords] = yield* observed(
            fixture,
            callOverHttp(origin, [bearer], {
              method: "board.task.needs.replace",
              parameters: {
                commandId: "command_http_needs_person",
                expectedRevision: "5",
                needs: [other.id],
                taskId: task.id,
              },
            }),
          );
          expect(waiting).toMatchObject({
            ok: true,
            result: {
              delivery: "new",
              method: "board.task.needs.replace",
              task: { needs: [other.id], revision: "6", state: "waiting" },
            },
          });
          expect(needsRecords).toEqual([
            signal(BOARD_TASK_AGGREGATE_TYPE, task.id, 6),
          ]);
        }),
      ),
  );

  it.effect(
    "creates a task once through the kernel, replays a lost reply without a second task and refuses an excess field with 400",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { fixture, origin } = yield* serve;
          const create = {
            method: "board.task.create",
            parameters: {
              commandId: "command_http_create_once",
              path: "dev",
              text: "Write the changelog.",
              workspaceId: fixture.workspaceId,
            },
          };
          const [created, records] = yield* observed(
            fixture,
            callOverHttp(origin, [bearer], create),
          );
          expect(created).toMatchObject({
            ok: true,
            result: {
              delivery: "new",
              method: "board.task.create",
              task: { revision: "1", state: "ready" },
            },
          });
          const taskId = createdOf(created)?.task.id ?? "";
          expect(records).toEqual([
            signal(BOARD_TASK_AGGREGATE_TYPE, taskId, 1),
          ]);
          const replayed = yield* quiet(
            fixture,
            callOverHttp(origin, [bearer], create),
          );
          expect(replayed).toMatchObject({
            ok: true,
            result: { delivery: "duplicate", task: { id: taskId } },
          });
          expect(createdOf(created)?.receipt).toBeDefined();
          expect(createdOf(replayed)?.receipt).toEqual(
            createdOf(created)?.receipt,
          );
          const excess = {
            ...create,
            parameters: { ...create.parameters, extra: 1 },
          };
          expect(
            yield* quiet(
              fixture,
              Effect.all([
                post(origin, [bearer], excess),
                Effect.map(callOverHttp(origin, [bearer], excess), (payload) =>
                  payload.ok ? payload.result.method : payload.error.code,
                ),
              ]),
            ),
          ).toEqual([400, "frame_invalid"]);
          const tasks = fixture.raw
            .prepare("SELECT COUNT(*) AS n FROM board_tasks")
            .get();
          expect(tasks).toEqual({ n: 1 });
        }),
      ),
  );
});

describe("board create through a Session's own credential", () => {
  it.effect(
    "lets a worker create on its own Workspace's board once per command id, and refuses its priority or another Workspace's board before the command id's answer",
    () =>
      Effect.gen(function* () {
        const { fixture, worker } = yield* workerWithTask;
        const create = (extra: object = {}) =>
          fixture.asSession(worker.credential, {
            method: "board.task.create",
            parameters: {
              commandId: "command_session_create",
              path: "dev",
              text: "Follow up on the review.",
              workspaceId: fixture.workspaceId,
              ...extra,
            },
          });
        const created = yield* create();
        expect(created).toMatchObject({
          ok: true,
          result: {
            delivery: "new",
            method: "board.task.create",
            task: { priority: "normal", revision: "1", state: "ready" },
          },
        });
        expect(yield* create()).toMatchObject({
          ok: true,
          result: { delivery: "duplicate" },
        });
        expect(
          yield* Effect.forEach(
            [{ priority: "high" }, { workspaceId: "workspace_elsewhere" }],
            (extra) => errorOf(create(extra)),
          ),
        ).toEqual(["role_denied", "role_denied"]);
        expect(
          fixture.raw.prepare("SELECT COUNT(*) AS n FROM board_tasks").get(),
        ).toEqual({ n: 2 });
      }).pipe(Effect.scoped),
  );
});

const boardOperator = {
  actorId: ACTOR,
  principal: { id: ACTOR, kind: "person" },
} as const;

describe("board tasks across a Node restart", () => {
  it.effect(
    "lists the same tasks with the same ids, titles, states and revisions when the Node restarts over its database file",
    () =>
      Effect.gen(function* () {
        const node = yield* sessionPrincipalFixture;
        const open = yield* createBoardTask(node, "command_restart_open");
        const dropped = yield* call(node, {
          method: "board.task.create",
          parameters: {
            commandId: "command_restart_dropped",
            path: "dev",
            text: "Drop the legacy login.",
            workspaceId: node.workspaceId,
          },
        });
        yield* call(node, {
          method: "board.task.cancel",
          parameters: {
            commandId: "command_restart_cancel",
            expectedRevision: dropped.task.revision,
            taskId: dropped.task.id,
          },
        });
        const list = {
          method: "board.task.list",
          parameters: { workspaceId: node.workspaceId },
        } as const;
        const before = yield* call(node, list);
        expect(
          before.items.map(({ id, revision, state, title }) => ({
            id,
            revision,
            state,
            title,
          })),
        ).toEqual([
          {
            id: open.id,
            revision: "1",
            state: "ready",
            title: "Fix the login.",
          },
          {
            id: dropped.task.id,
            revision: "2",
            state: "cancelled",
            title: "Drop the legacy login.",
          },
        ]);

        const restarted = yield* node.restart;
        expect(yield* restarted.board.read(boardOperator, list)).toEqual(
          before,
        );
      }).pipe(Effect.scoped),
  );
});
