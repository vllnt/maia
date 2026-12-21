import assert from "node:assert/strict";

import { describe, test } from "vitest";

import {
  terminalChunkSchema,
  terminalCreateResultSchema,
  terminalEventSchema,
  terminalSchema,
} from "../../index.js";
import {
  capability,
  createReceipt,
  outputChunk,
  outputEvent,
  recordedAt,
  terminal,
  withKnownMembers,
} from "../testing/running-terminal.js";

describe("live terminal contract", () => {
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
});
