import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect, Ref, Schema, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { closeApproval, openApproval } from "../../../approval/index.js";
import { makeGoalDatabaseOperations } from "../../../goal/index.js";
import { makeProjectWorkspaceDatabaseOperations } from "../../../project-workspace/index.js";
import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  findPersistedCommand,
  makeObservationCommitSignal,
} from "../../../storage/journal/index.js";
import { migrationOneHundredTwentyEightSql } from "../../../storage/migrations/v120-v129/index.js";
import {
  migrationOneHundredFortyFourSql,
  migrationOneHundredFortyNineSql,
  migrationOneHundredFortyOneSql,
  migrationOneHundredFortySevenSql,
  migrationOneHundredFortySql,
} from "../../../storage/migrations/v140-v149/index.js";
import {
  migrationOneHundredFiftyEightSql,
  migrationOneHundredFiftyThreeSql,
} from "../../../storage/migrations/v150-v159/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../storage/schema/index.js";
import {
  grantTestConnection,
  seedTestConnection,
} from "../../../testing/connection-access.js";
import {
  makeSessionTestDatabase,
  seedSessionTestWorkspace,
  seedTriggersTableSql,
} from "../../../testing/database.js";
import {
  steerUnsupported,
  vendorExecutorRegistry,
} from "../../../testing/executor-registry.js";
import {
  addSessionBindingSequenceSql,
  addSessionExecutorSettingsSql,
  dropProjectArchivedAtSql,
  dropSessionBindingSequenceSql,
  dropSessionExecutorSettingsSql,
  dropSessionPinnedAtSql,
  dropSessionSwitchFenceSql,
  dropSessionUsageLimitSql,
  dropTurnResumesSql,
  dropTurnUsageRecordSql,
} from "../../../testing/legacy-session.js";
import { makeReadySession } from "../../../testing/ready-session.js";
import { makePreviewProofs } from "../../preview-proof/index.js";
import { insertSessionExecutorBinding } from "../../storage/executor/index.js";
import {
  claimQueuedSessionActivation,
  completeSessionActivation,
  createSession,
  readSession,
  sessionCreateRequestDigest,
  sessionRuntimeProfile,
  sessionStartRequestDigest,
  showSession,
  startSession,
} from "../../storage/index.js";
import { sendTurnRequest } from "../../turn/application/index.js";
import {
  checkTurnSend,
  claimNextQueuedTurn,
  completeTurn,
  failTurn,
  interruptTurn,
  markTurnRunning,
  sendTurn,
  showTurn,
  turnSendRequestDigest,
} from "../../turn/storage/index.js";
import {
  CHILD_WAKE_BATCH,
  type ChildTurnSettledState,
  makeChildWakeDatabaseOperations,
  MAX_WAITING_CHILD_WAKES,
  PARENT_ARCHIVED_CODE,
} from "../storage/index.js";

import {
  parentWakeCommandId,
  type ParentWakeServices,
  sendPendingChildWakes,
  startParentWakes,
} from "./index.js";

const AT = "2026-08-10T08:00:10.000Z";
const CHILD_WORDS = "child-only words that must not reach the parent";

const unexpected = () =>
  Effect.fail(
    makeNodeRuntimeError("internal_error", "The test took an unexpected path."),
  );

const read = <TValue>(
  operation: () => TValue,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(error, "storage_failed", "The read failed."),
    try: operation,
  });

/** The Node's turn path and wake rows over one real database, as the Node composes them. */
const servicesFor = (database: DatabaseSync): ParentWakeServices => ({
  database: {
    ...makeChildWakeDatabaseOperations({
      database,
      semaphore: Semaphore.makeUnsafe(1),
    }),
    acknowledgeTurnInterrupt: unexpected,
    cancelTurn: unexpected,
    checkTurnSend: (parameters) =>
      read(() => {
        checkTurnSend(database, { parameters }, AT);
      }),
    claimPreparedTurnInterrupt: unexpected,
    commit: unexpected,
    editTurn: unexpected,
    fenceTurnInterruptUnknown: unexpected,
    findCommand: (input) => read(() => findPersistedCommand(database, input)),
    prepareTurnInterrupt: unexpected,
    previewProofs: makePreviewProofs(),
    promoteTurn: unexpected,
    readSessionIdentity: (sessionId) =>
      read(() => sessionRuntimeProfile(readSession(database, sessionId))),
    readTurnInterrupt: unexpected,
    readTurnQueue: unexpected,
    sendTurn: (input) => read(() => sendTurn(database, input, AT)),
    settleTurnInterrupt: unexpected,
    showSession: (sessionId) => read(() => showSession(database, sessionId)),
    showTurn: (turnId) => read(() => showTurn(database, turnId)),
    spendGoalBudget: makeGoalDatabaseOperations({
      database,
      previewProofs: makePreviewProofs(),
      semaphore: Semaphore.makeUnsafe(1),
    }).spendGoalBudget,
  },
  executors: vendorExecutorRegistry({
    activateSession: unexpected,
    interruptRunningTurn: unexpected,
    observeSessions: Effect.succeed([]),
    steerRunningTurn: steerUnsupported,
    stopSession: unexpected,
    wakeSession: () => Effect.void,
  }),
  pi: { interruptRunningTurn: unexpected, wakeSession: () => Effect.void },
});

/** One pass of a Node's wake sender, with the cursor a Node holds from its start. */
const sender = (database: DatabaseSync) =>
  sendPendingChildWakes(servicesFor(database), Ref.makeUnsafe(0));

