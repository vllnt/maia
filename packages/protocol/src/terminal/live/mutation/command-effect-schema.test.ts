import assert from "node:assert/strict";

import { describe, test } from "vitest";

import {
  terminalCreateParametersSchema,
  terminalCreateResultSchema,
} from "../../index.js";
import {
  MAX_TERMINAL_PROGRAM_ARGUMENT_BYTES,
  MAX_TERMINAL_PROGRAM_ARGUMENTS,
  TERMINAL_PROGRAM_NOT_ADMITTED_ERROR_CODE,
} from "../session/index.js";
import { createReceipt, terminal } from "../testing/running-terminal.js";

describe("live terminal contract", () => {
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
});
