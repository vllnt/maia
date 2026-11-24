import assert from "node:assert/strict";

import { describe, test } from "vitest";

import { COORDINATOR_TOOL_OPERATIONS } from "../coordinator-tool/index.js";
import { MAIA_PROTOCOL_VERSION } from "../envelope/index.js";
import { agentExposureOf } from "../feature/index.js";
import { MAIA_FEATURE_OPERATIONS } from "../feature/index.js";
import {
  LOCAL_NODE_REQUEST_METHODS,
  localNodeSuccessEnvelopeSchema,
  MAX_LOCAL_NODE_FRAME_BYTES,
} from "../local-node/index.js";
import { SESSION_ROLE_OPERATIONS } from "../session-guard/index.js";

import {
  terminalChunkSchema,
  terminalCreateParametersSchema,
  terminalCreateResultSchema,
  terminalEventSchema,
  terminalEventsListResultSchema,
  terminalListResultSchema,
  terminalReadResultSchema,
  terminalSchema,
  terminalShowResultSchema,
} from "./contract.js";
import {
  LIVE_TERMINAL_EVENT_SCHEMA_VERSION,
  LIVE_TERMINAL_MUTATION_SCHEMA_VERSION,
  LIVE_TERMINAL_SCHEMA_VERSION,
  liveTerminalControllerRequestParametersSchema,
  liveTerminalControllerRequestResultSchema,
  liveTerminalControllerRequestShowParametersSchema,
  liveTerminalControllerRequestShowResultSchema,
  liveTerminalMutationOutcomeUnknownSchema,
  liveTerminalMutationReceiptSchema,
  liveTerminalObserverAttachParametersSchema,
  liveTerminalObserverAttachResultSchema,
  liveTerminalObserverCheckResultSchema,
  liveTerminalReconcileParametersSchema,
  liveTerminalReconcileResultSchema,
  liveTerminalRestartResultSchema,
  liveTerminalWriteParametersSchema,
  MAX_TERMINAL_CONTROLLER_REQUESTS_PER_TERMINAL,
  MAX_TERMINAL_GENERATION,
  MAX_TERMINAL_OBSERVER_CHECK_RESPONSE_BYTES,
  MAX_TERMINAL_PROGRAM_ARGUMENT_BYTES,
  MAX_TERMINAL_PROGRAM_ARGUMENTS,
  MAX_TERMINAL_RESPONSE_BYTES,
  TERMINAL_PROGRAM_NOT_ADMITTED_ERROR_CODE,
  TERMINAL_REVOCATION_POLICY_REVISION,
} from "./live-contract.js";

const recordedAt = "2026-08-11T22:00:00.000Z";
const capability = {
  assumption: "cooperative_unsandboxed_local_user_code_may_include_automation",
  hardContainment: false,
  limits: {
    cpuTime: "unavailable",
    memory: "unavailable",
    processCount: "unavailable",
    survivorCleanup: "unavailable",
    wallTime: "cooperative",
  },
  measurementSources: {
    host: "process_host",
    knownMembers: "darwin_descendant_snapshot",
  },
  releaseQualified: false,
  revocationPolicyRevision: TERMINAL_REVOCATION_POLICY_REVISION,
  sourceCandidate: true,
  tier: "local_user_interactive_terminal",
} as const;

const terminal = {
  capability,
  chunkHead: "0",
  cleanup: { semantic: "known_identity_members", state: "pending" },
  createdAt: recordedAt,
  eventHead: "1",
  generation: 1,
  id: "terminal_live_01",
  mutationHead: "1",
  projectId: "project_01",
  revision: "1",
  schemaVersion: LIVE_TERMINAL_SCHEMA_VERSION,
  state: "running",
  updatedAt: recordedAt,
  viewport: { columns: 120, rows: 40 },
  workspaceId: "workspace_01",
  workspaceRevision: "1",
} as const;

const createReceipt = {
  actorId: "actor_local_user",
  capability,
  commandId: "command_create_01",
  delivery: "new",
  method: "terminal.create",
  mutationSequence: 1,
  nativeAcknowledgement: { fact: "generation_started" },
  nativeOperationSequence: 1,
  operation: "create",
  receiptId: "receipt_create_01",
  recordedAt,
  schemaVersion: LIVE_TERMINAL_MUTATION_SCHEMA_VERSION,
  terminalGeneration: 1,
  terminalId: terminal.id,
  terminalRevision: "1",
} as const;

const outputEvent = {
  bytesBase64: Buffer.from("ready\r\n").toString("base64"),
  capability,
  cursor: "1",
  recordedAt,
  schemaVersion: LIVE_TERMINAL_EVENT_SCHEMA_VERSION,
  terminalGeneration: 1,
  terminalId: terminal.id,
  type: "output",
} as const;
const { nativeOperationSequence: _createNativeSequence, ...policyReceiptBase } =
  createReceipt;

