import assert from "node:assert/strict";

import { describe, test } from "vitest";

import { terminalSchema } from "../../index.js";
import {
  liveTerminalControllerRequestParametersSchema,
  liveTerminalControllerRequestResultSchema,
  liveTerminalControllerRequestShowParametersSchema,
  liveTerminalControllerRequestShowResultSchema,
  liveTerminalWriteParametersSchema,
} from "../index.js";
import {
  MAX_TERMINAL_CONTROLLER_REQUESTS_PER_TERMINAL,
  MAX_TERMINAL_GENERATION,
} from "../session/index.js";
import {
  capability,
  policyReceiptBase,
  recordedAt,
  terminal,
} from "../testing/running-terminal.js";

describe("live terminal contract", () => {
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
});
