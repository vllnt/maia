import {
  type ConnectionUsageShowResult,
  EXECUTOR_IDS,
  sessionEffortLevels,
} from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import { snapshotOf, usageResult } from "../../testing/usage-fixtures";

import {
  GATEWAY_EXECUTOR,
  gatewaysOf,
  listsModels,
  pickerOptionsOf,
} from "./models";

/** An account of `executor` as `connection.usage.show` answers it. */
const accountOf = (
  name: string,
  executor: ConnectionUsageShowResult["connection"]["executor"],
): ConnectionUsageShowResult => {
  const result = usageResult(name, snapshotOf([]));
  return { ...result, connection: { ...result.connection, executor } };
};

describe("which accounts list models", () => {
  it("reads every enabled gateway, Claude Code and Codex account in the picker, and the gateways alone in the snapshot", () => {
    const accounts = [
      accountOf("gw", GATEWAY_EXECUTOR),
      accountOf("cx", EXECUTOR_IDS.codex),
      accountOf("cc", EXECUTOR_IDS.claudeCode),
    ];
    const disabled = accountOf("off", EXECUTOR_IDS.codex);
    expect(
      [
        ...accounts,
        {
          ...disabled,
          connection: { ...disabled.connection, state: "disabled" },
        },
      ].map(({ connection }) => listsModels(connection)),
    ).toEqual([true, true, true, false]);
    expect(gatewaysOf(accounts)).toEqual(["connection_gw"]);
    expect(gatewaysOf()).toEqual([]);
  });
});

describe("pickerOptionsOf", () => {
  it("offers nothing while the Node lists no account", () => {
    expect(pickerOptionsOf([])).toBeUndefined();
    expect(pickerOptionsOf()).toBeUndefined();
    expect(pickerOptionsOf([], new Map(), ["echo"])).toBeUndefined();
  });

  it("offers the MCP servers the Node registered, and no section without one", () => {
    const accounts = [accountOf("cx", EXECUTOR_IDS.codex)];
    expect(pickerOptionsOf(accounts, new Map(), ["echo"])?.mcpServers).toEqual([
      "echo",
    ]);
    expect(pickerOptionsOf(accounts)).not.toHaveProperty("mcpServers");
  });

  it("offers each executor an account runs on once, with the protocol's efforts and the listed models", () => {
    const options = pickerOptionsOf(
      [
        accountOf("cx", EXECUTOR_IDS.codex),
        accountOf("a", GATEWAY_EXECUTOR),
        accountOf("b", GATEWAY_EXECUTOR),
      ],
      new Map([
        ["connection_a", ["m-1", "m-2"]],
        ["connection_b", ["m-2", "m-3"]],
      ]),
    );
    expect(options?.executors).toEqual([
      {
        anyModel: true,
        efforts: sessionEffortLevels(EXECUTOR_IDS.codex),
        glyph: "beta",
        id: EXECUTOR_IDS.codex,
        label: "Codex CLI",
        models: [],
      },
      {
        efforts: [],
        glyph: "gamma",
        id: GATEWAY_EXECUTOR,
        label: "AI gateway",
        models: ["m-1", "m-2", "m-3"],
      },
    ]);
  });
});
