import { describe, expect, it } from "vitest";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../../../runtime/errors/index.js";

import {
  asStorageError,
  decodePersistSnapshot,
  eventTypeForPhase,
  IN_FLIGHT_PHASES,
  optionalRuntimeTurnId,
  parseParameters,
  type TurnInterruptPhase,
} from "./contract.js";

const PHASES: readonly TurnInterruptPhase[] = [
  "acknowledged",
  "dispatching",
  "outcome-unknown",
  "prepared",
  "settled",
];

const parameters = {
  commandId: "command_1",
  expectedRevision: "7",
  turnId: "turn_1",
};

describe("the turn interrupt contract", () => {
  it.each(PHASES)("names the %s event after its phase", (phase) => {
    expect(eventTypeForPhase(phase)).toBe(`turn.interrupt.${phase}`);
  });

  it("counts the phases before a settlement as in flight", () => {
    expect([...IN_FLIGHT_PHASES].sort()).toEqual([
      "acknowledged",
      "dispatching",
      "prepared",
    ]);
  });

  it("accepts exact identifiers and a decimal revision", () => {
    expect(parseParameters(parameters)).toEqual(parameters);
  });

  it.each([
    ["an extra field", { ...parameters, all: true }],
    ["a signed revision", { ...parameters, expectedRevision: "-1" }],
    ["a turn identifier with a space", { ...parameters, turnId: "turn 1" }],
    ["no command identifier", { ...parameters, commandId: undefined }],
  ])("refuses parameters with %s as a storage failure", (_name, input) => {
    expect(() => parseParameters(input)).toThrow(
      "The turn interrupt parameters are invalid.",
    );
  });

  it("keeps a runtime error as it is and wraps any other failure", () => {
    const own = makeNodeRuntimeError("storage_conflict", "stale", true);
    expect(asStorageError(own, "ignored")).toBe(own);
    const wrapped = asStorageError(new Error("boom"), "The read failed.");
    expect(wrapped).toBeInstanceOf(NodeRuntimeError);
    expect(wrapped).toMatchObject({
      code: "storage_failed",
      message: "The read failed.",
    });
  });

  it.each([
    ["is none", undefined, {}],
    ["is set", "runtime_1", { runtimeTurnId: "runtime_1" }],
  ])(
    "adds a runtime turn identifier only when there is one: it %s",
    (_name, runtimeTurnId, expected) => {
      expect(optionalRuntimeTurnId(runtimeTurnId)).toEqual(expected);
    },
  );

  it.each([
    ["text that is not JSON", "not json"],
    [
      "a phase it does not know",
      JSON.stringify({ nativeRequired: true, persistPhase: "lost", turn: {} }),
    ],
    [
      "a field it does not expect",
      JSON.stringify({
        extra: 1,
        nativeRequired: true,
        persistPhase: "prepared",
        turn: {},
      }),
    ],
    [
      "a turn that is not a turn",
      JSON.stringify({
        nativeRequired: false,
        persistPhase: "settled",
        turn: { id: 1 },
      }),
    ],
  ])("refuses a stored result with %s", (_name, resultJson) => {
    expect(() => decodePersistSnapshot(resultJson)).toThrow(
      "The persisted turn interrupt result is invalid.",
    );
  });
});
