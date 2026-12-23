import { describe, expect, it } from "vitest";

import { EXECUTOR_CAPABILITIES, EXECUTOR_IDS } from "../../executor/index.js";
import { MAIA_FEATURE_OPERATIONS } from "../../feature/index.js";
import { localNodeRequestPayloadSchema } from "../../local-node/index.js";

import {
  connectionExecutorsListParametersSchema as listParameters,
  connectionExecutorsListResultSchema as listResult,
  connectionExecutorsShowParametersSchema as showParameters,
  connectionExecutorsShowResultSchema as showResult,
} from "./contract.js";

const nil: null = JSON.parse("null");
const at = "2026-10-03T12:00:00.000Z";
const account = (name: string, id: string) =>
  ({
    configRoot: { kind: "maia-managed", path: `/srv/maia/accounts/${id}` },
    connectionId: id,
    createdAt: at,
    executor: EXECUTOR_IDS.codex,
    limitedUntil: nil,
    maxConcurrentSessions: 4,
    name,
    revision: "1",
    schemaVersion: "maia.connection/v1",
    state: "enabled",
    updatedAt: at,
  }) as const;
const entry = {
  capabilities: ["fork", "turnStart"],
  connections: [
    {
      connection: account("team-a", "connection_01"),
      login: "signed-in",
      models: [],
    },
    {
      connection: {
        ...account("team-b", "connection_02"),
        usage: {
          checkedAt: at,
          unavailable: { reason: "signed_out" },
          windows: [],
        },
      },
      login: "signed-out",
      models: [],
    },
  ],
  executor: EXECUTOR_IDS.codex,
} as const;

describe("connection executors reads", () => {
  it("takes no required parameter to list and one well-formed executor id to show", () => {
    expect(listParameters.safeParse({}).success).toBe(true);
    expect(showParameters.parse({ executor: EXECUTOR_IDS.codex })).toEqual({
      executor: EXECUTOR_IDS.codex,
    });
    [{}, { executor: "" }, { executor: "Codex" }, { executor: "a b" }].forEach(
      (invalid) => {
        expect(showParameters.safeParse(invalid).success).toBe(false);
      },
    );
  });

  it("takes an optional refresh flag on both reads and nothing else", () => {
    expect(listParameters.parse({ refresh: true })).toEqual({ refresh: true });
    expect(
      showParameters.parse({ executor: EXECUTOR_IDS.codex, refresh: false }),
    ).toEqual({ executor: EXECUTOR_IDS.codex, refresh: false });
    [{ refresh: "yes" }, { refresh: 1 }, { refreshed: true }].forEach(
      (invalid) => {
        expect(listParameters.safeParse(invalid).success).toBe(false);
        expect(
          showParameters.safeParse({
            executor: EXECUTOR_IDS.codex,
            ...invalid,
          }).success,
        ).toBe(false);
      },
    );
  });

  it("reports two connections of one executor with login state and models", () => {
    const result = { executors: [entry], method: "connection.executors.list" };
    expect(listResult.parse(result)).toEqual(result);
    const shown = { executor: entry, method: "connection.executors.show" };
    expect(showResult.parse(shown)).toEqual(shown);
  });

  it("names only declared capabilities and known login states", () => {
    expect(EXECUTOR_CAPABILITIES).toHaveLength(13);
    const invalid = [
      { ...entry, capabilities: ["teleport"] },
      {
        ...entry,
        connections: [{ ...entry.connections[0], login: "maybe" }],
      },
      { ...entry, extra: true },
    ];
    invalid.forEach((value) => {
      expect(
        showResult.safeParse({
          executor: value,
          method: "connection.executors.show",
        }).success,
      ).toBe(false);
    });
  });

  it("routes both methods as CLI-only reads", () => {
    expect(
      localNodeRequestPayloadSchema.parse({
        method: "connection.executors.list",
        parameters: {},
      }).method,
    ).toBe("connection.executors.list");
    ["connection.executors.list", "connection.executors.show"].forEach(
      (method) => {
        const operation = MAIA_FEATURE_OPERATIONS.find(
          (candidate) => candidate.method === method,
        );
        expect([
          operation?.policy.risk,
          operation?.projections.cli,
          operation?.projections.coordinator,
        ]).toEqual(["read", true, false]);
      },
    );
  });
});
