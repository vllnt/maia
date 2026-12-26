import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";

import {
  liveTerminalMutationOutcomeUnknownSchema,
  type LiveTerminalObserverEvent,
  liveTerminalObserverEventSchema,
} from "@maiaos/protocol";
import { afterEach, beforeEach, describe, test } from "vitest";

import { makeSessionTestDatabase } from "../../../testing/database/index.js";

import {
  claimLiveTerminalMutationDispatch,
  liveTerminalMutationInternals,
  markLiveTerminalMutationAttempted,
  prepareLiveTerminalRestart,
  readLiveTerminalMutation,
  recordLiveTerminalRestartSourceCleanup,
} from "./mutations/index.js";
import { recoverLiveTerminalAuthorityAfterNodeRestart } from "./recovery.js";

const recordedAt = "2026-08-12T01:00:00.000Z";
const dispatchedAt = "2026-08-12T01:01:00.000Z";
const attemptedAt = "2026-08-12T01:02:00.000Z";
const digest = "a".repeat(64);

const insertRunningLive = (
  database: DatabaseSync,
  terminalId: string,
): void => {
  database
    .prepare(
      `INSERT INTO terminals(
        terminal_id, workspace_id, workspace_revision, platform,
        unavailability_code, state, revision, chunk_head, created_at, updated_at
      ) VALUES (?, 'workspace_01', 2, 'darwin',
        'terminal_containment_unsupported', 'unavailable', 1, 0, ?, ?)`,
    )
    .run(terminalId, recordedAt, recordedAt);
  database
    .prepare(
      `INSERT INTO terminal_live_generations(
        terminal_id, generation, cleanup_state, created_at, updated_at
      ) VALUES (?, 1, 'pending', ?, ?)`,
    )
    .run(terminalId, recordedAt, recordedAt);
  database
    .prepare(
      `INSERT INTO terminal_live_sessions(
        terminal_id, generation, state, cleanup_state, revision,
        columns, rows, created_at, updated_at
      ) VALUES (?, 1, 'creating', 'pending', 1, 80, 24, ?, ?)`,
    )
    .run(terminalId, recordedAt, recordedAt);
  const commandId = `command_create_${terminalId}`;
  database
    .prepare(
      `INSERT INTO terminal_live_mutations(
        command_id, terminal_id, generation, mutation_sequence, native_operation_sequence, method,
        request_digest, effect_phase, dispatch_state, created_at, updated_at
      ) VALUES (?, ?, 1, 1, 1, 'terminal.create', ?, 'native-effect',
        'prepared', ?, ?)`,
    )
    .run(commandId, terminalId, digest, recordedAt, recordedAt);
  database
    .prepare(
      `UPDATE terminal_live_mutations SET dispatch_state = 'dispatching'
       WHERE command_id = ?`,
    )
    .run(commandId);
  database
    .prepare(
      `UPDATE terminal_live_mutations SET dispatch_state = 'attempted'
       WHERE command_id = ?`,
    )
    .run(commandId);
  database
    .prepare(
      `INSERT INTO command_receipts(
        command_id, receipt_id, method, request_digest, result_json,
        event_cursor, created_at, actor_id, target_type, target_id
      ) VALUES (?, ?, 'terminal.create', ?, '{"accepted":true}', 0, ?,
        'actor_local_user', 'terminal', ?)`,
    )
    .run(commandId, `receipt_${commandId}`, digest, recordedAt, terminalId);
  database
    .prepare(
      `UPDATE terminal_live_mutations
       SET dispatch_state = 'acknowledged',
         acknowledgement_command_id = command_id,
         acknowledgement_kind = 'process-started', acknowledgement_digest = ?
       WHERE command_id = ?`,
    )
    .run(digest, commandId);
  database
    .prepare(
      `UPDATE terminal_live_sessions SET state = 'running', revision = 2
       WHERE terminal_id = ?`,
    )
    .run(terminalId);
};