const linkChild = (database: DatabaseSync, child: string, parent: string) =>
  database
    .prepare(
      `INSERT INTO session_delegations(child_session_id, parent_session_id,
        bound_host_authority, created_at) VALUES (?, ?, 0, ?)`,
    )
    .run(child, parent, AT);

/** One more child of `parent`, linked by a delegation. */
const addChild = (database: DatabaseSync, parent: string, suffix: string) => {
  const child = makeReadySession(database, suffix);
  linkChild(database, child, parent);
  return child;
};

/** A parent, opted in or not, and one child linked to it by a delegation. */
const makeFamily = (options: { readonly optIn: boolean }) => {
  const database = makeSessionTestDatabase();
  const parent = makeReadySession(database, "", {
    wakeOnChildSettle: options.optIn,
  });
  const child = makeReadySession(database, "_child");
  linkChild(database, child, parent);
  return { child, database, parent };
};

let turnCount = 0;

/** Runs one child turn to the end `state` names; returns its ID. */
const settleChildTurn = (
  database: DatabaseSync,
  child: string,
  state: ChildTurnSettledState,
): string => {
  turnCount += 1;
  const parameters = {
    commandId: `command_child_turn_${String(turnCount)}`,
    expectedRevision: readSession(database, child).revision,
    input: { text: `Prompt with ${CHILD_WORDS}`, type: "text" },
    sessionId: child,
  } as const;
  const { turn } = sendTurn(
    database,
    {
      actorId: "actor_local_user",
      parameters,
      requestDigest: turnSendRequestDigest(parameters),
    },
    AT,
  );
  claimNextQueuedTurn(database, child, AT);
  markTurnRunning(
    database,
    { runtimeTurnId: `runtime_${String(turnCount)}`, turnId: turn.id },
    AT,
  );
  if (state === "completed")
    completeTurn(
      database,
      { responseText: `Answer with ${CHILD_WORDS}`, turnId: turn.id },
      AT,
    );
  else if (state === "interrupted") interruptTurn(database, turn.id, AT);
  else
    failTurn(
      database,
      {
        reason: state === "failed" ? "runtime_failed" : "runtime_exited",
        state,
        turnId: turn.id,
      },
      AT,
    );
  return turn.id;
};

/** Opens a question or a command approval for the child; returns its ID. */
const ask = (
  database: DatabaseSync,
  child: string,
  kind: "command" | "question",
): string => {
  turnCount += 1;
  const approvalId = `approval_${String(turnCount)}`;
  openApproval(
    database,
    {
      approvalId,
      executor: "codex-cli",
      forSessionOffered: false,
      kind,
      sessionId: child,
      summary: `Ask with ${CHILD_WORDS}`,
      turnId: "turn_x",
      workspaceId: "workspace_01",
      ...(kind === "question"
        ? {
            options: [
              { label: "main", optionId: "option_1" },
              { label: "next", optionId: "option_2" },
            ],
          }
        : {}),
    },
    { expiresAt: "2026-08-10T09:00:10.000Z", now: AT },
  );
  return approvalId;
};

/** `count` more opted-in parents, each with one wake waiting from a child of its own. */
const makeWaitingParents = (
  database: DatabaseSync,
  label: string,
  count: number,
): readonly string[] =>
  Array.from({ length: count }, (_, index) => {
    const suffix = `_${label}_${String(index)}`;
    const parent = makeReadySession(database, `${suffix}_parent`, {
      wakeOnChildSettle: true,
    });
    settleChildTurn(
      database,
      addChild(database, parent, `${suffix}_child`),
      "completed",
    );
    return parent;
  });

const activationCopySchema = Schema.Struct({
  commandId: Schema.String,
  runtimeSessionId: Schema.String,
  threadId: Schema.String,
  version: Schema.String,
  workingDirectory: Schema.String,
});

