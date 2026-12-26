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
} from "../../../storage/schema/index.js";
import {
  seedSessionTestProject,
  shadowTableWithLooseCopy,
} from "../../../testing/database/index.js";
import {
  claimLiveTerminalMutationDispatch,
  markLiveTerminalMutationAttempted,
  recoverLiveTerminalAuthorityAfterNodeRestart,
  transitionLiveTerminalRecovery,
} from "../live/index.js";
import { readLiveTerminalSession } from "../record/index.js";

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
} from "./commands.js";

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
    seedSessionTestProject(database, "project_live", {
      name: "Live",
      recordedAt,
    });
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

  const insertLeaseWithoutId = (terminalId: string) => {
    shadowTableWithLooseCopy(database, "terminal_live_controller_leases");
    database
      .prepare(
        `INSERT INTO temp.terminal_live_controller_leases(
          lease_id, terminal_id, generation, revision, state
        ) VALUES (NULL, ?, 1, 1, 'active')`,
      )
      .run(terminalId);
  };

  it("refuses interactive Terminal preparation while the Project is archived", () => {
    database.exec(
      "UPDATE projects SET archived_at = updated_at WHERE project_id = 'project_live'",
    );
    expect(() => createAttempted("command_terminal_archived")).toThrow(
      expect.objectContaining({
        code: "storage_conflict",
        message: expect.stringContaining("Project is archived"),
      }),
    );
    expect(
      database.prepare("SELECT * FROM terminal_live_mutations").all(),
    ).toEqual([]);
    database.exec(
      "UPDATE projects SET archived_at = NULL WHERE project_id = 'project_live'",
    );
    expect(createAttempted("command_terminal_archived").mutation).toBeDefined();
  });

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

  const requestController = (terminalId: string) => {
    const parameters = {
      commandId: "command_fence_request",
      requestedLeaseDurationMs: 5000,
      terminalGeneration: 1,
      terminalId,
    };
    const requested = requestLiveTerminalController(database, {
      parameters,
      recordedAt: later(4),
      requestDigest: liveTerminalCommandRequestDigest(
        "terminal.controller.request",
        parameters,
      ),
    });
    if (requested.outcome !== "acknowledged") throw new Error("not requested");
    return requested.controllerRequest;
  };

  const acquireParameters = (
    terminal: ReturnType<typeof createRunning>,
    controllerRequestId: string,
  ) => ({
    commandId: "command_fence_acquire",
    controllerRequestId,
    expectedTerminalRevision: terminal.revision,
    terminalGeneration: 1,
    terminalId: terminal.id,
  });

  const acquireController = (terminal: ReturnType<typeof createRunning>) => {
    const request = requestController(terminal.id);
    const parameters = acquireParameters(terminal, request.id);
    const acquired = acquireLiveTerminalController(database, {
      parameters,
      recordedAt: later(5),
      requestDigest: liveTerminalCommandRequestDigest(
        "terminal.controller.acquire",
        parameters,
      ),
    });
    if (acquired.outcome !== "acknowledged") throw new Error("not acquired");
    const { epoch, expiresAt, id, revision } = acquired.lease;
    return {
      controller: {
        epoch,
        expiresAt,
        id,
        revision,
        terminalGeneration: 1,
        terminalId: terminal.id,
      },
      terminalRevision: acquired.receipt.terminalRevision,
    };
  };

  const writeInput = (input: {
    readonly controller: ReturnType<typeof acquireController>["controller"];
    readonly expectedTerminalRevision: string;
    readonly recordedAt: string;
  }) => {
    const bytes = Buffer.from("x", "utf8");
    const parameters = {
      bytesBase64: bytes.toString("base64"),
      commandId: "command_fenced_write",
      controller: input.controller,
      expectedTerminalRevision: input.expectedTerminalRevision,
      inputId: "input_fenced",
      inputSequence: 1,
      terminalId: input.controller.terminalId,
    };
    return prepareLiveTerminalNativeMutation(database, {
      method: "terminal.input.write",
      parameters,
      recordedAt: input.recordedAt,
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

  const headsAndMutations = (terminalId: string, method: string) =>
    database
      .prepare(
        `SELECT CAST(mutation_head AS TEXT) AS mutationHead,
          CAST(native_operation_head AS TEXT) AS nativeOperationHead,
          revision,
          (SELECT COUNT(*) FROM terminal_live_mutations
            WHERE terminal_id = ? AND method = ?) AS mutations
         FROM terminal_live_sessions WHERE terminal_id = ?`,
      )
      .get(terminalId, method, terminalId);

  const releaseController = (input: {
    readonly acquired: ReturnType<typeof acquireController>;
    readonly expectedTerminalRevision: string;
  }) =>
    releaseLiveTerminalController(database, {
      parameters: {
        commandId: "command_fence_release",
        controller: input.acquired.controller,
        expectedTerminalRevision: input.expectedTerminalRevision,
        terminalId: input.acquired.controller.terminalId,
      },
      recordedAt: later(6),
      requestDigest: liveTerminalCommandRequestDigest(
        "terminal.controller.release",
        input.acquired.controller.id,
      ),
    });

  it("fences a native input sent at its controller lease expiry", () => {
    const terminal = createRunning();
    const acquired = acquireController(terminal);
    const before = headsAndMutations(terminal.id, "terminal.input.write");
    expect(() =>
      writeInput({
        controller: acquired.controller,
        expectedTerminalRevision: acquired.terminalRevision,
        recordedAt: acquired.controller.expiresAt,
      }),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    expect(headsAndMutations(terminal.id, "terminal.input.write")).toEqual(
      before,
    );
    expect(before).toMatchObject({ mutations: 0 });
  });

  it("fences a native input that names a later controller epoch", () => {
    const terminal = createRunning();
    const acquired = acquireController(terminal);
    const before = headsAndMutations(terminal.id, "terminal.input.write");
    expect(() =>
      writeInput({
        controller: {
          ...acquired.controller,
          epoch: String(BigInt(acquired.controller.epoch) + 1n),
        },
        expectedTerminalRevision: acquired.terminalRevision,
        recordedAt: later(6),
      }),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    expect(headsAndMutations(terminal.id, "terminal.input.write")).toEqual(
      before,
    );
  });

  it("fences a native input after its controller lease was released", () => {
    const terminal = createRunning();
    const acquired = acquireController(terminal);
    const released = releaseController({
      acquired,
      expectedTerminalRevision: acquired.terminalRevision,
    });
    if (released.outcome !== "acknowledged") throw new Error("not released");
    const before = headsAndMutations(terminal.id, "terminal.input.write");
    expect(() =>
      writeInput({
        controller: {
          ...acquired.controller,
          revision: released.lease.revision,
        },
        expectedTerminalRevision: released.receipt.terminalRevision,
        recordedAt: later(7),
      }),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    expect(headsAndMutations(terminal.id, "terminal.input.write")).toEqual(
      before,
    );
  });

  /** A write left attempted when its Terminal's process settlement ended it first. */
  const attemptWriteThenSettleProcess = (
    cleanup: "known_identity_members_complete" | "unknown",
  ) => {
    const terminal = createRunning();
    const acquired = acquireController(terminal);
    const { mutation } = writeInput({
      controller: acquired.controller,
      expectedTerminalRevision: acquired.terminalRevision,
      recordedAt: later(6),
    });
    const identity = {
      commandId: mutation.commandId,
      effectPhase: "native-effect" as const,
      generation: 1,
      mutationSequence: mutation.mutationSequence,
      nativeOperationSequence: mutation.nativeOperationSequence,
      terminalId: terminal.id,
    };
    claimLiveTerminalMutationDispatch(database, {
      ...identity,
      recordedAt: later(7),
    });
    markLiveTerminalMutationAttempted(database, {
      ...identity,
      recordedAt: later(8),
    });
    const settled = recordLiveTerminalProcessSettlement(database, {
      cleanup,
      exit:
        cleanup === "unknown"
          ? { failed: true }
          : { code: 0, signal: nullValue },
      generation: 1,
      recordedAt: later(9),
      terminalId: terminal.id,
    });
    return { mutation, settled };
  };

  const settledFacts = (commandId: string, terminalId: string) => ({
    lifecycleEvents: database
      .prepare(
        `SELECT COUNT(*) AS count FROM terminal_live_events
         WHERE terminal_id = ? AND event_type = 'lifecycle-transition'`,
      )
      .get(terminalId)?.count,
    mutation: database
      .prepare(
        `SELECT dispatch_state AS state FROM terminal_live_mutations
         WHERE command_id = ?`,
      )
      .get(commandId)?.state,
    receipt: database
      .prepare(
        `SELECT result_json AS json FROM command_receipts WHERE command_id = ?`,
      )
      .get(commandId)?.json,
    terminal: readLiveTerminalSession(database, terminalId),
  });

  it.each(["unknown", "known_identity_members_complete"] as const)(
    "records a write's unknown outcome after a %s process settlement ended its Terminal",
    (cleanup) => {
      const { mutation, settled } = attemptWriteThenSettleProcess(cleanup);
      const before = settledFacts(mutation.commandId, settled.id);
      expect(
        recordLiveTerminalNativeOutcomeUnknown(database, {
          commandId: mutation.commandId,
          reason: "host_failed",
          recordedAt: later(10),
          requestDigest: mutation.requestDigest,
        }),
      ).toMatchObject({
        method: "terminal.input.write",
        outcome: "outcome_unknown",
      });
      expect(settledFacts(mutation.commandId, settled.id)).toMatchObject({
        lifecycleEvents: before.lifecycleEvents,
        mutation: "outcome_unknown",
        terminal: { revision: settled.revision, state: settled.state },
      });
    },
  );

  it.each(["unknown", "known_identity_members_complete"] as const)(
    "recovers at restart a write left attempted on a Terminal a %s process settlement ended",
    (cleanup) => {
      const { mutation, settled } = attemptWriteThenSettleProcess(cleanup);
      const before = settledFacts(mutation.commandId, settled.id);
      expect(
        recoverLiveTerminalAuthorityAfterNodeRestart(database, later(10)),
      ).toEqual({ recoveredCommandIds: [mutation.commandId] });
      const after = settledFacts(mutation.commandId, settled.id);
      expect(after).toMatchObject({
        lifecycleEvents: before.lifecycleEvents,
        mutation: "outcome_unknown",
        terminal: { revision: settled.revision, state: settled.state },
      });
      expect(JSON.parse(String(after.receipt))).toMatchObject({
        method: "terminal.input.write",
        outcome: "outcome_unknown",
      });
    },
  );

  it("keeps a target-start recovery of an ended Terminal illegal", () => {
    const { settled } = attemptWriteThenSettleProcess("unknown");
    expect(() => transitionLiveTerminalRecovery(settled, true)).toThrow(
      expect.objectContaining({ code: "storage_conflict" }),
    );
  });

  it("refuses to acquire a ready controller request at its deadline", () => {
    const terminal = createRunning();
    const request = requestController(terminal.id);
    const parameters = acquireParameters(terminal, request.id);
    const before = headsAndMutations(
      terminal.id,
      "terminal.controller.acquire",
    );
    expect(() =>
      acquireLiveTerminalController(database, {
        parameters,
        recordedAt: request.expiresAt,
        requestDigest: liveTerminalCommandRequestDigest(
          "terminal.controller.acquire",
          parameters,
        ),
      }),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    expect(
      headsAndMutations(terminal.id, "terminal.controller.acquire"),
    ).toEqual(before);
    expect(
      database
        .prepare(
          "SELECT COUNT(*) AS count FROM terminal_live_controller_leases WHERE terminal_id = ?",
        )
        .get(terminal.id),
    ).toEqual({ count: 0 });
  });

  it("refuses a controller release that names a stale Terminal revision", () => {
    const terminal = createRunning();
    const acquired = acquireController(terminal);
    const before = headsAndMutations(
      terminal.id,
      "terminal.controller.release",
    );
    expect(() =>
      releaseController({
        acquired,
        expectedTerminalRevision: terminal.revision,
      }),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    expect(
      headsAndMutations(terminal.id, "terminal.controller.release"),
    ).toEqual(before);
    expect(
      database
        .prepare(
          "SELECT state, CAST(revision AS TEXT) AS revision FROM terminal_live_controller_leases WHERE lease_id = ?",
        )
        .get(acquired.controller.id),
    ).toEqual({ revision: "1", state: "active" });
  });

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

  it("keeps the host's reason on a Terminal whose process failed", () => {
    const terminal = createRunning();
    const failure = {
      message: "internal: target_exec_failed",
      step: "launch",
    } as const;
    recordLiveTerminalProcessSettlement(database, {
      cleanup: "unknown",
      exit: { failed: true, failure },
      generation: 1,
      recordedAt: later(4),
      terminalId: terminal.id,
    });
    expect(readLiveTerminalSession(database, terminal.id)).toMatchObject({
      cleanup: { failure, reason: "host_failed", state: "unknown" },
      state: "disconnected",
    });
  });

  it("keeps the launch error on a create whose host failed", () => {
    const { mutation, requestDigest } = createAttempted(
      "command_create_host_failed",
    );
    const failure = {
      message: "The helper could not start.",
      step: "launch",
    } as const;
    recordLiveTerminalNativeOutcomeUnknown(database, {
      commandId: mutation.commandId,
      failure,
      reason: "host_failed",
      recordedAt: later(3),
      requestDigest,
    });
    expect(
      readLiveTerminalSession(database, mutation.terminalId),
    ).toMatchObject({
      cleanup: { failure, reason: "host_failed", state: "unknown" },
      state: "disconnected",
    });
  });

  it("refuses a settlement whose active lease row has no id", () => {
    const terminal = createRunning();
    insertLeaseWithoutId(terminal.id);
    expect(() =>
      recordLiveTerminalProcessSettlement(database, {
        cleanup: "unknown",
        exit: { failed: true },
        generation: 1,
        recordedAt: later(4),
        terminalId: terminal.id,
      }),
    ).toThrow(
      expect.objectContaining({
        code: "storage_corrupt",
        message:
          "A stored row of terminal_live_controller_leases (key lease_id) is malformed.",
      }),
    );
  });

  it("refuses an unknown outcome whose active lease row has no id", () => {
    const { mutation, requestDigest } = createAttempted(
      "command_create_lease_without_id",
    );
    insertLeaseWithoutId(mutation.terminalId);
    expect(() =>
      recordLiveTerminalNativeOutcomeUnknown(database, {
        commandId: mutation.commandId,
        reason: "host_failed",
        recordedAt: later(3),
        requestDigest,
      }),
    ).toThrow(
      expect.objectContaining({
        code: "storage_corrupt",
        message:
          "A stored row of terminal_live_controller_leases (key lease_id) is malformed.",
      }),
    );
  });

  it("refuses an unknown outcome whose open controller request has no id", () => {
    const { mutation, requestDigest } = createAttempted(
      "command_create_request_without_id",
    );
    shadowTableWithLooseCopy(database, "terminal_live_controller_requests");
    database
      .prepare(
        `INSERT INTO temp.terminal_live_controller_requests(
          controller_request_id, terminal_id, generation, state
        ) VALUES (NULL, ?, 1, 'ready')`,
      )
      .run(mutation.terminalId);
    expect(() =>
      recordLiveTerminalNativeOutcomeUnknown(database, {
        commandId: mutation.commandId,
        reason: "host_failed",
        recordedAt: later(3),
        requestDigest,
      }),
    ).toThrow(
      expect.objectContaining({
        code: "storage_corrupt",
        message:
          "A stored row of terminal_live_controller_requests (key controller_request_id) is malformed.",
      }),
    );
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