const sessionState = (database: DatabaseSync, terminalId: string): unknown =>
  database
    .prepare(`SELECT state FROM terminal_live_sessions WHERE terminal_id = ?`)
    .get(terminalId)?.state;

const prepareInput = (terminalId: string, commandId: string) => ({
  commandId,
  controllerEpoch: "1",
  controllerRevision: "1",
  expectedRevision: "2",
  generation: 1,
  recordedAt,
  requestDigest: digest,
  terminalId,
});

type RecoveryAuthorityFixture = {
  readonly lease: boolean;
  readonly observer: boolean;
  readonly request: "pending" | "ready" | false;
};

const insertRecoveryAuthority = (
  database: DatabaseSync,
  terminalId: string,
  fixture: RecoveryAuthorityFixture,
): void => {
  if (fixture.observer) {
    database
      .prepare(
        `INSERT INTO terminal_live_observers(
          observer_id, terminal_id, generation, attach_id, command_id,
          after_cursor, expires_at, created_at, updated_at
        ) VALUES (?, ?, 1, ?, ?, 0, ?, ?, ?)`,
      )
      .run(
        `observer_${terminalId}`,
        terminalId,
        `attach_${terminalId}`,
        `command_observer_${terminalId}`,
        "2026-08-12T01:30:00.000Z",
        recordedAt,
        recordedAt,
      );
  }
  if (fixture.request !== false) {
    database
      .prepare(
        `INSERT INTO terminal_live_controller_requests(
          controller_request_id, terminal_id, generation, command_id,
          state, position, requested_lease_ms, requested_at, expires_at,
          updated_at
        ) VALUES (?, ?, 1, ?, 'pending', 1, 5000, ?, ?, ?)`,
      )
      .run(
        `request_${terminalId}`,
        terminalId,
        `command_request_${terminalId}`,
        recordedAt,
        "2026-08-12T01:30:00.000Z",
        recordedAt,
      );
    if (fixture.request === "ready") {
      database
        .prepare(
          `UPDATE terminal_live_controller_requests
           SET state = 'ready', position = NULL, updated_at = ?
           WHERE controller_request_id = ?`,
        )
        .run(dispatchedAt, `request_${terminalId}`);
    }
  }
  if (fixture.lease) {
    database
      .prepare(
        `INSERT INTO terminal_live_controller_leases(
          lease_id, terminal_id, generation, epoch, revision, state,
          expires_at, created_at, updated_at
        ) VALUES (?, ?, 1, 1, 1, 'active', ?, ?, ?)`,
      )
      .run(
        `lease_${terminalId}`,
        terminalId,
        "2026-08-12T01:30:00.000Z",
        recordedAt,
        recordedAt,
      );
  }
};

const prepareAttemptedTargetStart = (
  database: DatabaseSync,
  terminalId: string,
  commandId: string,
): void => {
  prepareLiveTerminalRestart(database, prepareInput(terminalId, commandId));
  const sourceIdentity = {
    commandId,
    effectPhase: "source-cleanup" as const,
    generation: 1,
    mutationSequence: 2,
    terminalId,
  };
  claimLiveTerminalMutationDispatch(database, {
    ...sourceIdentity,
    recordedAt: dispatchedAt,
  });
  markLiveTerminalMutationAttempted(database, {
    ...sourceIdentity,
    recordedAt: attemptedAt,
  });
  recordLiveTerminalRestartSourceCleanup(database, {
    ...sourceIdentity,
    acknowledgementDigest: digest,
    recordedAt: attemptedAt,
  });
  claimLiveTerminalMutationDispatch(database, {
    ...sourceIdentity,
    effectPhase: "target-start",
    recordedAt: dispatchedAt,
  });
};

