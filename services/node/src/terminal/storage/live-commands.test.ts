import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import {
  MAX_TERMINAL_MUTATION_SEQUENCE,
  MAX_TERMINAL_NATIVE_OPERATION_SEQUENCE,
} from "@maiaos/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  configureDatabase,
  LATEST_SCHEMA_VERSION,
  migrationInternals,
} from "../../storage/migrations.js";

import {
  acknowledgeLiveTerminalCreate,
  acknowledgeLiveTerminalNativeMutation,
  acquireLiveTerminalController,
  liveTerminalCommandRequestDigest,
  prepareLiveTerminalCreate,
  prepareLiveTerminalNativeMutation,
  recordLiveTerminalNativeOutcomeUnknown,
  recordLiveTerminalProcessSettlement,
  releaseLiveTerminalController,
  requestLiveTerminalController,
} from "./live-commands.js";
import {
  claimLiveTerminalMutationDispatch,
  markLiveTerminalMutationAttempted,
} from "./live-mutations.js";
import { readLiveTerminalSession } from "./live-record.js";

const recordedAt = "2026-08-12T06:00:00.000Z";
const nullValue: null = JSON.parse("null");
const later = (seconds: number): string =>
  new Date(Date.parse(recordedAt) + seconds * 1000).toISOString();
const sha256 = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