const bindLimitedParent = (
  database: DatabaseSync,
  sessionId: string,
  connectionId: string,
): void => {
  insertSessionExecutorBinding(database, {
    executor: { connectionId, kind: "codex-cli" },
    recordedAt: AT,
    sessionId,
  });
  const activation = Schema.decodeUnknownSync(activationCopySchema)(
    database
      .prepare(
        `DELETE FROM session_runtime_activations WHERE session_id = ?
         RETURNING command_id AS commandId, working_directory AS workingDirectory,
           runtime_thread_id AS threadId, runtime_session_id AS runtimeSessionId,
           executable_version AS version`,
      )
      .get(sessionId),
  );
  database
    .prepare(
      "UPDATE sessions SET runtime = 'codex', profile = 'codex' WHERE session_id = ?",
    )
    .run(sessionId);
  database
    .prepare(
      `INSERT INTO session_runtime_activations(session_id, command_id, runtime,
         profile, status, working_directory, runtime_thread_id, runtime_session_id,
         executable_version, created_at, updated_at)
       VALUES (?, ?, 'codex', 'codex', 'ready', ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      sessionId,
      activation.commandId,
      activation.workingDirectory,
      activation.threadId,
      activation.runtimeSessionId,
      activation.version,
      AT,
      AT,
    );
};

/** Running parents on a limited account, one wake turn waiting each: one more than a pass sends. */
const makeLimitedParents = (database: DatabaseSync): readonly string[] => {
  const limited = makeWaitingParents(database, "limited", CHILD_WAKE_BATCH + 1);
  const connectionId = seedTestConnection(database, "limited", {
    maxConcurrentSessions: 16,
  });
  grantTestConnection(database, connectionId, {
    id: "project_01",
    kind: "project",
  });
  database
    .prepare(
      `UPDATE connections SET limited_until = '2099-01-01T00:00:00.000Z',
        revision = revision + 1 WHERE connection_id = ?`,
    )
    .run(connectionId);
  limited.forEach((sessionId) => {
    bindLimitedParent(database, sessionId, connectionId);
  });
  return limited;
};

const parentTurnRow = Schema.Struct({
  actorId: Schema.String,
  commandId: Schema.String,
  state: Schema.String,
  text: Schema.String,
  turnId: Schema.String,
});

/** The turns queued on a Session, with the actor whose command queued each. */
const turnsOf = (database: DatabaseSync, sessionId: string) =>
  database
    .prepare(
      `SELECT t.turn_id AS turnId, t.command_id AS commandId, t.state,
        t.input_text AS text, r.actor_id AS actorId
      FROM session_turns t JOIN command_receipts r ON r.command_id = t.command_id
      WHERE t.session_id = ? ORDER BY t.sequence`,
    )
    .all(sessionId)
    .map((row) => Schema.decodeUnknownSync(parentTurnRow)(row));

const wakeRow = Schema.Struct({
  outcome: Schema.String,
  turnState: Schema.String,
  wakeTurnId: Schema.NullOr(Schema.String),
});

const wakesOf = (database: DatabaseSync, parent: string) =>
  database
    .prepare(
      `SELECT outcome,
        COALESCE(json_extract(detail_json, '$.turnState'), '') AS turnState,
        wake_turn_id AS wakeTurnId
      FROM trigger_fires WHERE session_id = ? ORDER BY rowid`,
    )
    .all(parent)
    .map((row) => Schema.decodeUnknownSync(wakeRow)(row));

describe("parent wake (SELF-3)", () => {
  it.effect(
    "queues one turn on an opted-in parent for its children's ended turns, naming each child, turn and state alone",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        expect(showSession(database, parent).session.wakeOnChildSettle).toBe(
          true,
        );
        const states = [
          "completed",
          "failed",
          "interrupted",
          "outcome-unknown",
        ] as const;
        const children = [
          child,
          ...states
            .slice(1)
            .map((_, index) =>
              addChild(database, parent, `_c${String(index)}`),
            ),
        ];
        const childTurns = states.map((state, index) =>
          settleChildTurn(database, children[index] ?? "", state),
        );
        yield* sender(database);

        const wakes = turnsOf(database, parent);
        expect(wakes).toEqual([
          expect.objectContaining({
            actorId: `actor_node-automation_parent-wake_${child}`,
            commandId: parentWakeCommandId(childTurns[0] ?? ""),
            state: "queued",
          }),
        ]);
        const text = wakes[0]?.text ?? "";
        states.forEach((state, index) => {
          expect(text).toContain(`Child Session: ${children[index] ?? ""}`);
          expect(text).toContain(`Turn: ${childTurns[index] ?? ""}`);
          expect(text).toContain(`State: ${state}`);
        });
        expect(text).not.toContain(CHILD_WORDS);
        expect(wakesOf(database, parent)).toEqual(
          states.map((turnState) => ({
            outcome: "delivered",
            turnState,
            wakeTurnId: wakes[0]?.turnId,
          })),
        );
        yield* sender(database);
        expect(turnsOf(database, parent)).toHaveLength(1);
        database.close();
      }),
  );

  it.effect(
    "wakes the parent once when a child asks a question, naming the request and never its text",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        const approvalId = ask(database, child, "question");
        yield* sender(database);
        yield* sender(database);
        const wakes = turnsOf(database, parent);
        expect(wakes).toHaveLength(1);
        expect(wakes[0]?.text).toContain("A child Session asks a question.");
        expect(wakes[0]?.text).toContain(`Question: ${approvalId}`);
        expect(wakes[0]?.text).toContain("approval_respond");
        expect(wakes[0]?.text).not.toContain(CHILD_WORDS);
        expect(wakesOf(database, parent)).toEqual([
          {
            outcome: "delivered",
            turnState: "",
            wakeTurnId: wakes[0]?.turnId,
          },
        ]);
        database.close();
      }),
  );

  it.effect(
    "wakes the parent once when a child waits on an approval, saying a person decides it",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        const approvalId = ask(database, child, "command");
        yield* sender(database);
        const wakes = turnsOf(database, parent);
        expect(wakes).toHaveLength(1);
        expect(wakes[0]?.text).toContain(`Approval: ${approvalId}`);
        expect(wakes[0]?.text).toContain("A person decides it");
        expect(wakes[0]?.text).not.toContain(CHILD_WORDS);
        database.close();
      }),
  );

  it.effect(
    "sends nothing for a question answered or cancelled before its wake went",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        const approvalId = ask(database, child, "question");
        closeApproval(database, {
          approvalId,
          now: AT,
          reason: "turn_ended",
          status: "cancelled",
        });
        yield* sender(database);
        expect(turnsOf(database, parent)).toEqual([]);
        expect(wakesOf(database, parent).map(({ outcome }) => outcome)).toEqual(
          ["refused"],
        );
        database.close();
      }),
  );

  it.effect(
    "sends a turn end that coalesced behind a question cancelled before its wake went",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        const setState = (state: string) =>
          database
            .prepare("UPDATE sessions SET state = ? WHERE session_id = ?")
            .run(state, parent);
        setState("stopped");
        const approvalId = ask(database, child, "question");
        const childTurn = settleChildTurn(database, child, "failed");
        closeApproval(database, {
          approvalId,
          now: AT,
          reason: "turn_ended",
          status: "cancelled",
        });
        setState("running");

        yield* sender(database);

        const turns = turnsOf(database, parent);
        expect(turns).toHaveLength(1);
        expect(turns[0]?.text).toContain(`Turn: ${childTurn}`);
        expect(turns[0]?.text).not.toContain("Question:");
        expect(wakesOf(database, parent).map(({ outcome }) => outcome)).toEqual(
          ["refused", "delivered"],
        );
        database.close();
      }),
  );

  it.effect(
    "sends a turn end that coalesced behind a wake turn the queue ended before it ran",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        ask(database, child, "question");
        yield* sender(database);
        const [wake] = turnsOf(database, parent);
        const childTurn = settleChildTurn(database, child, "failed");
        database
          .prepare(
            `UPDATE session_turns SET state = 'failed',
              failure_reason = 'turn_rejected' WHERE turn_id = ?`,
          )
          .run(wake?.turnId ?? "");

        yield* sender(database);

        const turns = turnsOf(database, parent);
        expect(turns).toHaveLength(2);
        expect(turns[1]?.text).toContain(`Turn: ${childTurn}`);
        database.close();
      }),
  );

  it.effect(
    "tells the parent to read every child's requests, since the cap leaves a child unnamed",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        ask(database, child, "question");
        yield* sender(database);
        const [wake] = turnsOf(database, parent);
        expect(wake?.text).toContain("a child past the 4 waiting wakes");
        expect(wake?.text).toContain(
          "maia session list --parent <your-session-id>",
        );
        database.close();
      }),
  );

  it.effect(
    "queues only the wake on a parent with a goal: the goal rides on that turn, never on a turn of its own",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        database
          .prepare(
            `INSERT INTO session_goals(session_id, revision, text, digest,
              set_at, updated_at, budget_unit, budget_limit)
            VALUES (?, 1, 'Coordinate the children.', ?, ?, ?, 'turns', 3)`,
          )
          .run(parent, `sha256:${"0".repeat(64)}`, AT, AT);
        settleChildTurn(database, child, "completed");
        ask(database, addChild(database, parent, "_asker"), "question");
        yield* sender(database);
        const turns = turnsOf(database, parent);
        expect(turns).toHaveLength(1);
        expect(turns[0]?.text.startsWith("[Maia parent wake]")).toBe(true);
        expect(turns[0]?.text).not.toContain("maia-goal");
        database.close();
      }),
  );

  it.effect("wakes no parent that opted out", () =>
    Effect.gen(function* () {
      const { child, database, parent } = makeFamily({ optIn: false });
      expect(
        showSession(database, parent).session.wakeOnChildSettle,
      ).toBeUndefined();
      settleChildTurn(database, child, "completed");
      settleChildTurn(database, child, "failed");
      yield* sender(database);
      expect(turnsOf(database, parent)).toEqual([]);
      expect(wakesOf(database, parent)).toEqual([]);
      database.close();
    }),
  );

  it.effect(
    "never wakes twice after a restart, even when the Node stopped between the send and its mark",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        settleChildTurn(database, child, "completed");
        yield* sender(database);
        const [first] = turnsOf(database, parent);
        // The mark the stopped Node never wrote.
        database
          .prepare(
            "UPDATE trigger_fires SET outcome = 'pending', wake_turn_id = NULL",
          )
          .run();

        const restarted = sender(database);
        yield* restarted;
        yield* restarted;

        expect(turnsOf(database, parent)).toEqual([first]);
        expect(wakesOf(database, parent)).toEqual([
          {
            outcome: "delivered",
            turnState: "completed",
            wakeTurnId: first?.turnId,
          },
        ]);
        database.close();
      }),
  );

  it.effect(
    "never wakes twice when a new wake arrives between a send and its mark: the sent batch keeps its turn, the new one gets the next",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        settleChildTurn(database, child, "completed");
        yield* sender(database);
        const [first] = turnsOf(database, parent);
        database
          .prepare(
            "UPDATE trigger_fires SET outcome = 'pending', wake_turn_id = NULL",
          )
          .run();
        ask(database, addChild(database, parent, "_late"), "question");

        yield* sender(database);
        yield* sender(database);

        const turns = turnsOf(database, parent);
        expect(turns).toHaveLength(2);
        expect(turns[0]).toEqual(first);
        expect(turns[1]?.text).toContain("Question:");
        expect(turns[1]?.text).not.toContain("Turn:");
        database.close();
      }),
  );

  it.effect(
    "coalesces a child's later events while its wake waits and caps the parent's waiting wakes of every reason",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        settleChildTurn(database, child, "completed");
        ask(database, child, "question");
        const others = Array.from(
          { length: MAX_WAITING_CHILD_WAKES },
          (_, index) => addChild(database, parent, `_other_${String(index)}`),
        );
        others.forEach((other, index) => {
          if (index % 2 === 0) ask(database, other, "command");
          else settleChildTurn(database, other, "failed");
        });
        expect(wakesOf(database, parent).map(({ outcome }) => outcome)).toEqual(
          [
            "pending",
            "coalesced",
            ...Array.from(
              { length: MAX_WAITING_CHILD_WAKES - 1 },
              () => "pending",
            ),
            "capped",
          ],
        );
        yield* sender(database);
        expect(turnsOf(database, parent)).toHaveLength(1);

        // The queued wake still waits, so the cap holds a later end too.
        settleChildTurn(
          database,
          addChild(database, parent, "_after"),
          "failed",
        );
        yield* sender(database);
        expect(turnsOf(database, parent)).toHaveLength(1);
        expect(wakesOf(database, parent).at(-1)?.outcome).toBe("capped");
        database.close();
      }),
  );

  it.effect(
    "delivers a running parent's wake within two passes behind more than a batch of wakes whose parents cannot take a turn",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        const stuckParents = makeWaitingParents(
          database,
          "stuck",
          CHILD_WAKE_BATCH + 1,
        );
        const [archived, ...stopped] = stuckParents;
        stuckParents.forEach((stuck) =>
          database
            .prepare(
              "UPDATE sessions SET state = 'stopped' WHERE session_id = ?",
            )
            .run(stuck),
        );
        database
          .prepare("UPDATE sessions SET archived_at = ? WHERE session_id = ?")
          .run(AT, archived ?? "");
        expect(stuckParents.length).toBeGreaterThan(CHILD_WAKE_BATCH);
        settleChildTurn(database, child, "completed");

        const pass = sender(database);
        yield* pass;
        yield* pass;

        expect(turnsOf(database, parent)).toHaveLength(1);
        expect(wakesOf(database, parent).map(({ outcome }) => outcome)).toEqual(
          ["delivered"],
        );
        expect(
          wakesOf(database, archived ?? "").map(({ outcome }) => outcome),
        ).toEqual(["refused"]);
        stopped.forEach((stuck) => {
          expect(turnsOf(database, stuck)).toEqual([]);
          expect(
            wakesOf(database, stuck).every(
              ({ outcome }) => outcome === "pending",
            ),
          ).toBe(true);
        });
        database.close();
      }),
  );

  it.effect(
    "delivers a ready parent's wake within two passes behind more than a batch of wakes the queue refuses to retry later",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        const limited = makeLimitedParents(database);
        expect(limited.length).toBeGreaterThan(CHILD_WAKE_BATCH);
        const probed = limited[0] ?? "";
        const refusal = yield* Effect.flip(
          read(() => {
            checkTurnSend(
              database,
              {
                parameters: {
                  commandId: "command_probe_limited",
                  expectedRevision: readSession(database, probed).revision,
                  input: { text: "wake", type: "text" },
                  sessionId: probed,
                },
              },
              AT,
            );
          }),
        );
        expect(refusal).toMatchObject({ code: "saturated", retryable: true });
        settleChildTurn(database, child, "completed");

        const pass = sender(database);
        yield* pass;
        yield* pass;

        expect(turnsOf(database, parent)).toHaveLength(1);
        expect(wakesOf(database, parent).map(({ outcome }) => outcome)).toEqual(
          ["delivered"],
        );
        limited.forEach((sessionId) => {
          expect(turnsOf(database, sessionId)).toEqual([]);
          expect(
            wakesOf(database, sessionId).map(({ outcome }) => outcome),
          ).toEqual(["pending"]);
        });
        database.close();
      }),
  );

  it.effect(
    "spends no goal turn on a wake the turn queue refuses because the parent's runtime is not ready",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        database
          .prepare(
            `INSERT INTO session_goals(session_id, revision, text, digest,
              set_at, updated_at, budget_unit, budget_limit)
            VALUES (?, 1, 'Coordinate the children.', ?, ?, ?, 'turns', 3)`,
          )
          .run(parent, `sha256:${"0".repeat(64)}`, AT, AT);
        database
          .prepare(
            "UPDATE session_runtime_activations SET status = 'recovering' WHERE session_id = ?",
          )
          .run(parent);
        const childTurnId = settleChildTurn(database, child, "completed");
        const services = servicesFor(database);
        const send = sendTurnRequest(
          services,
          {
            method: "turn.send",
            parameters: {
              commandId: parentWakeCommandId(childTurnId),
              expectedRevision: readSession(database, parent).revision,
              input: { text: "wake", type: "text" },
              sessionId: parent,
            },
          },
          `actor_node-automation_parent-wake_${child}`,
        );

        const refusals = yield* Effect.forEach([1, 2, 3, 4], () =>
          Effect.flip(send),
        );

        expect(
          refusals.map(({ code, retryable }) => ({ code, retryable })),
        ).toEqual(
          refusals.map(() => ({ code: "storage_conflict", retryable: true })),
        );
        expect(
          database
            .prepare(
              "SELECT budget_used AS used, state FROM session_goals WHERE session_id = ?",
            )
            .get(parent),
        ).toEqual({ state: "active", used: 0 });
        database.close();
      }),
  );

  it.effect("delivers a wake once the journal commits the child's end", () =>
    Effect.gen(function* () {
      const { child, database, parent } = makeFamily({ optIn: true });
      const signal = yield* makeObservationCommitSignal(database);
      yield* Effect.forkScoped(startParentWakes(servicesFor(database), signal));
      yield* Effect.yieldNow;
      settleChildTurn(database, child, "completed");
      const delivered = Effect.suspend(() =>
        turnsOf(database, parent).length === 1
          ? Effect.void
          : Effect.fail("not yet"),
      );
      yield* delivered.pipe(
        Effect.tapError(() => Effect.yieldNow),
        Effect.retry({ times: 200 }),
      );
      expect(turnsOf(database, parent)).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "delivers a ready parent's wake behind more than a batch of refused-for-now wakes after one commit, then waits",
    () =>
      Effect.gen(function* () {
        const { child, database, parent } = makeFamily({ optIn: true });
        const signal = yield* makeObservationCommitSignal(database);
        const services = servicesFor(database);
        const listings = yield* Ref.make(0);
        const counted: ParentWakeServices = {
          ...services,
          database: {
            ...services.database,
            listPendingChildWakes: (afterRowId) =>
              Ref.update(listings, (count) => count + 1).pipe(
                Effect.andThen(
                  services.database.listPendingChildWakes(afterRowId),
                ),
              ),
          },
        };
        yield* Effect.forkScoped(startParentWakes(counted, signal));
        yield* Effect.yieldNow;
        expect(yield* Ref.get(listings)).toBe(1);

        // One synchronous burst: the signal wakes the sender once for it all.
        const limited = makeLimitedParents(database);
        settleChildTurn(database, child, "completed");

        const delivered = Effect.suspend(() =>
          turnsOf(database, parent).length === 1
            ? Effect.void
            : Effect.fail("not yet"),
        );
        yield* delivered.pipe(
          Effect.tapError(() => Effect.yieldNow),
          Effect.retry({ times: 200 }),
        );
        const settle = Effect.forEach(
          Array.from({ length: 200 }),
          () => Effect.yieldNow,
          { discard: true },
        );
        yield* settle;
        const afterDelivery = yield* Ref.get(listings);
        yield* settle;

        expect(yield* Ref.get(listings)).toBe(afterDelivery);
        // The start pass, two passes for the 18 wake batches, and at most two
        // for the commit the delivery itself made.
        expect(afterDelivery).toBeLessThanOrEqual(5);
        limited.forEach((sessionId) => {
          expect(turnsOf(database, sessionId)).toEqual([]);
        });
      }).pipe(Effect.scoped),
  );
});

/** The schema before event subscriptions (SUB-1): its wakes sit in `session_child_wakes`. */
const PRE_SUBSCRIPTION_VERSION = 125;

/**
 * A store at the schema before subscriptions, as a Node stopped on it left
 * it: an opted-in parent with two children; the wake of child A was in a
 * batch whose turn the send queued before the stop, and the wake of child B
 * was pending behind it. The test writes the rows as that schema's Node
 * wrote them.
 */
const makeStoppedPreSubscriptionStore = () => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, PRE_SUBSCRIPTION_VERSION, AT);
  // Today's Session code also reads later metadata; the upgrade drops it
  // again before its migrations add it.
  database.exec(migrationOneHundredTwentyEightSql);
  database.exec(addSessionExecutorSettingsSql);
  database.exec(migrationOneHundredFortySql);
  database.exec(migrationOneHundredFortyOneSql);
  database.exec(migrationOneHundredFortyFourSql);
  database.exec(migrationOneHundredFortySevenSql);
  database.exec(migrationOneHundredFortyNineSql);
  database.exec(seedTriggersTableSql);
  database.exec(migrationOneHundredFiftyThreeSql);
  database.exec(migrationOneHundredFiftyEightSql);
  database.exec(addSessionBindingSequenceSql);
  seedSessionTestWorkspace(database, {
    projectId: "project_01",
    revision: 2n,
    workspaceId: "workspace_01",
  });
  const parent = makeReadySession(database, "", { wakeOnChildSettle: true });
  const a = addChild(database, parent, "_upgrade_a");
  const b = addChild(database, parent, "_upgrade_b");
  const queue = (sessionId: string, commandId: string, text: string) => {
    const parameters = {
      commandId,
      expectedRevision: readSession(database, sessionId).revision,
      input: { text, type: "text" },
      sessionId,
    } as const;
    return sendTurn(
      database,
      {
        actorId: "actor_local_user",
        parameters,
        requestDigest: turnSendRequestDigest(parameters),
      },
      AT,
    ).turn.id;
  };
  const turnA = queue(a, "command_upgrade_a", "Work");
  const turnB = queue(b, "command_upgrade_b", "Work");
  const insert = database.prepare(
    `INSERT INTO session_child_wakes(wake_key, reason, child_turn_id,
      child_session_id, parent_session_id, turn_state, outcome, batch_key,
      created_at, updated_at)
      VALUES (?, 'turn', ?, ?, ?, 'completed', 'pending', NULLIF(?, ''), ?, ?)`,
  );
  insert.run(turnA, turnA, a, parent, turnA, AT, AT);
  insert.run(turnB, turnB, b, parent, "", AT, AT);
  const inFlight = queue(
    parent,
    parentWakeCommandId(turnA),
    "[Maia parent wake]",
  );
  return { database, inFlight, parent, turnA, turnB };
};

describe("parent wakes across the upgrade to subscriptions (SUB-1)", () => {
  it.effect(
    "delivers each wake a stopped Node left once: the in-flight batch keeps the turn it queued, the pending one gets one new turn",
    () =>
      Effect.gen(function* () {
        const { database, inFlight, parent, turnA, turnB } =
          makeStoppedPreSubscriptionStore();

        database.exec(dropSessionPinnedAtSql);
        database.exec(dropSessionExecutorSettingsSql);
        database.exec(dropTurnUsageRecordSql);
        database.exec(dropTurnResumesSql);
        database.exec(dropSessionUsageLimitSql);
        database.exec(`DROP TABLE session_background_marks;
          DROP TABLE triggers;
          DROP TABLE session_tool_selections;
          DROP TABLE mcp_server_previews;
          DROP TABLE mcp_servers;`);
        database.exec(dropProjectArchivedAtSql);
        database.exec(dropSessionBindingSequenceSql);
        database.exec(dropSessionSwitchFenceSql);
        applyMigrations(database, LATEST_SCHEMA_VERSION, AT);
        yield* sender(database);
        yield* sender(database);
        yield* sender(database);

        const turns = turnsOf(database, parent);
        expect(turns.map(({ commandId }) => commandId)).toEqual([
          parentWakeCommandId(turnA),
          parentWakeCommandId(turnB),
        ]);
        expect(turns[0]?.turnId).toBe(inFlight);
        expect(turns[1]?.text).toContain(`Turn: ${turnB}`);
        expect(turns[1]?.text).not.toContain(turnA);
        expect(wakesOf(database, parent)).toEqual([
          {
            outcome: "delivered",
            turnState: "completed",
            wakeTurnId: inFlight,
          },
          {
            outcome: "delivered",
            turnState: "completed",
            wakeTurnId: turns[1]?.turnId,
          },
        ]);
        database.close();
      }),
  );
});

const makeReadyChild = (
  database: DatabaseSync,
  parentSessionId: string,
  suffix: string,
): string => {
  const createParameters = {
    commandId: `command_tree_create${suffix}`,
    expectedRevision: "0",
    workspaceId: "workspace_01",
  } as const;
  const sessionId = createSession(
    database,
    {
      actorId: "actor_local_user",
      parameters: createParameters,
      parentSessionId,
      requestDigest: sessionCreateRequestDigest(createParameters),
    },
    AT,
  ).session.id;
  const startParameters = {
    commandId: `command_tree_start${suffix}`,
    expectedRevision: "1",
    sessionId,
  } as const;
  startSession(
    database,
    {
      actorId: "actor_local_user",
      maximumActiveSessions: 64,
      parameters: startParameters,
      provider: {
        model: "openai-codex/gpt-5.5",
        poolId: "pool_default",
        providerId: "openai-codex",
      },
      requestDigest: sessionStartRequestDigest(startParameters),
    },
    AT,
  );
  claimQueuedSessionActivation(database, sessionId, AT);
  completeSessionActivation(
    database,
    {
      executableVersion: "0.147.0",
      runtimeSessionId: `runtime_session_tree${suffix}`,
      runtimeThreadId: `runtime_thread_tree${suffix}`,
      sessionId,
    },
    AT,
  );
  return sessionId;
};

const makeThreeLevelTree = () => {
  const database = makeSessionTestDatabase();
  const root = makeReadySession(database, "", { wakeOnChildSettle: true });
  const middle = makeReadyChild(database, root, "_mid");
  const leaf = makeReadyChild(database, middle, "_leaf");
  return { database, leaf, middle, root };
};

const completeQueuedTurn = (database: DatabaseSync, sessionId: string) => {
  const claimed = claimNextQueuedTurn(database, sessionId, AT);
  if (claimed === undefined) throw new Error("Expected a queued turn.");
  markTurnRunning(
    database,
    { runtimeTurnId: `runtime_bubble_${claimed.id}`, turnId: claimed.id },
    AT,
  );
  completeTurn(
    database,
    { responseText: "Handled wake.", turnId: claimed.id },
    AT,
  );
  return claimed.id;
};

describe("multi-hop durable parent wakes (depth 3 -> 2 -> 1)", () => {
  it.effect(
    "bubbles one hop at a time (depth 3 -> 2 -> 1) with idempotent replay of exactly one queued turn per hop",
    () =>
      Effect.gen(function* () {
        const { database, leaf, middle, root } = makeThreeLevelTree();
        const leafTurn = settleChildTurn(database, leaf, "completed");

        // Hop 1 (depth 3 -> 2): middle wakes once; root has no turns yet.
        yield* sender(database);
        yield* sender(database);
        const [middleWake] = turnsOf(database, middle);
        expect(turnsOf(database, middle)).toHaveLength(1);
        expect(middleWake?.text).toContain(`Child Session: ${leaf}`);
        expect(middleWake?.text).toContain(`Turn: ${leafTurn}`);
        expect(turnsOf(database, root)).toEqual([]);

        // Simulate crash between queueing middle's turn and recording delivery: replay queues no duplicate.
        database
          .prepare(
            "UPDATE trigger_fires SET outcome = 'pending', wake_turn_id = NULL WHERE session_id = ?",
          )
          .run(middle);
        yield* sender(database);
        yield* sender(database);
        expect(turnsOf(database, middle)).toEqual([middleWake]);
        expect(turnsOf(database, root)).toEqual([]);

        // Middle runs and settles its wake turn -> Hop 2 (depth 2 -> 1) wakes root once.
        const middleTurn = completeQueuedTurn(database, middle);
        yield* sender(database);
        yield* sender(database);
        const [rootWake] = turnsOf(database, root);
        expect(turnsOf(database, root)).toHaveLength(1);
        expect(rootWake?.text).toContain(`Child Session: ${middle}`);
        expect(rootWake?.text).toContain(`Turn: ${middleTurn}`);
        expect(rootWake?.text).not.toContain(`Turn: ${leafTurn}`);

        // Replay hop 2 after simulated crash between send and delivery mark: still one queued turn.
        database
          .prepare(
            "UPDATE trigger_fires SET outcome = 'pending', wake_turn_id = NULL WHERE session_id = ?",
          )
          .run(root);
        yield* sender(database);
        yield* sender(database);
        expect(turnsOf(database, root)).toEqual([rootWake]);
        database.close();
      }),
  );

  it.effect(
    "keeps a wake pending while the intermediate parent is stopped, then delivers and bubbles after resume",
    () =>
      Effect.gen(function* () {
        const { database, leaf, middle, root } = makeThreeLevelTree();
        database
          .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
          .run(middle);
        settleChildTurn(database, leaf, "completed");

        yield* sender(database);
        yield* sender(database);
        expect(turnsOf(database, middle)).toEqual([]);
        expect(wakesOf(database, middle).map(({ outcome }) => outcome)).toEqual(
          ["pending"],
        );
        expect(turnsOf(database, root)).toEqual([]);

        // Resuming the intermediate parent allows its pending wake to deliver and then bubble up.
        database
          .prepare("UPDATE sessions SET state = 'running' WHERE session_id = ?")
          .run(middle);
        yield* sender(database);
        expect(turnsOf(database, middle)).toHaveLength(1);
        expect(wakesOf(database, middle).map(({ outcome }) => outcome)).toEqual(
          ["delivered"],
        );

        completeQueuedTurn(database, middle);
        yield* sender(database);
        expect(turnsOf(database, root)).toHaveLength(1);
        database.close();
      }),
  );

  it.effect(
    "refuses a pending wake on an archived parent and refuses Project archive while a depth-3 descendant is live",
    () =>
      Effect.gen(function* () {
        const { database, leaf, middle, root } = makeThreeLevelTree();
        database
          .prepare(
            "UPDATE sessions SET state = 'stopped', archived_at = ? WHERE session_id = ?",
          )
          .run(AT, middle);
        database
          .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
          .run(root);
        settleChildTurn(database, leaf, "completed");

        yield* sender(database);
        expect(turnsOf(database, middle)).toEqual([]);
        expect(turnsOf(database, root)).toEqual([]);
        const fire = database
          .prepare(
            "SELECT outcome, refusal_code AS refusalCode FROM trigger_fires WHERE session_id = ?",
          )
          .get(middle);
        expect(fire).toEqual({
          outcome: "refused",
          refusalCode: PARENT_ARCHIVED_CODE,
        });

        // Leaf (depth 3) is still running, so archiving the Project refuses even though root and middle stopped.
        yield* TestClock.setTime(Date.parse("2026-08-10T08:01:00.000Z"));
        const projectOps = makeProjectWorkspaceDatabaseOperations(
          database,
          Semaphore.makeUnsafe(1),
        );
        const { project } = yield* projectOps.showProject("project_01");
        const projectArchiveRefusal = yield* Effect.flip(
          projectOps.executeProjectMetadataRequest("actor_local_user", {
            method: "project.archive.preview",
            parameters: {
              commandId: "command_archive_live_leaf",
              expectedRevision: project.revision,
              projectId: "project_01",
            },
          }),
        );
        expect(projectArchiveRefusal).toMatchObject({
          code: "storage_conflict",
          message: expect.stringContaining(leaf),
        });
        database.close();
      }),
  );

  it.effect(
    "leaves a child's wake on the original parent ID after a switch, with no implicit forwarding to the successor",
    () =>
      Effect.gen(function* () {
        const { database, leaf, middle } = makeThreeLevelTree();
        // Create a switched successor for middle (carrying fork-of/fork-path labels and wakeOnChildSettle).
        const createParameters = {
          commandId: "command_tree_create_mid_switched",
          expectedRevision: "0",
          labels: { "fork-of": middle, "fork-path": "switch" },
          wakeOnChildSettle: true,
          workspaceId: "workspace_01",
        } as const;
        const successor = createSession(
          database,
          {
            actorId: "actor_local_user",
            parameters: createParameters,
            requestDigest: sessionCreateRequestDigest(createParameters),
          },
          AT,
        ).session.id;
        const startParameters = {
          commandId: "command_tree_start_mid_switched",
          expectedRevision: "1",
          sessionId: successor,
        } as const;
        startSession(
          database,
          {
            actorId: "actor_local_user",
            maximumActiveSessions: 64,
            parameters: startParameters,
            provider: {
              model: "openai-codex/gpt-5.5",
              poolId: "pool_default",
              providerId: "openai-codex",
            },
            requestDigest: sessionStartRequestDigest(startParameters),
          },
          AT,
        );
        claimQueuedSessionActivation(database, successor, AT);
        completeSessionActivation(
          database,
          {
            executableVersion: "0.147.0",
            runtimeSessionId: "runtime_session_tree_mid_switched",
            runtimeThreadId: "runtime_thread_tree_mid_switched",
            sessionId: successor,
          },
          AT,
        );
        database
          .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
          .run(middle);

        settleChildTurn(database, leaf, "completed");
        yield* sender(database);
        yield* sender(database);

        // Wake stays pending on the original middle ID; successor receives nothing.
        expect(wakesOf(database, middle).map(({ outcome }) => outcome)).toEqual(
          ["pending"],
        );
        expect(turnsOf(database, successor)).toEqual([]);
        expect(wakesOf(database, successor)).toEqual([]);
        database.close();
      }),
  );
});
