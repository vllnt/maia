import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { LiveTerminalRuntimeService } from "../live/index.js";

import {
  type ActivatedLiveTerminalRequest,
  executeLiveTerminalRequest,
} from "./live-requests.js";

type RoutedCall = {
  readonly operation: string;
  readonly parameters: unknown;
};

// Each runtime operation records its exact input and fails with its own name.
// The failure identifies the single live runtime capability a request reached.
const makeRecordingRuntime = (calls: RoutedCall[]) => {
  const route = (operation: string) => (parameters: unknown) => {
    calls.push({ operation, parameters });
    return Effect.fail(makeNodeRuntimeError("internal_error", operation));
  };
  const runtime: LiveTerminalRuntimeService = {
    acquireController: route("acquireController"),
    close: route("close"),
    create: route("create"),
    failure: Effect.fail(makeNodeRuntimeError("internal_error", "failure")),
    read: route("read"),
    releaseController: route("releaseController"),
    requestController: route("requestController"),
    resize: route("resize"),
    screen: route("screen"),
    showControllerRequest: route("showControllerRequest"),
    signal: route("signal"),
    wait: route("wait"),
    write: route("write"),
  };
  return runtime;
};

const terminalId = "terminal_01";
const fence = {
  commandId: "command_fenced",
  controller: {
    epoch: "1",
    expiresAt: "2026-08-11T18:00:30.000Z",
    id: "lease_01",
    revision: "1",
    terminalGeneration: 1,
    terminalId,
  },
  expectedTerminalRevision: "2",
  terminalId,
};

const routes: readonly (readonly [
  ActivatedLiveTerminalRequest,
  keyof LiveTerminalRuntimeService,
])[] = [
  [
    {
      method: "terminal.create",
      parameters: {
        columns: 80,
        commandId: "command_create",
        expectedRevision: "0",
        mode: "interactive",
        rows: 24,
        workspaceId: "workspace_01",
      },
    },
    "create",
  ],
  [
    {
      method: "terminal.controller.request",
      parameters: {
        commandId: "command_request",
        requestedLeaseDurationMs: 30_000,
        terminalGeneration: 1,
        terminalId,
      },
    },
    "requestController",
  ],
  [
    {
      method: "terminal.controller.request.show",
      parameters: {
        controllerRequestId: "controller_request_01",
        terminalGeneration: 1,
        terminalId,
      },
    },
    "showControllerRequest",
  ],
  [
    {
      method: "terminal.controller.acquire",
      parameters: {
        commandId: "command_acquire",
        controllerRequestId: "controller_request_01",
        expectedTerminalRevision: "1",
        terminalGeneration: 1,
        terminalId,
      },
    },
    "acquireController",
  ],
  [
    { method: "terminal.controller.release", parameters: fence },
    "releaseController",
  ],
  [
    {
      method: "terminal.input.write",
      parameters: {
        ...fence,
        bytesBase64: "bHMK",
        inputId: "input_01",
        inputSequence: 1,
      },
    },
    "write",
  ],
  [
    {
      method: "terminal.session.resize",
      parameters: { ...fence, columns: 100, rows: 40 },
    },
    "resize",
  ],
  [
    {
      method: "terminal.session.signal",
      parameters: { ...fence, signal: "interrupt" },
    },
    "signal",
  ],
  [{ method: "terminal.session.close", parameters: fence }, "close"],
];

it.effect(
  "routes every activated live request to exactly one runtime operation with its parameters",
  () =>
    Effect.forEach(
      routes,
      ([request, operation]) =>
        Effect.gen(function* () {
          const calls: RoutedCall[] = [];
          const failure = yield* Effect.flip(
            executeLiveTerminalRequest(makeRecordingRuntime(calls), request),
          );
          expect(failure.message).toBe(operation);
          expect(calls).toEqual([
            { operation, parameters: request.parameters },
          ]);
          expect(calls[0]?.parameters).toBe(request.parameters);
        }),
      { discard: true },
    ),
);
