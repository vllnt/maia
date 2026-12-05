import { it } from "@effect/vitest";
import {
  AGENT_AGGREGATE_TYPE,
  BOARD_AGGREGATE_TYPE,
  BOARD_TASK_AGGREGATE_TYPE,
  BOARD_THREAD_AGGREGATE_TYPE,
  type LocalNodeRequestPayload,
  PAIRING_AGGREGATE_TYPE,
  PROJECT_INSTRUCTIONS_AGGREGATE_TYPE,
  ROUTINE_AGGREGATE_TYPE,
  SESSION_GOAL_TARGET_TYPE,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import {
  errorOf,
  launched,
  sessionOf,
  setGuards,
  startedChild,
} from "./testing/orchestrator.js";
import { sessionPrincipalFixture } from "./testing/session-principal.js";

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
          expect(first).toEqual([agent(1)]);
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
