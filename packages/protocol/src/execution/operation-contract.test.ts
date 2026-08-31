import { Buffer } from "node:buffer";

import { describe, expect, it } from "vitest";

import {
  EXECUTION_SCHEMA_VERSION,
  executionCommandOperationSchema,
  executionCommandRunParametersSchema,
  executionCommandRunResultSchema,
  MAX_EXECUTION_COMMAND_ARGUMENTS,
  MAX_EXECUTION_COMMAND_OUTPUT_BYTES,
} from "./operation-contract.js";

const nullValue: null = JSON.parse("null");

const operation = {
  cleanup: "clean",
  commandId: "command_execution_run",
  exit: { code: 0, signal: nullValue },
  id: "operation_execution_run",
  instanceId: "exec_01",
  instanceRevision: "2",
  revision: "3",
  schemaVersion: EXECUTION_SCHEMA_VERSION,
  state: "succeeded",
  stderrBase64: "",
  stdoutBase64: Buffer.from("ok\n", "utf8").toString("base64"),
} as const;

const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: operation.instanceRevision,
  commandId: operation.commandId,
  createdAt: "2026-08-20T00:00:00.000Z",
  eventCursor: "1",
  method: "execution.command.run",
  receiptId: "receipt_execution_run",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: operation.instanceId, type: "execution_instance" },
  updatedAt: "2026-08-20T00:00:00.000Z",
} as const;

describe("execution command operation contract", () => {
  it("bounds executable and argument input without accepting environment", () => {
    const valid = {
      argv: ["fixture.mjs", "value"],
      commandId: operation.commandId,
      executable: "/usr/bin/node",
      expectedRevision: "1",
      instanceId: operation.instanceId,
    };
    expect(executionCommandRunParametersSchema.safeParse(valid).success).toBe(
      true,
    );
    expect(
      executionCommandRunParametersSchema.safeParse({
        ...valid,
        argv: Array.from(
          { length: MAX_EXECUTION_COMMAND_ARGUMENTS + 1 },
          () => "x",
        ),
      }).success,
    ).toBe(false);
    expect(
      executionCommandRunParametersSchema.safeParse({
        ...valid,
        environment: { token: "secret" },
      }).success,
    ).toBe(false);
    expect(
      executionCommandRunParametersSchema.safeParse({
        ...valid,
        executable: "relative-tool",
      }).success,
    ).toBe(false);
    expect(
      executionCommandRunParametersSchema.safeParse({
        ...valid,
        argv: ["unsafe\0argument"],
      }).success,
    ).toBe(false);
  });

  it("locks lifecycle-specific cleanup, output, and exit fields", () => {
    expect(executionCommandOperationSchema.safeParse(operation).success).toBe(
      true,
    );
    expect(
      executionCommandOperationSchema.safeParse({
        ...operation,
        cleanup: "pending",
      }).success,
    ).toBe(false);
    expect(
      executionCommandOperationSchema.safeParse({
        ...operation,
        stdoutBase64: Buffer.alloc(
          MAX_EXECUTION_COMMAND_OUTPUT_BYTES + 1,
        ).toString("base64"),
      }).success,
    ).toBe(false);
    expect(
      executionCommandOperationSchema.safeParse({
        cleanup: "unknown",
        commandId: operation.commandId,
        id: operation.id,
        instanceId: operation.instanceId,
        instanceRevision: operation.instanceRevision,
        revision: "2",
        schemaVersion: EXECUTION_SCHEMA_VERSION,
        state: "outcome_unknown",
      }).success,
    ).toBe(true);
  });

  it("requires an exact operation receipt projection", () => {
    const result = {
      delivery: "new",
      method: "execution.command.run",
      operation,
      receipt,
    } as const;
    expect(executionCommandRunResultSchema.safeParse(result).success).toBe(
      true,
    );
    [
      { ...result, receipt: { ...receipt, actorId: "actor_other" } },
      {
        ...result,
        receipt: { ...receipt, aggregateRevision: "3" },
      },
      {
        ...result,
        receipt: {
          ...receipt,
          target: { id: "exec_other", type: "execution_instance" },
        },
      },
      {
        ...result,
        operation: { ...operation, commandId: "command_other" },
      },
    ].forEach((value) => {
      expect(executionCommandRunResultSchema.safeParse(value).success).toBe(
        false,
      );
    });
  });
});
