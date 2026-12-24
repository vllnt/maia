import { it } from "@effect/vitest";
import { expect } from "vitest";

import { nullValue } from "./contract.js";
import { decodeStoredConnection, servedExecutor } from "./records.js";

const row = {
  configRootKind: "maia-managed",
  configRootPath: "/private/maia/state/accounts/connection_1",
  connectionId: "connection_1",
  createdAt: "1970-01-01T00:00:00.000Z",
  endpointHost: nullValue,
  executor: "codex-cli",
  gatewayBaseUrl: nullValue,
  gatewayKeyEnv: nullValue,
  limitedUntil: nullValue,
  maxConcurrentSessions: 2,
  name: "codex-acme",
  revision: 1,
  sequence: 7,
  state: "enabled",
  updatedAt: "1970-01-01T00:00:00.000Z",
  usageJson: nullValue,
};
const gatewayRow = {
  ...row,
  executor: "claude-code",
  gatewayBaseUrl: "https://ai-gateway.vercel.sh",
};

it("decodes a stored row into its Connection and creation sequence", () => {
  expect(decodeStoredConnection(row)).toMatchObject({
    connection: {
      configRoot: { kind: "maia-managed", path: row.configRootPath },
      connectionId: "connection_1",
      executor: "codex-cli",
      revision: "1",
      state: "enabled",
    },
    sequence: 7,
  });
});

it("marks a gateway row by its base URL, whatever executor it stores", () => {
  expect(decodeStoredConnection(gatewayRow).connection).toMatchObject({
    executor: "gateway",
    gateway: { baseUrl: "https://ai-gateway.vercel.sh" },
  });
});

it("reports a row it cannot decode as corrupt storage", () => {
  expect(() => decodeStoredConnection({ ...row, state: "paused" })).toThrow(
    "A stored connection record is invalid.",
  );
});

it("serves a vendor account's own executor and refuses another", () => {
  const { connection } = decodeStoredConnection(row);
  expect(servedExecutor(connection, {})).toBe("codex-cli");
  expect(servedExecutor(connection, { executor: "codex-cli" })).toBe(
    "codex-cli",
  );
  expect(() => servedExecutor(connection, { executor: "claude-code" })).toThrow(
    "The connection is a codex-cli account, not claude-code.",
  );
});

it("makes a gateway name the executor it serves", () => {
  const { connection } = decodeStoredConnection(gatewayRow);
  expect(servedExecutor(connection, { executor: "codex-cli" })).toBe(
    "codex-cli",
  );
  expect(() => servedExecutor(connection, {})).toThrow(
    "A gateway connection serves any executor",
  );
});