describe("live Terminal command storage", () => {
  let database: DatabaseSync;

  beforeEach(() => {
    database = new DatabaseSync(":memory:");
    configureDatabase(database);
    migrationInternals.applyMigrationBatch({
      appliedAt: recordedAt,
      database,
      targetVersion: LATEST_SCHEMA_VERSION,
    });
    database
      .prepare(
        `INSERT INTO projects(project_id, name, revision, created_at, updated_at)
         VALUES ('project_live', 'Live', 1, ?, ?)`,
      )
      .run(recordedAt, recordedAt);
    database
      .prepare(
        `INSERT INTO workspaces(
          workspace_id, project_id, name, kind, state, revision,
          created_at, updated_at
        ) VALUES ('workspace_live', 'project_live', 'main', 'local-main',
          'ready', 1, ?, ?)`,
      )
      .run(recordedAt, recordedAt);
  });

  afterEach(() => {
    database.close();
  });

  const createRunning = () => {
    const parameters = {
      columns: 80,
      commandId: "command_create_live",
      expectedRevision: "0" as const,
      mode: "interactive" as const,
      rows: 24,
      workspaceId: "workspace_live",
    };
    const requestDigest = liveTerminalCommandRequestDigest(
      "terminal.create",
      parameters,
    );
    const prepared = prepareLiveTerminalCreate(database, {
      parameters,
      recordedAt,
      requestDigest,
    });
    const identity = {
      commandId: parameters.commandId,
      effectPhase: "native-effect" as const,
      generation: 1,
      mutationSequence: 1,
      nativeOperationSequence: 1,
      terminalId: prepared.session.id,
    };
    claimLiveTerminalMutationDispatch(database, {
      ...identity,
      recordedAt: later(1),
    });
    markLiveTerminalMutationAttempted(database, {
      ...identity,
      recordedAt: later(2),
    });
    const result = acknowledgeLiveTerminalCreate(database, {
      commandId: parameters.commandId,
      recordedAt: later(3),
      requestDigest,
    });
    if (result.outcome !== "acknowledged") throw new Error("create unknown");
    return result.terminal;
  };

  const createAttempted = (commandId: string) => {
    const parameters = {
      columns: 80,
      commandId,
      expectedRevision: "0" as const,
      mode: "interactive" as const,
      rows: 24,
      workspaceId: "workspace_live",
    };
    const requestDigest = liveTerminalCommandRequestDigest(
      "terminal.create",
      parameters,
    );
    const prepared = prepareLiveTerminalCreate(database, {
      parameters,
      recordedAt,
      requestDigest,
    });
    const identity = {
      commandId,
      effectPhase: "native-effect" as const,
      generation: 1,
      mutationSequence: 1,
      nativeOperationSequence: 1,
      terminalId: prepared.session.id,
    };
    claimLiveTerminalMutationDispatch(database, {
      ...identity,
      recordedAt: later(1),
    });
    const mutation = markLiveTerminalMutationAttempted(database, {
      ...identity,
      recordedAt: later(2),
    });
    return { mutation, requestDigest };
  };

  const insertDirectController = (terminalId: string) => {
    const expiresAt = later(20);
    database
      .prepare(
        `INSERT INTO terminal_live_controller_leases(
          lease_id, terminal_id, generation, epoch, revision, state,
          expires_at, created_at, updated_at
        ) VALUES (
          'controller_sequence_bound', ?, 1, 1, 1, 'active', ?, ?, ?
        )`,
      )
      .run(terminalId, expiresAt, later(4), later(4));
    return {
      epoch: "1",
      expiresAt,
      id: "controller_sequence_bound",
      revision: "1",
      terminalGeneration: 1,
      terminalId,
    } as const;
  };

  const prepareBoundedWrite = (input: {
    readonly commandId: string;
    readonly controller: ReturnType<typeof insertDirectController>;
    readonly terminalId: string;
  }) => {
    const bytes = Buffer.from("x", "utf8");
    const parameters = {
      bytesBase64: bytes.toString("base64"),
      commandId: input.commandId,
      controller: input.controller,
      expectedTerminalRevision: "2",
      inputId: `input_${input.commandId}`,
      inputSequence: 1,
      terminalId: input.terminalId,
    };
    return prepareLiveTerminalNativeMutation(database, {
      method: "terminal.input.write",
      parameters,
      recordedAt: later(5),
      requestDigest: liveTerminalCommandRequestDigest("terminal.input.write", {
        ...parameters,
        bytesBase64: undefined,
      }),
      write: {
        byteLength: bytes.byteLength,
        inputDigest: sha256(bytes),
        inputId: parameters.inputId,
        inputSequence: parameters.inputSequence,
      },
    });
  };

  it("interleaves policy mutations without advancing the native sequence", () => {
    const terminal = createRunning();
    const requestParameters = {
      commandId: "command_controller_request",
      requestedLeaseDurationMs: 5000,
      terminalGeneration: 1,
      terminalId: terminal.id,
    };
    const requested = requestLiveTerminalController(database, {
      parameters: requestParameters,
      recordedAt: later(4),
      requestDigest: liveTerminalCommandRequestDigest(
        "terminal.controller.request",
        requestParameters,
      ),
    });
    expect(requested.outcome).toBe("acknowledged");
    if (requested.outcome !== "acknowledged") return;
    const acquired = acquireLiveTerminalController(database, {
      parameters: {
        commandId: "command_controller_acquire",
        controllerRequestId: requested.controllerRequest.id,
        expectedTerminalRevision: terminal.revision,
        terminalGeneration: 1,
        terminalId: terminal.id,
      },
      recordedAt: later(5),
      requestDigest: liveTerminalCommandRequestDigest(
        "terminal.controller.acquire",
        requested.controllerRequest.id,
      ),
    });
    expect(acquired.outcome).toBe("acknowledged");
    if (acquired.outcome !== "acknowledged") return;

    const bytes = Buffer.from("printf ready\\n");
    const writeParameters = {
      bytesBase64: bytes.toString("base64"),
      commandId: "command_write",
      controller: {
        epoch: acquired.lease.epoch,
        expiresAt: acquired.lease.expiresAt,
        id: acquired.lease.id,
        revision: acquired.lease.revision,
        terminalGeneration: 1,
        terminalId: terminal.id,
      },
      expectedTerminalRevision: acquired.receipt.terminalRevision,
      inputId: "input_1",
      inputSequence: 1,
      terminalId: terminal.id,
    };
    const prepared = prepareLiveTerminalNativeMutation(database, {
      method: "terminal.input.write",
      parameters: writeParameters,
      recordedAt: later(6),
      requestDigest: liveTerminalCommandRequestDigest("terminal.input.write", {
        ...writeParameters,
        bytesBase64: undefined,
      }),
      write: {
        byteLength: bytes.byteLength,
        inputDigest: sha256(bytes),
        inputId: writeParameters.inputId,
        inputSequence: writeParameters.inputSequence,
      },
    });
    expect(prepared.mutation).toMatchObject({
      mutationSequence: 4,
      nativeOperationSequence: 2,
    });
    const writeIdentity = {
      commandId: writeParameters.commandId,
      effectPhase: "native-effect" as const,
      generation: 1,
      mutationSequence: 4,
      nativeOperationSequence: 2,
      terminalId: terminal.id,
    };
    claimLiveTerminalMutationDispatch(database, {
      ...writeIdentity,
      recordedAt: later(7),
    });
    markLiveTerminalMutationAttempted(database, {
      ...writeIdentity,
      recordedAt: later(8),
    });
    const written = acknowledgeLiveTerminalNativeMutation(database, {
      acknowledgement: {
        acceptedBytes: bytes.byteLength,
        byteLength: bytes.byteLength,
        fact: "pty_master_all_bytes_accepted",
        inputId: writeParameters.inputId,
        inputSequence: writeParameters.inputSequence,
        sha256: sha256(bytes),
      },
      commandId: writeParameters.commandId,
      recordedAt: later(9),
      requestDigest: liveTerminalCommandRequestDigest("terminal.input.write", {
        ...writeParameters,
        bytesBase64: undefined,
      }),
    });
    expect(written.outcome).toBe("acknowledged");

    const released = releaseLiveTerminalController(database, {
      parameters: {
        commandId: "command_controller_release",
        controller: writeParameters.controller,
        expectedTerminalRevision:
          written.outcome === "acknowledged"
            ? written.receipt.terminalRevision
            : acquired.receipt.terminalRevision,
        terminalId: terminal.id,
      },
      recordedAt: later(9),
      requestDigest: liveTerminalCommandRequestDigest(
        "terminal.controller.release",
        acquired.lease.id,
      ),
    });
    expect(released.outcome).toBe("acknowledged");
    const rows = database
      .prepare(
        `SELECT mutation_sequence AS mutationSequence,
          native_operation_sequence AS nativeOperationSequence, method
         FROM terminal_live_mutations WHERE terminal_id = ?
         ORDER BY mutation_sequence`,
      )
      .all(terminal.id);
    expect(rows).toEqual([
      {
        method: "terminal.create",
        mutationSequence: 1,
        nativeOperationSequence: 1,
      },
      {
        method: "terminal.controller.request",
        mutationSequence: 2,
        nativeOperationSequence: nullValue,
      },
      {
        method: "terminal.controller.acquire",
        mutationSequence: 3,
        nativeOperationSequence: nullValue,
      },
      {
        method: "terminal.input.write",
        mutationSequence: 4,
        nativeOperationSequence: 2,
      },
      {
        method: "terminal.controller.release",
        mutationSequence: 5,
        nativeOperationSequence: nullValue,
      },
    ]);
  });

  it("preserves controller epochs and session revisions above Number.MAX_SAFE_INTEGER across replay", () => {
    const terminal = createRunning();
    const requestParameters = {
      commandId: "command_controller_bigint_request",
      requestedLeaseDurationMs: 5000,
      terminalGeneration: 1,
      terminalId: terminal.id,
    };
    const requested = requestLiveTerminalController(database, {
      parameters: requestParameters,
      recordedAt: later(4),
      requestDigest: liveTerminalCommandRequestDigest(
        "terminal.controller.request",
        requestParameters,
      ),
    });
    expect(requested.outcome).toBe("acknowledged");
    if (requested.outcome !== "acknowledged") return;
    database
      .prepare(
        `UPDATE terminal_live_sessions SET revision = ? WHERE terminal_id = ?`,
      )
      .run(9_007_199_254_740_992n, terminal.id);
    database
      .prepare(
        `INSERT INTO terminal_live_controller_leases(
          lease_id, terminal_id, generation, epoch, revision, state,
          expires_at, created_at, updated_at
        ) VALUES (
          'controller_lease_historical', ?, 1, ?, 1, 'active', ?, ?, ?
        )`,
      )
      .run(terminal.id, 9_007_199_254_740_992n, later(20), later(4), later(4));
    database
      .prepare(
        `UPDATE terminal_live_controller_leases
         SET state = 'released', revision = 2, updated_at = ?
         WHERE lease_id = 'controller_lease_historical'`,
      )
      .run(later(5));
    const parameters = {
      commandId: "command_controller_bigint_acquire",
      controllerRequestId: requested.controllerRequest.id,
      expectedTerminalRevision: "9007199254740992",
      terminalGeneration: 1,
      terminalId: terminal.id,
    };
    const requestDigest = liveTerminalCommandRequestDigest(
      "terminal.controller.acquire",
      parameters,
    );
    const acquired = acquireLiveTerminalController(database, {
      parameters,
      recordedAt: later(6),
      requestDigest,
    });
    expect(acquired).toMatchObject({
      lease: { epoch: "9007199254740993" },
      outcome: "acknowledged",
      receipt: { terminalRevision: "9007199254740993" },
    });
    const duplicate = acquireLiveTerminalController(database, {
      parameters,
      recordedAt: later(7),
      requestDigest,
    });
    expect(duplicate).toMatchObject({
      lease: { epoch: "9007199254740993" },
      receipt: {
        delivery: "duplicate",
        terminalRevision: "9007199254740993",
      },
    });
  });

  it("rejects exhausted session revision before persisting controller acquisition", () => {
    const terminal = createRunning();
    const requestParameters = {
      commandId: "command_controller_exhausted_request",
      requestedLeaseDurationMs: 5000,
      terminalGeneration: 1,
      terminalId: terminal.id,
    };
    const requested = requestLiveTerminalController(database, {
      parameters: requestParameters,
      recordedAt: later(4),
      requestDigest: liveTerminalCommandRequestDigest(
        "terminal.controller.request",
        requestParameters,
      ),
    });
    expect(requested.outcome).toBe("acknowledged");
    if (requested.outcome !== "acknowledged") return;
    database
      .prepare(
        `UPDATE terminal_live_sessions SET revision = ? WHERE terminal_id = ?`,
      )
      .run(9_223_372_036_854_775_807n, terminal.id);
    expect(() =>
      acquireLiveTerminalController(database, {
        parameters: {
          commandId: "command_controller_exhausted_acquire",
          controllerRequestId: requested.controllerRequest.id,
          expectedTerminalRevision: "9223372036854775807",
          terminalGeneration: 1,
          terminalId: terminal.id,
        },
        recordedAt: later(5),
        requestDigest: liveTerminalCommandRequestDigest(
          "terminal.controller.acquire",
          "command_controller_exhausted_acquire",
        ),
      }),
    ).toThrow(expect.objectContaining({ code: "saturated" }));
    expect(
      database
        .prepare(
          `SELECT COUNT(*) AS count FROM terminal_live_mutations
           WHERE method = 'terminal.controller.acquire'`,
        )
        .get(),
    ).toEqual({ count: 0 });
  });

  it("admits the exact maximum bounded mutation and native operation sequences", () => {
    const terminal = createRunning();
    const controller = insertDirectController(terminal.id);
    database
      .prepare(
        `UPDATE terminal_live_sessions
         SET mutation_head = ?, native_operation_head = ?
         WHERE terminal_id = ?`,
      )
      .run(
        MAX_TERMINAL_MUTATION_SEQUENCE - 1,
        MAX_TERMINAL_NATIVE_OPERATION_SEQUENCE - 1,
        terminal.id,
      );

    const prepared = prepareBoundedWrite({
      commandId: "command_sequence_exact_max",
      controller,
      terminalId: terminal.id,
    });
    expect(prepared.mutation).toMatchObject({
      mutationSequence: MAX_TERMINAL_MUTATION_SEQUENCE,
      nativeOperationSequence: MAX_TERMINAL_NATIVE_OPERATION_SEQUENCE,
    });
    expect(
      database
        .prepare(
          `SELECT mutation_head AS mutationHead,
            native_operation_head AS nativeOperationHead
           FROM terminal_live_sessions WHERE terminal_id = ?`,
        )
        .get(terminal.id),
    ).toEqual({
      mutationHead: MAX_TERMINAL_MUTATION_SEQUENCE,
      nativeOperationHead: MAX_TERMINAL_NATIVE_OPERATION_SEQUENCE,
    });
  });

  it.each([
    {
      label: "mutation",
      mutationHead: MAX_TERMINAL_MUTATION_SEQUENCE,
      nativeOperationHead: MAX_TERMINAL_NATIVE_OPERATION_SEQUENCE - 1,
    },
    {
      label: "native operation",
      mutationHead: MAX_TERMINAL_MUTATION_SEQUENCE - 1,
      nativeOperationHead: MAX_TERMINAL_NATIVE_OPERATION_SEQUENCE,
    },
  ])(
    "rejects an exhausted $label sequence with zero partial head advancement",
    ({ label, mutationHead, nativeOperationHead }) => {
      const terminal = createRunning();
      const controller = insertDirectController(terminal.id);
      database
        .prepare(
          `UPDATE terminal_live_sessions
           SET mutation_head = ?, native_operation_head = ?
           WHERE terminal_id = ?`,
        )
        .run(mutationHead, nativeOperationHead, terminal.id);

      expect(() =>
        prepareBoundedWrite({
          commandId: `command_sequence_exhausted_${label.replaceAll(" ", "_")}`,
          controller,
          terminalId: terminal.id,
        }),
      ).toThrow(expect.objectContaining({ code: "saturated" }));
      expect(
        database
          .prepare(
            `SELECT mutation_head AS mutationHead,
              native_operation_head AS nativeOperationHead,
              (SELECT COUNT(*) FROM terminal_live_mutations
                WHERE method = 'terminal.input.write') AS writes
             FROM terminal_live_sessions WHERE terminal_id = ?`,
          )
          .get(terminal.id),
      ).toEqual({ mutationHead, nativeOperationHead, writes: 0 });
    },
  );

  it("durably settles a spontaneous clean process exit without a mutation receipt", () => {
    const terminal = createRunning();
    const settled = recordLiveTerminalProcessSettlement(database, {
      cleanup: "known_identity_members_complete",
      exit: { code: 0, signal: nullValue },
      generation: 1,
      recordedAt: later(4),
      terminalId: terminal.id,
    });
    expect(settled).toMatchObject({
      cleanup: {
        state: "known_identity_members_complete",
        unknownSurvivorExclusion: "unavailable",
      },
      eventHead: "4",
      exit: { code: 0, observedAt: later(4) },
      revision: "4",
      state: "exited",
    });
    expect(
      database
        .prepare(
          `SELECT event_type AS eventType FROM terminal_live_events
           WHERE terminal_id = ? ORDER BY event_cursor`,
        )
        .all(terminal.id),
    ).toEqual([
      { eventType: "lifecycle-transition" },
      { eventType: "lifecycle-transition" },
      { eventType: "exit" },
      { eventType: "cleanup" },
    ]);
    expect(
      recordLiveTerminalProcessSettlement(database, {
        cleanup: "known_identity_members_complete",
        exit: { code: 0, signal: nullValue },
        generation: 1,
        recordedAt: later(5),
        terminalId: terminal.id,
      }),
    ).toEqual(settled);
  });

  it("fences an unknown process exit as disconnected without inventing cleanup", () => {
    const terminal = createRunning();
    const settled = recordLiveTerminalProcessSettlement(database, {
      cleanup: "unknown",
      exit: { failed: true },
      generation: 1,
      recordedAt: later(4),
      terminalId: terminal.id,
    });
    expect(settled).toMatchObject({
      cleanup: { reason: "host_failed", state: "unknown" },
      eventHead: "4",
      exit: { observedAt: later(4), signal: "unknown" },
      revision: "3",
      state: "disconnected",
    });
  });

  it("atomically compensates only an attempted create with exact observed clean exit facts", () => {
    const { mutation, requestDigest } = createAttempted(
      "command_create_ack_lost",
    );
    const unknown = recordLiveTerminalNativeOutcomeUnknown(database, {
      commandId: mutation.commandId,
      reason: "native_acknowledgement_lost",
      recordedAt: later(3),
      requestDigest,
      settlement: {
        cleanup: "known_identity_members_complete",
        exit: { code: 7, signal: nullValue },
      },
    });
    expect(unknown).toMatchObject({
      method: "terminal.create",
      outcome: "outcome_unknown",
      terminalGeneration: 1,
      terminalId: mutation.terminalId,
    });
    expect(
      readLiveTerminalSession(database, mutation.terminalId),
    ).toMatchObject({
      cleanup: { state: "known_identity_members_complete" },
      eventHead: "3",
      exit: { code: 7, observedAt: later(3) },
      revision: "2",
      state: "exited",
    });
    const events = database
      .prepare(
        `SELECT event_type AS eventType, metadata_json AS metadataJson
         FROM terminal_live_events WHERE terminal_id = ? ORDER BY event_cursor`,
      )
      .all(mutation.terminalId) as unknown as readonly {
      readonly eventType: string;
      readonly metadataJson: string;
    }[];
    expect(events.map(({ eventType }) => eventType)).toEqual([
      "lifecycle-transition",
      "exit",
      "cleanup",
    ]);
    expect(JSON.parse(events[0]?.metadataJson ?? "{}")).toMatchObject({
      transition: "create-failure-cleanup",
    });
    expect(
      recordLiveTerminalNativeOutcomeUnknown(database, {
        commandId: mutation.commandId,
        reason: "native_acknowledgement_lost",
        recordedAt: later(4),
        requestDigest,
        settlement: {
          cleanup: "known_identity_members_complete",
          exit: { code: 7, signal: nullValue },
        },
      }),
    ).toEqual(unknown);
  });

  it("does not authorize clean create compensation before the attempted marker", () => {
    const parameters = {
      columns: 80,
      commandId: "command_create_dispatching_unknown",
      expectedRevision: "0" as const,
      mode: "interactive" as const,
      rows: 24,
      workspaceId: "workspace_live",
    };
    const requestDigest = liveTerminalCommandRequestDigest(
      "terminal.create",
      parameters,
    );
    const prepared = prepareLiveTerminalCreate(database, {
      parameters,
      recordedAt,
      requestDigest,
    });
    const identity = {
      commandId: parameters.commandId,
      effectPhase: "native-effect" as const,
      generation: 1,
      mutationSequence: 1,
      nativeOperationSequence: 1,
      terminalId: prepared.session.id,
    };
    claimLiveTerminalMutationDispatch(database, {
      ...identity,
      recordedAt: later(1),
    });
    recordLiveTerminalNativeOutcomeUnknown(database, {
      commandId: parameters.commandId,
      reason: "native_acknowledgement_lost",
      recordedAt: later(2),
      requestDigest,
      settlement: {
        cleanup: "known_identity_members_complete",
        exit: { code: 0, signal: nullValue },
      },
    });
    const terminal = readLiveTerminalSession(database, prepared.session.id);
    expect(terminal).toMatchObject({
      cleanup: {
        reason: "native_acknowledgement_lost",
        state: "unknown",
      },
      state: "disconnected",
    });
    expect(terminal).not.toHaveProperty("exit");
  });
});