const readRecoveryEvents = (
  database: DatabaseSync,
  terminalId: string,
): readonly LiveTerminalObserverEvent[] =>
  database
    .prepare(
      `SELECT metadata_json AS metadataJson FROM terminal_live_events
       WHERE terminal_id = ? ORDER BY event_cursor`,
    )
    .all(terminalId)
    .map((row) =>
      liveTerminalObserverEventSchema.parse(
        JSON.parse((row as { readonly metadataJson: string }).metadataJson),
      ),
    );

describe("live Terminal native mutation dispatch", () => {
  let database = makeSessionTestDatabase();

  beforeEach(() => {
    database = makeSessionTestDatabase();
  });

  afterEach(() => {
    database.close();
  });

  test("rolls back failed authority revalidation and crosses dispatch once", () => {
    const terminalId = "terminal_dispatch_claim";
    const commandId = "command_restart_dispatch_claim";
    insertRunningLive(database, terminalId);
    const prepared = prepareLiveTerminalRestart(
      database,
      prepareInput(terminalId, commandId),
    );
    assert.deepEqual(
      {
        dispatchState: prepared.dispatchState,
        effectPhase: prepared.effectPhase,
        mutationSequence: prepared.mutationSequence,
      },
      {
        dispatchState: "prepared",
        effectPhase: "source-cleanup",
        mutationSequence: 2,
      },
    );

    let validations = 0;
    assert.throws(() =>
      liveTerminalMutationInternals.claimLiveTerminalMutationDispatchWithDatabaseAuthority(
        database,
        {
          commandId,
          effectPhase: "source-cleanup",
          generation: 1,
          mutationSequence: 2,
          recordedAt: dispatchedAt,
          terminalId,
        },
        () => {
          validations += 1;
          throw new Error("authority changed");
        },
      ),
    );
    assert.deepEqual(
      {
        ...(database
          .prepare(
            `SELECT dispatch_state AS dispatchState, updated_at AS updatedAt
             FROM terminal_live_mutations WHERE command_id = ?`,
          )
          .get(commandId) as Record<string, unknown>),
      },
      { dispatchState: "prepared", updatedAt: recordedAt },
    );

    const claimed =
      liveTerminalMutationInternals.claimLiveTerminalMutationDispatchWithDatabaseAuthority(
        database,
        {
          commandId,
          effectPhase: "source-cleanup",
          generation: 1,
          mutationSequence: 2,
          recordedAt: dispatchedAt,
          terminalId,
        },
        () => {
          validations += 1;
        },
      );
    assert.equal(claimed.dispatchState, "dispatching");
    assert.deepEqual(
      {
        ...(database
          .prepare(
            `SELECT dispatch_state AS dispatchState, updated_at AS updatedAt
             FROM terminal_live_mutations WHERE command_id = ?`,
          )
          .get(commandId) as Record<string, unknown>),
      },
      { dispatchState: "dispatching", updatedAt: dispatchedAt },
    );
    assert.equal(validations, 2);
    assert.throws(() =>
      liveTerminalMutationInternals.claimLiveTerminalMutationDispatchWithDatabaseAuthority(
        database,
        {
          commandId,
          effectPhase: "source-cleanup",
          generation: 1,
          mutationSequence: 2,
          recordedAt: attemptedAt,
          terminalId,
        },
        () => {
          validations += 1;
        },
      ),
    );
    assert.equal(validations, 2);
  });

  test("atomically records source cleanup, prepares T, and forbids replay", () => {
    const terminalId = "terminal_restart_source_ack";
    const commandId = "command_restart_source_ack";
    insertRunningLive(database, terminalId);
    prepareLiveTerminalRestart(database, prepareInput(terminalId, commandId));
    const identity = {
      commandId,
      effectPhase: "source-cleanup" as const,
      generation: 1,
      mutationSequence: 2,
      terminalId,
    };
    claimLiveTerminalMutationDispatch(database, {
      ...identity,
      recordedAt: dispatchedAt,
    });
    markLiveTerminalMutationAttempted(database, {
      ...identity,
      recordedAt: attemptedAt,
    });
    assert.deepEqual(
      {
        ...(database
          .prepare(
            `SELECT dispatch_state AS dispatchState, updated_at AS updatedAt
             FROM terminal_live_mutations WHERE command_id = ?`,
          )
          .get(commandId) as Record<string, unknown>),
      },
      { dispatchState: "attempted", updatedAt: attemptedAt },
    );

    assert.throws(() =>
      recordLiveTerminalRestartSourceCleanup(database, {
        ...identity,
        acknowledgementDigest: "bad",
        recordedAt,
      }),
    );
    assert.deepEqual(
      {
        ...(database
          .prepare(
            `SELECT state, cleanup_state AS cleanupState, revision
             FROM terminal_live_sessions WHERE terminal_id = ?`,
          )
          .get(terminalId) as Record<string, unknown>),
      },
      { cleanupState: "pending", revision: 3, state: "restarting" },
    );
    assert.equal(
      (
        database
          .prepare(
            `SELECT COUNT(*) AS count FROM terminal_live_generations
             WHERE terminal_id = ? AND generation = 2`,
          )
          .get(terminalId) as { readonly count: number }
      ).count,
      0,
    );

    const target = recordLiveTerminalRestartSourceCleanup(database, {
      ...identity,
      acknowledgementDigest: digest,
      recordedAt,
    });
    assert.deepEqual(
      {
        dispatchState: target.dispatchState,
        effectPhase: target.effectPhase,
        plannedTargetGeneration: target.plannedTargetGeneration,
        sourceCleanupAcknowledgementDigest:
          target.sourceCleanupAcknowledgementDigest,
        targetAttempt: target.targetAttempt,
      },
      {
        dispatchState: "prepared",
        effectPhase: "target-start",
        plannedTargetGeneration: 2,
        sourceCleanupAcknowledgementDigest: digest,
        targetAttempt: "not-attempted",
      },
    );
    assert.deepEqual(
      {
        ...(database
          .prepare(
            `SELECT cleanup_state AS cleanupState FROM terminal_live_generations
             WHERE terminal_id = ? AND generation = 2`,
          )
          .get(terminalId) as Record<string, unknown>),
      },
      { cleanupState: "pending" },
    );

    const targetIdentity = {
      ...identity,
      effectPhase: "target-start" as const,
    };
    const targetClaim = claimLiveTerminalMutationDispatch(database, {
      ...targetIdentity,
      recordedAt: dispatchedAt,
    });
    assert.equal(targetClaim.targetAttempt, "may-have-been-attempted");
    const targetAttempt = markLiveTerminalMutationAttempted(database, {
      ...targetIdentity,
      recordedAt: attemptedAt,
    });
    assert.equal(targetAttempt.targetAttempt, "attempted");
    assert.throws(() =>
      markLiveTerminalMutationAttempted(database, {
        ...targetIdentity,
        recordedAt: attemptedAt,
      }),
    );
  });

  test("prepares a known-clean exited target generation in one transaction", () => {
    const terminalId = "terminal_restart_exited_prepare";
    const commandId = "command_restart_exited_prepare";
    insertRunningLive(database, terminalId);
    database
      .prepare(
        `UPDATE terminal_live_sessions
         SET state = 'exited', revision = 3, exit_observed_at = ?, updated_at = ?
         WHERE terminal_id = ?`,
      )
      .run(recordedAt, recordedAt, terminalId);
    database
      .prepare(
        `UPDATE terminal_live_sessions
         SET cleanup_state = 'known_identity_members_complete', revision = 4,
           updated_at = ? WHERE terminal_id = ?`,
      )
      .run(recordedAt, terminalId);

    const prepared = prepareLiveTerminalRestart(database, {
      ...prepareInput(terminalId, commandId),
      expectedRevision: "4",
    });
    assert.deepEqual(
      {
        dispatchState: prepared.dispatchState,
        effectPhase: prepared.effectPhase,
        targetAttempt: prepared.targetAttempt,
      },
      {
        dispatchState: "prepared",
        effectPhase: "target-start",
        targetAttempt: "not-attempted",
      },
    );
    assert.deepEqual(
      {
        ...(database
          .prepare(
            `SELECT state, cleanup_state AS cleanupState, generation, revision
             FROM terminal_live_sessions WHERE terminal_id = ?`,
          )
          .get(terminalId) as Record<string, unknown>),
      },
      {
        cleanupState: "known_identity_members_complete",
        generation: 1,
        revision: 5,
        state: "restarting",
      },
    );
    assert.equal(
      (
        database
          .prepare(
            `SELECT COUNT(*) AS count FROM terminal_live_generations
             WHERE terminal_id = ? AND generation = 2
               AND cleanup_state = 'pending'`,
          )
          .get(terminalId) as { readonly count: number }
      ).count,
      1,
    );
    assert.throws(() =>
      prepareLiveTerminalRestart(database, {
        ...prepareInput(terminalId, "command_restart_duplicate"),
        expectedRevision: "5",
      }),
    );
    assert.equal(
      readLiveTerminalMutation(database, commandId).dispatchState,
      "prepared",
    );
  });

  test("recovers source-cleanup uncertainty on S without creating T", () => {
    const terminalId = "terminal_recover_source";
    const commandId = "command_recover_source";
    insertRunningLive(database, terminalId);
    prepareLiveTerminalRestart(database, prepareInput(terminalId, commandId));
    claimLiveTerminalMutationDispatch(database, {
      commandId,
      effectPhase: "source-cleanup",
      generation: 1,
      mutationSequence: 2,
      recordedAt: dispatchedAt,
      terminalId,
    });

    assert.deepEqual(
      recoverLiveTerminalAuthorityAfterNodeRestart(database, attemptedAt),
      { recoveredCommandIds: [commandId] },
    );
    assert.deepEqual(
      {
        ...(database
          .prepare(
            `SELECT generation, state, cleanup_state AS cleanupState,
              cleanup_reason AS cleanupReason, revision
             FROM terminal_live_sessions WHERE terminal_id = ?`,
          )
          .get(terminalId) as Record<string, unknown>),
      },
      {
        cleanupReason: "node_restarted",
        cleanupState: "unknown",
        generation: 1,
        revision: 4,
        state: "disconnected",
      },
    );
    assert.equal(
      (
        database
          .prepare(
            `SELECT COUNT(*) AS count FROM terminal_live_generations
             WHERE terminal_id = ? AND generation = 2`,
          )
          .get(terminalId) as { readonly count: number }
      ).count,
      0,
    );
    const receipt = database
      .prepare(
        `SELECT result_json AS resultJson FROM command_receipts
         WHERE command_id = ?`,
      )
      .get(commandId) as { readonly resultJson: string };
    const outcome = liveTerminalMutationOutcomeUnknownSchema.parse(
      JSON.parse(receipt.resultJson),
    );
    assert.deepEqual(
      {
        effectPhase: "effectPhase" in outcome ? outcome.effectPhase : undefined,
        targetAttempt:
          "targetAttempt" in outcome ? outcome.targetAttempt : undefined,
        terminalGeneration:
          "terminal" in outcome ? outcome.terminal.generation : undefined,
      },
      {
        effectPhase: "source-cleanup",
        targetAttempt: "not-attempted",
        terminalGeneration: 1,
      },
    );
  });

  test("recovers target-start acknowledgement loss on T and never adopts it", () => {
    const terminalId = "terminal_recover_target";
    const commandId = "command_recover_target";
    insertRunningLive(database, terminalId);
    prepareLiveTerminalRestart(database, prepareInput(terminalId, commandId));
    const sourceIdentity = {
      commandId,
      effectPhase: "source-cleanup" as const,
      generation: 1,
      mutationSequence: 2,
      terminalId,
    };
    claimLiveTerminalMutationDispatch(database, {
      ...sourceIdentity,
      recordedAt: dispatchedAt,
    });
    markLiveTerminalMutationAttempted(database, {
      ...sourceIdentity,
      recordedAt: attemptedAt,
    });
    recordLiveTerminalRestartSourceCleanup(database, {
      ...sourceIdentity,
      acknowledgementDigest: digest,
      recordedAt: attemptedAt,
    });
    claimLiveTerminalMutationDispatch(database, {
      ...sourceIdentity,
      effectPhase: "target-start",
      recordedAt: dispatchedAt,
    });

    recoverLiveTerminalAuthorityAfterNodeRestart(database, attemptedAt);
    assert.deepEqual(
      database
        .prepare(
          `SELECT generation, cleanup_state AS cleanupState,
            cleanup_reason AS cleanupReason
           FROM terminal_live_generations WHERE terminal_id = ?
           ORDER BY generation`,
        )
        .all(terminalId)
        .map((row) => {
          const generation = row as {
            readonly cleanupReason?: string;
            readonly cleanupState: string;
            readonly generation: number;
          };
          return {
            cleanupReason: generation.cleanupReason ?? undefined,
            cleanupState: generation.cleanupState,
            generation: generation.generation,
          };
        }),
      [
        {
          cleanupReason: undefined,
          cleanupState: "known_identity_members_complete",
          generation: 1,
        },
        {
          cleanupReason: "native_acknowledgement_lost",
          cleanupState: "unknown",
          generation: 2,
        },
      ],
    );
    const receipt = database
      .prepare(
        `SELECT result_json AS resultJson FROM command_receipts
         WHERE command_id = ?`,
      )
      .get(commandId) as { readonly resultJson: string };
    assert.equal(receipt.resultJson.includes("bytesBase64"), false);
    const outcome = liveTerminalMutationOutcomeUnknownSchema.parse(
      JSON.parse(receipt.resultJson),
    );
    if (!("effectPhase" in outcome) || !("terminal" in outcome)) {
      throw new Error("The recovered restart receipt lost its phase.");
    }
    assert.deepEqual(
      {
        cleanup: outcome.terminal.cleanup,
        effectPhase: outcome.effectPhase,
        generation: outcome.terminal.generation,
        state: outcome.terminal.state,
        targetAttempt: outcome.targetAttempt,
      },
      {
        cleanup: {
          reason: "native_acknowledgement_lost",
          semantic: "known_identity_members",
          state: "unknown",
        },
        effectPhase: "target-start",
        generation: 2,
        state: "disconnected",
        targetAttempt: "may-have-been-attempted",
      },
    );
    assert.throws(() =>
      database
        .prepare(
          `UPDATE terminal_live_sessions
           SET state = 'running', cleanup_state = 'pending', cleanup_reason = NULL,
             revision = revision + 1 WHERE terminal_id = ?`,
        )
        .run(terminalId),
    );
  });

  test.each([
    {
      expectedEvents: ["gap", "lifecycle-transition"],
      fixture: { lease: false, observer: true, request: false },
      name: "observer",
    },
    {
      expectedEvents: ["lifecycle-transition"],
      fixture: { lease: false, observer: false, request: "pending" },
      name: "controller request",
    },
    {
      expectedEvents: ["controller-revoked", "lifecycle-transition"],
      fixture: { lease: true, observer: false, request: false },
      name: "controller lease",
    },
    {
      expectedEvents: ["gap", "controller-revoked", "lifecycle-transition"],
      fixture: { lease: true, observer: true, request: "ready" },
      name: "combined authority",
    },
  ] as const)(
    "revokes source $name before target-generation recovery",
    ({ expectedEvents, fixture, name }) => {
      const terminalId = `terminal_recover_authority_${name.replaceAll(" ", "_")}`;
      const commandId = `command_recover_authority_${name.replaceAll(" ", "_")}`;
      insertRunningLive(database, terminalId);
      insertRecoveryAuthority(database, terminalId, fixture);
      prepareAttemptedTargetStart(database, terminalId, commandId);

      recoverLiveTerminalAuthorityAfterNodeRestart(database, attemptedAt);

      assert.equal(
        (
          database
            .prepare(
              `SELECT COUNT(*) AS count FROM terminal_live_observers
               WHERE terminal_id = ?`,
            )
            .get(terminalId) as { readonly count: number }
        ).count,
        0,
      );
      if (fixture.request !== false) {
        const request = database
          .prepare(
            `SELECT state, position, denial_reason AS denialReason
             FROM terminal_live_controller_requests
             WHERE terminal_id = ?`,
          )
          .get(terminalId) as {
          readonly denialReason: string;
          readonly position?: number;
          readonly state: string;
        };
        assert.deepEqual(
          { ...request, position: request.position ?? undefined },
          { denialReason: "policy", position: undefined, state: "denied" },
        );
      }
      if (fixture.lease) {
        assert.deepEqual(
          {
            ...(database
              .prepare(
                `SELECT state, revision FROM terminal_live_controller_leases
                 WHERE terminal_id = ?`,
              )
              .get(terminalId) as Record<string, unknown>),
          },
          { revision: 2, state: "revoked" },
        );
      }
      const events = readRecoveryEvents(database, terminalId);
      assert.deepEqual(
        events.map((event) => event.type),
        expectedEvents,
      );
      const lifecycle = events.at(-1);
      assert.ok(lifecycle?.type === "lifecycle-transition");
      assert.deepEqual(
        {
          previousGeneration: lifecycle.previousGeneration,
          terminalGeneration: lifecycle.terminalGeneration,
          transition: lifecycle.transition,
        },
        {
          previousGeneration: 1,
          terminalGeneration: 2,
          transition: "generation-outcome-unknown",
        },
      );
      const receipt = database
        .prepare(
          `SELECT result_json AS resultJson FROM command_receipts
           WHERE command_id = ?`,
        )
        .get(commandId) as { readonly resultJson: string };
      const outcome = liveTerminalMutationOutcomeUnknownSchema.parse(
        JSON.parse(receipt.resultJson),
      );
      assert.ok("terminal" in outcome);
      assert.equal(outcome.terminal.eventHead, lifecycle.terminal.eventHead);
    },
  );

  test("recovers a running session without an in-flight mutation and revokes all authority", () => {
    const terminalId = "terminal_recover_unowned_running";
    insertRunningLive(database, terminalId);
    insertRecoveryAuthority(database, terminalId, {
      lease: true,
      observer: true,
      request: "ready",
    });

    assert.deepEqual(
      recoverLiveTerminalAuthorityAfterNodeRestart(database, attemptedAt),
      { recoveredCommandIds: [] },
    );
    assert.deepEqual(
      {
        ...(database
          .prepare(
            `SELECT generation, state, cleanup_state AS cleanupState,
              cleanup_reason AS cleanupReason, revision, event_head AS eventHead
             FROM terminal_live_sessions WHERE terminal_id = ?`,
          )
          .get(terminalId) as Record<string, unknown>),
      },
      {
        cleanupReason: "node_restarted",
        cleanupState: "unknown",
        eventHead: 3,
        generation: 1,
        revision: 3,
        state: "disconnected",
      },
    );
    assert.equal(
      (
        database
          .prepare(
            `SELECT COUNT(*) AS count FROM terminal_live_observers
             WHERE terminal_id = ?`,
          )
          .get(terminalId) as { readonly count: number }
      ).count,
      0,
    );
    assert.deepEqual(
      {
        ...(database
          .prepare(
            `SELECT state, denial_reason AS denialReason
             FROM terminal_live_controller_requests WHERE terminal_id = ?`,
          )
          .get(terminalId) as Record<string, unknown>),
      },
      { denialReason: "policy", state: "denied" },
    );
    assert.deepEqual(
      {
        ...(database
          .prepare(
            `SELECT state, revision FROM terminal_live_controller_leases
             WHERE terminal_id = ?`,
          )
          .get(terminalId) as Record<string, unknown>),
      },
      { revision: 2, state: "revoked" },
    );
    const events = readRecoveryEvents(database, terminalId);
    assert.deepEqual(
      events.map((event) => event.type),
      ["gap", "controller-revoked", "lifecycle-transition"],
    );
    const lifecycle = events.at(-1);
    assert.ok(lifecycle?.type === "lifecycle-transition");
    assert.deepEqual(
      {
        previousState: lifecycle.previousState,
        state: lifecycle.terminal.state,
        transition: lifecycle.transition,
      },
      {
        previousState: "running",
        state: "disconnected",
        transition: "state-changed",
      },
    );
  });

  test("spares a running session its Node kept and disconnects the others", () => {
    const keptId = "terminal_recover_kept_running";
    const lostId = "terminal_recover_lost_running";
    insertRunningLive(database, keptId);
    insertRunningLive(database, lostId);

    assert.deepEqual(
      recoverLiveTerminalAuthorityAfterNodeRestart(
        database,
        attemptedAt,
        new Set([keptId]),
      ),
      { recoveredCommandIds: [] },
    );
    assert.deepEqual(
      [keptId, lostId].map((terminalId) => sessionState(database, terminalId)),
      ["running", "disconnected"],
    );
  });

  test("disconnects a kept session whose mutation was unfinished", () => {
    const terminalId = "terminal_recover_kept_unfinished";
    const commandId = "command_recover_kept_unfinished";
    insertRunningLive(database, terminalId);
    prepareLiveTerminalRestart(database, prepareInput(terminalId, commandId));
    claimLiveTerminalMutationDispatch(database, {
      commandId,
      effectPhase: "source-cleanup",
      generation: 1,
      mutationSequence: 2,
      recordedAt: dispatchedAt,
      terminalId,
    });

    assert.deepEqual(
      recoverLiveTerminalAuthorityAfterNodeRestart(
        database,
        attemptedAt,
        new Set([terminalId]),
      ),
      { recoveredCommandIds: [commandId] },
    );
    assert.equal(sessionState(database, terminalId), "disconnected");
  });

  test("leaves a prepared target restart replay-safe across node restart", () => {
    const terminalId = "terminal_recover_prepared";
    const commandId = "command_recover_prepared";
    insertRunningLive(database, terminalId);
    prepareLiveTerminalRestart(database, prepareInput(terminalId, commandId));
    const sourceIdentity = {
      commandId,
      effectPhase: "source-cleanup" as const,
      generation: 1,
      mutationSequence: 2,
      terminalId,
    };
    claimLiveTerminalMutationDispatch(database, {
      ...sourceIdentity,
      recordedAt: dispatchedAt,
    });
    markLiveTerminalMutationAttempted(database, {
      ...sourceIdentity,
      recordedAt: attemptedAt,
    });
    recordLiveTerminalRestartSourceCleanup(database, {
      ...sourceIdentity,
      acknowledgementDigest: digest,
      recordedAt: attemptedAt,
    });

    assert.deepEqual(
      recoverLiveTerminalAuthorityAfterNodeRestart(database, attemptedAt),
      { recoveredCommandIds: [] },
    );
    assert.deepEqual(
      {
        dispatchState: readLiveTerminalMutation(database, commandId)
          .dispatchState,
        effectPhase: readLiveTerminalMutation(database, commandId).effectPhase,
      },
      { dispatchState: "prepared", effectPhase: "target-start" },
    );
    assert.equal(
      (
        database
          .prepare(
            `SELECT COUNT(*) AS count FROM command_receipts
             WHERE command_id = ?`,
          )
          .get(commandId) as { readonly count: number }
      ).count,
      0,
    );
  });
});