const outputChunk = {
  bytesBase64: outputEvent.bytesBase64,
  capability,
  cursor: "1",
  generation: 1,
  recordedAt,
  schemaVersion: LIVE_TERMINAL_EVENT_SCHEMA_VERSION,
  terminalId: terminal.id,
} as const;

const withKnownMembers = (knownMembers: string) => ({
  ...terminal,
  capability: {
    ...capability,
    measurementSources: { host: "process_host", knownMembers },
  },
});

describe("live terminal contract", () => {
  test("evolves the original durable terminal aggregate and queries", () => {
    assert.deepEqual(terminalSchema.parse(terminal), terminal);
    assert.deepEqual(
      terminalListResultSchema.parse({
        items: [terminal],
        method: "terminal.list",
      }).items,
      [terminal],
    );
    assert.deepEqual(
      terminalShowResultSchema.parse({
        method: "terminal.show",
        terminal,
      }).terminal,
      terminal,
    );
    assert.deepEqual(
      terminalReadResultSchema.parse({
        headChunkCursor: "1",
        items: [outputChunk],
        method: "terminal.read",
        terminalId: terminal.id,
      }).items[0],
      outputChunk,
    );
  });

  test("admits fixed live creation without ambient execution inputs", () => {
    const parameters = {
      columns: 120,
      commandId: "command_create_01",
      expectedRevision: "0",
      mode: "interactive",
      rows: 40,
      workspaceId: "workspace_01",
    } as const;
    assert.deepEqual(
      terminalCreateParametersSchema.parse(parameters),
      parameters,
    );
    [
      { argv: ["-c", "id"] },
      { cwd: "/tmp" },
      { environment: { secret: "value" } },
      { executable: "/bin/sh" },
    ].forEach((extra) => {
      assert.equal(
        terminalCreateParametersSchema.safeParse({ ...parameters, ...extra })
          .success,
        false,
      );
    });
    const createResult = terminalCreateResultSchema.parse({
      accepted: true,
      delivery: "new",
      method: "terminal.create",
      outcome: "acknowledged",
      receipt: createReceipt,
      terminal,
    });
    assert.equal("terminal" in createResult, true);
    if ("terminal" in createResult) {
      assert.deepEqual(createResult.terminal, terminal);
    }
  });

  test("bounds a program in place of the shell to a name and argv items", () => {
    const parameters = {
      columns: 120,
      commandId: "command_create_02",
      expectedRevision: "0",
      mode: "interactive",
      program: { argv: ["--help", "", "a b"], name: "codex" },
      rows: 40,
      workspaceId: "workspace_01",
    } as const;
    assert.deepEqual(
      terminalCreateParametersSchema.parse(parameters),
      parameters,
    );
    [
      { argv: [], name: "/usr/bin/codex" },
      { argv: [], name: "Codex" },
      { argv: [], name: "codex;id" },
      { argv: [], name: "a".repeat(33) },
      { name: "codex" },
      { argv: ["nul\0byte"], name: "codex" },
      {
        argv: ["é".repeat(MAX_TERMINAL_PROGRAM_ARGUMENT_BYTES / 2 + 1)],
        name: "codex",
      },
      {
        argv: Array.from(
          { length: MAX_TERMINAL_PROGRAM_ARGUMENTS + 1 },
          () => "x",
        ),
        name: "codex",
      },
      { argv: [], executable: "/bin/sh", name: "codex" },
    ].forEach((program) => {
      assert.equal(
        terminalCreateParametersSchema.safeParse({ ...parameters, program })
          .success,
        false,
        JSON.stringify(program).slice(0, 80),
      );
    });
    assert.equal(
      terminalCreateParametersSchema.safeParse({
        ...parameters,
        program: {
          argv: ["x".repeat(MAX_TERMINAL_PROGRAM_ARGUMENT_BYTES)],
          name: "codex",
        },
      }).success,
      true,
    );
    assert.equal(
      TERMINAL_PROGRAM_NOT_ADMITTED_ERROR_CODE,
      "terminal_program_not_admitted",
    );
  });

  test("keeps every Terminal operation with a person in a trusted client", () => {
    // A person's Terminal runs with the person's authority (D-175), so no
    // agent, coordinator (MCP), voice or Session tool may reach it. TM7 owns
    // agent terminals and their containment.
    const methods = LOCAL_NODE_REQUEST_METHODS.filter((method) =>
      method.startsWith("terminal."),
    );
    assert.ok(methods.includes("terminal.create"));
    assert.ok(methods.includes("terminal.input.write"));
    methods.forEach((method) => {
      assert.notEqual(agentExposureOf(method).access, "eligible", method);
    });
    const terminalOperations = MAIA_FEATURE_OPERATIONS.filter((operation) =>
      operation.method.startsWith("terminal."),
    );
    assert.ok(terminalOperations.length > 0);
    terminalOperations.forEach(({ method, projections }) => {
      assert.equal(projections.coordinator, false, method);
      assert.equal(projections.voice, false, method);
    });
    const tools = [
      ...COORDINATOR_TOOL_OPERATIONS,
      ...Object.values(SESSION_ROLE_OPERATIONS).flat(),
    ];
    assert.deepEqual(
      tools.filter((operation) => operation.startsWith("terminal.")),
      [],
    );
    assert.equal(
      terminalOperations.find(({ method }) => method === "terminal.create")
        ?.policy.confirmation,
      "trusted-client-required",
    );
  });

  test("names the platform source of a Terminal's known members", () => {
    assert.equal(
      terminalSchema.safeParse(withKnownMembers("linux_cgroup")).success,
      true,
    );
    assert.equal(
      terminalSchema.safeParse(withKnownMembers("pid_list")).success,
      false,
    );
  });

  test("makes capability and known-identity cleanup truth mandatory", () => {
    assert.equal(
      terminalSchema.safeParse({ ...terminal, capability: undefined }).success,
      false,
    );
    assert.equal(
      terminalSchema.safeParse({
        ...terminal,
        capability: { ...capability, hardContainment: true },
      }).success,
      false,
    );
    assert.equal(
      terminalSchema.safeParse({
        ...terminal,
        cleanup: {
          semantic: "known_identity_members_complete",
          state: "known_identity_members_complete",
        },
        exit: { code: 0, observedAt: recordedAt },
        state: "exited",
      }).success,
      false,
    );
    assert.equal(
      terminalEventSchema.safeParse({ ...outputEvent, capability: undefined })
        .success,
      false,
    );
    assert.equal(
      terminalChunkSchema.safeParse({
        ...outputChunk,
        capability: undefined,
      }).success,
      false,
    );
    assert.equal(
      terminalCreateResultSchema.safeParse({
        accepted: false,
        delivery: "new",
        method: "terminal.create",
        receipt: createReceipt,
        terminal,
      }).success,
      false,
    );
    assert.equal(
      terminalCreateResultSchema.safeParse({
        accepted: true,
        delivery: "duplicate",
        method: "terminal.create",
        outcome: "acknowledged",
        receipt: createReceipt,
        terminal,
      }).success,
      false,
    );
  });

  test("bounds generations, FIFO positions, and controller fences", () => {
    assert.equal(
      terminalSchema.safeParse({
        ...terminal,
        generation: MAX_TERMINAL_GENERATION,
      }).success,
      true,
    );
    assert.equal(
      terminalSchema.safeParse({
        ...terminal,
        generation: MAX_TERMINAL_GENERATION + 1,
      }).success,
      false,
    );
    assert.equal(
      liveTerminalControllerRequestShowResultSchema.safeParse({
        controllerRequest: {
          capability,
          expiresAt: recordedAt,
          id: "controller_request_01",
          position: MAX_TERMINAL_CONTROLLER_REQUESTS_PER_TERMINAL + 1,
          requestedAt: recordedAt,
          state: "pending",
          terminalGeneration: 1,
          terminalId: terminal.id,
        },
        method: "terminal.controller.request.show",
      }).success,
      false,
    );
    const write = {
      bytesBase64: Buffer.from("pwd\n").toString("base64"),
      commandId: "command_write_01",
      controller: {
        epoch: "1",
        expiresAt: recordedAt,
        id: "controller_01",
        revision: "1",
        terminalGeneration: 1,
        terminalId: terminal.id,
      },
      expectedTerminalRevision: "1",
      inputId: "input_01",
      inputSequence: 1,
      terminalId: terminal.id,
    } as const;
    assert.deepEqual(liveTerminalWriteParametersSchema.parse(write), write);
    assert.equal(
      liveTerminalWriteParametersSchema.safeParse({
        ...write,
        controller: {
          ...write.controller,
          terminalGeneration: MAX_TERMINAL_GENERATION + 1,
        },
      }).success,
      false,
    );
  });

  test("uses caller-stable expiring observer attachments and check renewal", () => {
    const attach = {
      afterCursor: "0",
      attachId: "attach_01",
      commandId: "command_attach_01",
      requestedLeaseDurationMs: 30_000,
      terminalId: terminal.id,
    } as const;
    assert.deepEqual(
      liveTerminalObserverAttachParametersSchema.parse(attach),
      attach,
    );
    const duplicateAttachment = {
      attachId: attach.attachId,
      capability,
      delivery: "duplicate",
      expiresAt: recordedAt,
      method: "terminal.observer.attach",
      observerId: attach.attachId,
      renewal: "successful-check-renews",
      snapshot: {
        headCursor: "1",
        oldestAvailableCursor: "1",
        retainedBytes: 7,
        retainedLines: 1,
        tail: [outputChunk],
        terminal,
      },
      terminalGeneration: 1,
    } as const;
    const firstDuplicate =
      liveTerminalObserverAttachResultSchema.parse(duplicateAttachment);
    const secondDuplicate =
      liveTerminalObserverAttachResultSchema.parse(duplicateAttachment);
    assert.equal(firstDuplicate.observerId, attach.attachId);
    assert.deepEqual(secondDuplicate, firstDuplicate);
    assert.equal(
      liveTerminalObserverCheckResultSchema.parse({
        capability,
        events: [outputEvent],
        headCursor: "1",
        leaseExpiresAt: recordedAt,
        method: "terminal.observer.check",
        observerId: attach.attachId,
        renewal: "successful-check-renewed",
        terminalGeneration: 1,
        terminalId: terminal.id,
        timedOut: false,
      }).renewal,
      "successful-check-renewed",
    );
  });

  test("bounds observer response bytes independently of event count", () => {
    const large = {
      ...outputEvent,
      bytesBase64: Buffer.alloc(32 * 1024).toString("base64"),
    };
    const events = Array.from({ length: 16 }, (_, index) => ({
      ...large,
      cursor: String(index + 1),
    }));
    assert.equal(
      Buffer.byteLength(JSON.stringify({ events }), "utf8") >=
        MAX_TERMINAL_OBSERVER_CHECK_RESPONSE_BYTES,
      true,
    );
    assert.equal(
      liveTerminalObserverCheckResultSchema.safeParse({
        capability,
        events,
        headCursor: "16",
        leaseExpiresAt: recordedAt,
        method: "terminal.observer.check",
        observerId: "attach_01",
        renewal: "successful-check-renewed",
        terminalGeneration: 1,
        terminalId: terminal.id,
        timedOut: false,
      }).success,
      false,
    );
  });

  test("rejects timed-out observer checks that also deliver events", () => {
    const result = {
      capability,
      events: [outputEvent],
      headCursor: "1",
      leaseExpiresAt: recordedAt,
      method: "terminal.observer.check",
      observerId: "attach_01",
      renewal: "successful-check-renewed",
      terminalGeneration: 1,
      terminalId: terminal.id,
      timedOut: true,
    } as const;
    assert.equal(
      liveTerminalObserverCheckResultSchema.safeParse(result).success,
      false,
    );
    assert.equal(
      liveTerminalObserverCheckResultSchema.safeParse({
        ...result,
        events: [],
        timedOut: false,
      }).success,
      true,
    );
  });

  test("bounds durable pages below the authenticated local frame", () => {
    const nearLimitEvents = Array.from({ length: 32 }, (_, index) => ({
      ...outputEvent,
      bytesBase64: Buffer.alloc(16 * 1024).toString("base64"),
      cursor: String(index + 1),
    }));
    const nearLimitPage = terminalEventsListResultSchema.parse({
      headTerminalCursor: "32",
      items: nearLimitEvents,
      method: "terminal.events.list",
      terminalId: terminal.id,
    });
    assert.equal(
      Buffer.byteLength(JSON.stringify(nearLimitPage), "utf8") <
        MAX_TERMINAL_RESPONSE_BYTES,
      true,
    );
    const envelope = localNodeSuccessEnvelopeSchema.parse({
      kind: "response",
      messageId: "message_terminal_events_01",
      payload: { ok: true, result: nearLimitPage },
      protocolVersion: MAIA_PROTOCOL_VERSION,
    });
    assert.equal(
      Buffer.byteLength(JSON.stringify(envelope), "utf8") <
        MAX_LOCAL_NODE_FRAME_BYTES,
      true,
    );
    const overLimitEvents = nearLimitEvents.map((event) => ({
      ...event,
      bytesBase64: Buffer.alloc(32 * 1024).toString("base64"),
    }));
    assert.equal(
      terminalEventsListResultSchema.safeParse({
        headTerminalCursor: "32",
        items: overLimitEvents,
        method: "terminal.events.list",
        terminalId: terminal.id,
      }).success,
      false,
    );
  });

  test("delivers zero-output restart and disconnected lifecycle transitions", () => {
    const restartedTerminal = {
      ...terminal,
      eventHead: "2",
      generation: 2,
      revision: "2",
      updatedAt: recordedAt,
    } as const;
    const generationStarted = {
      capability,
      cursor: "2",
      previousCleanup: {
        semantic: "known_identity_members_complete",
        state: "known_identity_members_complete",
        unknownSurvivorExclusion: "unavailable",
      },
      previousGeneration: 1,
      previousRevision: "1",
      previousState: "restarting",
      recordedAt,
      schemaVersion: LIVE_TERMINAL_EVENT_SCHEMA_VERSION,
      terminal: restartedTerminal,
      terminalGeneration: 2,
      terminalId: terminal.id,
      transition: "generation-started",
      type: "lifecycle-transition",
    } as const;
    const restartCheck = liveTerminalObserverCheckResultSchema.parse({
      capability,
      events: [generationStarted],
      headCursor: "2",
      leaseExpiresAt: recordedAt,
      method: "terminal.observer.check",
      observerId: "attach_01",
      renewal: "successful-check-renewed",
      terminalGeneration: 2,
      terminalId: terminal.id,
      timedOut: false,
    });
    assert.equal(restartCheck.events[0]?.type, "lifecycle-transition");
    assert.equal(
      restartCheck.events.some((event) => event.type === "output"),
      false,
    );

    const disconnectedTerminal = {
      ...restartedTerminal,
      cleanup: {
        reason: "host_failed",
        semantic: "known_identity_members",
        state: "unknown",
      },
      eventHead: "3",
      revision: "3",
      state: "disconnected",
    } as const;
    const disconnected = {
      capability,
      cursor: "3",
      previousCleanup: restartedTerminal.cleanup,
      previousGeneration: 2,
      previousRevision: "2",
      previousState: "running",
      recordedAt,
      schemaVersion: LIVE_TERMINAL_EVENT_SCHEMA_VERSION,
      terminal: disconnectedTerminal,
      terminalGeneration: 2,
      terminalId: terminal.id,
      transition: "state-changed",
      type: "lifecycle-transition",
    } as const;
    const parsed = terminalEventSchema.parse(disconnected);
    assert.equal("type" in parsed && parsed.type, "lifecycle-transition");
    if ("type" in parsed && parsed.type === "lifecycle-transition") {
      assert.equal(parsed.terminal.state, "disconnected");
      assert.equal(parsed.terminal.cleanup.state, "unknown");
    }

    const impossibleSameState = {
      ...generationStarted,
      previousCleanup: terminal.cleanup,
      previousGeneration: 2,
      previousState: "running",
      terminal: restartedTerminal,
      transition: "state-changed",
    } as const;
    assert.equal(
      terminalEventSchema.safeParse(impossibleSameState).success,
      false,
    );

    const exitedTerminal = {
      ...terminal,
      cleanup: {
        semantic: "known_identity_members_complete",
        state: "known_identity_members_complete",
        unknownSurvivorExclusion: "unavailable",
      },
      eventHead: "2",
      exit: { code: 0, observedAt: recordedAt },
      revision: "2",
      state: "exited",
    } as const;
    const restartingPendingTerminal = {
      ...terminal,
      eventHead: "2",
      revision: "2",
      state: "restarting",
    } as const;
    const restartingCompleteTerminal = {
      ...restartingPendingTerminal,
      cleanup: exitedTerminal.cleanup,
    } as const;
    assert.equal(
      terminalSchema.safeParse(restartingPendingTerminal).success,
      true,
    );
    assert.equal(
      terminalSchema.safeParse(restartingCompleteTerminal).success,
      true,
    );
    assert.equal(
      terminalEventSchema.safeParse({
        ...generationStarted,
        previousCleanup: terminal.cleanup,
        previousGeneration: 1,
        previousRevision: "1",
        previousState: "running",
        terminal: restartingPendingTerminal,
        terminalGeneration: 1,
        transition: "state-changed",
      }).success,
      true,
    );
    const exitedRestart = {
      ...generationStarted,
      previousGeneration: 1,
      previousRevision: "1",
      previousState: "exited",
      terminal: restartingCompleteTerminal,
      terminalGeneration: 1,
      transition: "state-changed",
    } as const;
    assert.equal(terminalEventSchema.safeParse(exitedRestart).success, true);
    assert.equal(
      terminalEventSchema.safeParse({
        ...exitedRestart,
        previousCleanup: terminal.cleanup,
        terminal: restartingPendingTerminal,
      }).success,
      false,
    );
    assert.equal(
      terminalEventSchema.safeParse({
        ...exitedRestart,
        previousCleanup: {
          reason: "host_failed",
          semantic: "known_identity_members",
          state: "unknown",
        },
      }).success,
      false,
    );
    assert.equal(
      terminalEventSchema.safeParse({
        ...generationStarted,
        previousCleanup: terminal.cleanup,
      }).success,
      false,
    );
    assert.equal(
      terminalEventSchema.safeParse({
        ...generationStarted,
        previousCleanup: terminal.cleanup,
        previousState: "creating",
        terminal: exitedTerminal,
        terminalGeneration: 1,
        transition: "state-changed",
      }).success,
      false,
    );
    assert.equal(
      terminalEventSchema.safeParse({
        ...generationStarted,
        terminal: { ...restartedTerminal, eventHead: "3" },
      }).success,
      false,
    );
    assert.equal(
      terminalEventSchema.safeParse({
        ...generationStarted,
        previousRevision: restartedTerminal.revision,
      }).success,
      false,
    );
    assert.equal(
      terminalEventSchema.safeParse({
        ...generationStarted,
        previousGeneration: MAX_TERMINAL_GENERATION,
        terminal: {
          ...restartedTerminal,
          generation: MAX_TERMINAL_GENERATION,
        },
        terminalGeneration: MAX_TERMINAL_GENERATION,
      }).success,
      false,
    );
  });

  test("admits create cleanup only through its explicit compensation transition", () => {
    const compensatedTerminal = {
      ...terminal,
      cleanup: {
        semantic: "known_identity_members_complete",
        state: "known_identity_members_complete",
        unknownSurvivorExclusion: "unavailable",
      },
      eventHead: "1",
      exit: { code: 7, observedAt: recordedAt },
      revision: "2",
      state: "exited",
    } as const;
    const event = {
      capability,
      cursor: "1",
      previousCleanup: terminal.cleanup,
      previousGeneration: 1,
      previousRevision: "1",
      previousState: "creating",
      recordedAt,
      schemaVersion: LIVE_TERMINAL_EVENT_SCHEMA_VERSION,
      terminal: compensatedTerminal,
      terminalGeneration: 1,
      terminalId: terminal.id,
      transition: "create-failure-cleanup",
      type: "lifecycle-transition",
    } as const;
    assert.deepEqual(terminalEventSchema.parse(event), event);
    [
      { ...event, transition: "state-changed" },
      { ...event, previousState: "running" },
      { ...event, previousRevision: "0" },
      {
        ...event,
        terminal: { ...compensatedTerminal, eventHead: "2" },
      },
      {
        ...event,
        terminal: { ...compensatedTerminal, cleanup: terminal.cleanup },
      },
    ].forEach((invalid) => {
      assert.equal(terminalEventSchema.safeParse(invalid).success, false);
    });
  });

  test("admits only the exact target-start unknown generation edge", () => {
    const previousCleanup = {
      semantic: "known_identity_members_complete",
      state: "known_identity_members_complete",
      unknownSurvivorExclusion: "unavailable",
    } as const;
    const targetUnknown = {
      ...terminal,
      cleanup: {
        reason: "native_acknowledgement_lost",
        semantic: "known_identity_members",
        state: "unknown",
      },
      eventHead: "3",
      generation: 2,
      revision: "3",
      state: "disconnected",
    } as const;
    const event = {
      capability,
      cursor: "3",
      previousCleanup,
      previousGeneration: 1,
      previousRevision: "2",
      previousState: "restarting",
      recordedAt,
      schemaVersion: LIVE_TERMINAL_EVENT_SCHEMA_VERSION,
      terminal: targetUnknown,
      terminalGeneration: 2,
      terminalId: terminal.id,
      transition: "generation-outcome-unknown",
      type: "lifecycle-transition",
    } as const;
    assert.deepEqual(terminalEventSchema.parse(event), event);
    [
      {
        ...event,
        terminal: { ...targetUnknown, generation: 1 },
        terminalGeneration: 1,
      },
      {
        ...event,
        terminal: { ...targetUnknown, generation: 3 },
        terminalGeneration: 3,
      },
      { ...event, previousCleanup: terminal.cleanup },
      { ...event, previousRevision: "1" },
      { ...event, previousState: "running" },
      {
        ...event,
        terminal: {
          ...targetUnknown,
          cleanup: {
            reason: "host_failed",
            semantic: "known_identity_members",
            state: "unknown",
          },
        },
      },
      {
        ...event,
        terminal: {
          ...targetUnknown,
          cleanup: terminal.cleanup,
          state: "running",
        },
      },
      {
        ...event,
        previousGeneration: MAX_TERMINAL_GENERATION,
        terminal: {
          ...targetUnknown,
          generation: MAX_TERMINAL_GENERATION,
        },
        terminalGeneration: MAX_TERMINAL_GENERATION,
      },
    ].forEach((invalid) => {
      assert.equal(terminalEventSchema.safeParse(invalid).success, false);
    });
  });

  test("exposes FIFO controller request status after idempotent request changes", () => {
    const request = {
      commandId: "command_controller_request_01",
      requestedLeaseDurationMs: 30_000,
      terminalGeneration: 1,
      terminalId: terminal.id,
    } as const;
    assert.deepEqual(
      liveTerminalControllerRequestParametersSchema.parse(request),
      request,
    );
    const parameters = {
      controllerRequestId: "controller_request_01",
      terminalGeneration: 1,
      terminalId: terminal.id,
    } as const;
    assert.deepEqual(
      liveTerminalControllerRequestShowParametersSchema.parse(parameters),
      parameters,
    );
    const readyRequest = {
      capability,
      expiresAt: recordedAt,
      id: parameters.controllerRequestId,
      requestedAt: recordedAt,
      state: "ready",
      terminalGeneration: 1,
      terminalId: terminal.id,
    } as const;
    assert.equal(
      liveTerminalControllerRequestShowResultSchema.parse({
        controllerRequest: readyRequest,
        method: "terminal.controller.request.show",
      }).controllerRequest.state,
      "ready",
    );
    const duplicateResult = liveTerminalControllerRequestResultSchema.parse({
      controllerRequest: readyRequest,
      method: "terminal.controller.request",
      outcome: "acknowledged",
      receipt: {
        ...policyReceiptBase,
        commandId: request.commandId,
        delivery: "duplicate",
        method: "terminal.controller.request",
        mutationSequence: 2,
        nativeAcknowledgement: { fact: "not_applicable" },
        operation: "controller.request",
        receiptId: "receipt_controller_request_01",
      },
    });
    assert.equal("controllerRequest" in duplicateResult, true);
    if ("controllerRequest" in duplicateResult) {
      assert.equal(duplicateResult.controllerRequest.state, "ready");
    }
  });

  test("requires operation-specific native acknowledgement facts", () => {
    const writeReceipt = {
      ...createReceipt,
      commandId: "command_write_01",
      method: "terminal.input.write",
      mutationSequence: 2,
      nativeAcknowledgement: {
        acceptedBytes: 4,
        byteLength: 4,
        fact: "pty_master_all_bytes_accepted",
        inputId: "input_01",
        inputSequence: 1,
        sha256:
          "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      },
      nativeOperationSequence: 2,
      operation: "write",
      receiptId: "receipt_write_01",
      terminalRevision: "2",
    } as const;
    assert.deepEqual(
      liveTerminalMutationReceiptSchema.parse(writeReceipt),
      writeReceipt,
    );
    assert.equal(
      liveTerminalMutationReceiptSchema.safeParse({
        ...writeReceipt,
        nativeAcknowledgement: { fact: "accepted" },
      }).success,
      false,
    );
  });

  test("binds unknown and reconciliation to exact generation and operation", () => {
    const unknownWrite = {
      byteLength: 4,
      capability,
      commandId: "command_write_01",
      inputId: "input_01",
      inputSequence: 1,
      method: "terminal.input.write",
      mutationSequence: 2,
      nativeOperationSequence: 2,
      operation: "write",
      outcome: "outcome_unknown",
      reconciliation: "terminal.mutation.reconcile-required",
      replay: "forbidden",
      sha256:
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      terminalGeneration: 1,
      terminalId: terminal.id,
    } as const;
    assert.deepEqual(
      liveTerminalMutationOutcomeUnknownSchema.parse(unknownWrite),
      unknownWrite,
    );
    assert.equal(
      liveTerminalMutationOutcomeUnknownSchema.safeParse({
        ...unknownWrite,
        inputId: undefined,
      }).success,
      false,
    );
    assert.equal(
      liveTerminalMutationOutcomeUnknownSchema.safeParse({
        ...unknownWrite,
        method: "terminal.session.resize",
        operation: "resize",
      }).success,
      false,
    );
    assert.equal(
      liveTerminalReconcileResultSchema.safeParse({
        checkedAt: recordedAt,
        commandId: createReceipt.commandId,
        method: "terminal.mutation.reconcile",
        mutationSequence: 2,
        next: "new-mutation-only",
        operation: "create",
        originalReplay: "forbidden",
        receipt: createReceipt,
        state: "acknowledged",
        terminal,
        terminalGeneration: 1,
        terminalId: terminal.id,
      }).success,
      false,
    );
  });

  test("binds restart receipt, unknown phases, and reconciliation to source and target generations", () => {
    const targetRunning = {
      ...terminal,
      eventHead: "2",
      generation: 2,
      mutationHead: "2",
      revision: "3",
    } as const;
    const restartReceipt = {
      ...policyReceiptBase,
      commandId: "command_restart_01",
      method: "terminal.session.restart",
      mutationSequence: 2,
      nativeAcknowledgement: {
        fact: "generation_started",
        previousCleanup: "known_identity_members_complete",
      },
      operation: "restart",
      receiptId: "receipt_restart_01",
      sourceTerminalGeneration: 1,
      terminalGeneration: 2,
      terminalRevision: "3",
    } as const;
    assert.deepEqual(
      liveTerminalMutationReceiptSchema.parse(restartReceipt),
      restartReceipt,
    );
    assert.equal(
      liveTerminalRestartResultSchema.safeParse({
        method: "terminal.session.restart",
        outcome: "acknowledged",
        receipt: restartReceipt,
        terminal: targetRunning,
      }).success,
      true,
    );
    [
      { ...restartReceipt, sourceTerminalGeneration: undefined },
      { ...restartReceipt, sourceTerminalGeneration: 2 },
      { ...restartReceipt, sourceTerminalGeneration: 3 },
      {
        ...restartReceipt,
        sourceTerminalGeneration: MAX_TERMINAL_GENERATION,
        terminalGeneration: MAX_TERMINAL_GENERATION,
      },
    ].forEach((invalid) => {
      assert.equal(
        liveTerminalMutationReceiptSchema.safeParse(invalid).success,
        false,
      );
    });

    const sourceUnknownTerminal = {
      ...terminal,
      cleanup: {
        reason: "cleanup_deadline",
        semantic: "known_identity_members",
        state: "unknown",
      },
      revision: "3",
      state: "disconnected",
    } as const;
    const targetUnknownTerminal = {
      ...sourceUnknownTerminal,
      cleanup: {
        reason: "native_acknowledgement_lost",
        semantic: "known_identity_members",
        state: "unknown",
      },
      generation: 2,
    } as const;
    const sourceUnknown = {
      capability,
      commandId: restartReceipt.commandId,
      effectPhase: "source-cleanup",
      method: "terminal.session.restart",
      mutationSequence: 2,
      operation: "restart",
      outcome: "outcome_unknown",
      plannedTargetTerminalGeneration: 2,
      reconciliation: "terminal.mutation.reconcile-required",
      replay: "forbidden",
      sourceTerminalGeneration: 1,
      targetAttempt: "not-attempted",
      terminal: sourceUnknownTerminal,
      terminalId: terminal.id,
    } as const;
    const targetUnknown = {
      ...sourceUnknown,
      effectPhase: "target-start",
      targetAttempt: "may-have-been-attempted",
      terminal: targetUnknownTerminal,
    } as const;
    assert.deepEqual(
      liveTerminalMutationOutcomeUnknownSchema.parse(sourceUnknown),
      sourceUnknown,
    );
    assert.deepEqual(
      liveTerminalMutationOutcomeUnknownSchema.parse(targetUnknown),
      targetUnknown,
    );
    [
      { ...sourceUnknown, plannedTargetTerminalGeneration: 1 },
      { ...sourceUnknown, plannedTargetTerminalGeneration: 3 },
      { ...sourceUnknown, targetAttempt: "attempted" },
      { ...sourceUnknown, terminal: targetUnknownTerminal },
      { ...targetUnknown, terminal: sourceUnknownTerminal },
      { ...targetUnknown, targetAttempt: "not-attempted" },
      {
        ...targetUnknown,
        terminal: {
          ...targetUnknownTerminal,
          cleanup: {
            reason: "host_failed",
            semantic: "known_identity_members",
            state: "unknown",
          },
        },
      },
      {
        ...targetUnknown,
        plannedTargetTerminalGeneration: MAX_TERMINAL_GENERATION,
        sourceTerminalGeneration: MAX_TERMINAL_GENERATION,
      },
    ].forEach((invalid) => {
      assert.equal(
        liveTerminalMutationOutcomeUnknownSchema.safeParse(invalid).success,
        false,
      );
    });

    const reconcileParameters = {
      commandId: restartReceipt.commandId,
      mutationSequence: 2,
      operation: "restart",
      plannedTargetTerminalGeneration: 2,
      sourceTerminalGeneration: 1,
      terminalId: terminal.id,
    } as const;
    assert.deepEqual(
      liveTerminalReconcileParametersSchema.parse(reconcileParameters),
      reconcileParameters,
    );
    assert.equal(
      liveTerminalReconcileParametersSchema.safeParse({
        ...reconcileParameters,
        plannedTargetTerminalGeneration: 3,
      }).success,
      false,
    );

    const reconcileBase = {
      checkedAt: recordedAt,
      commandId: restartReceipt.commandId,
      method: "terminal.mutation.reconcile",
      mutationSequence: 2,
      operation: "restart",
      originalReplay: "forbidden",
      plannedTargetTerminalGeneration: 2,
      sourceTerminalGeneration: 1,
      terminalId: terminal.id,
    } as const;
    const sourceStillUnknown = {
      ...reconcileBase,
      effectPhase: "source-cleanup",
      next: "reconcile-again",
      receipt: "unknown",
      state: "still_unknown",
      targetAttempt: "not-attempted",
      terminal: sourceUnknownTerminal,
    } as const;
    const targetStillUnknown = {
      ...reconcileBase,
      effectPhase: "target-start",
      next: "reconcile-again",
      receipt: "unknown",
      state: "still_unknown",
      targetAttempt: "attempted",
      terminal: targetUnknownTerminal,
    } as const;
    const acknowledged = {
      ...reconcileBase,
      effectPhase: "target-start",
      next: "new-mutation-only",
      receipt: restartReceipt,
      state: "acknowledged",
      targetAttempt: "attempted",
      terminal: targetRunning,
    } as const;
    [sourceStillUnknown, targetStillUnknown, acknowledged].forEach((value) => {
      assert.deepEqual(liveTerminalReconcileResultSchema.parse(value), value);
    });
    [
      { ...sourceStillUnknown, terminal: targetUnknownTerminal },
      { ...targetStillUnknown, terminal: sourceUnknownTerminal },
      { ...acknowledged, commandId: "command_cross_wired" },
      {
        ...targetStillUnknown,
        terminal: {
          ...targetUnknownTerminal,
          cleanup: {
            reason: "node_restarted",
            semantic: "known_identity_members",
            state: "unknown",
          },
        },
      },
      {
        ...acknowledged,
        receipt: { ...restartReceipt, sourceTerminalGeneration: 2 },
      },
      { ...acknowledged, plannedTargetTerminalGeneration: 3 },
    ].forEach((invalid) => {
      assert.equal(
        liveTerminalReconcileResultSchema.safeParse(invalid).success,
        false,
      );
    });
  });
});
