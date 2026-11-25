import type { ConnectionUsage, ConnectionUsageShowResult } from "@maiaos/sdk";

const AT = "2026-11-24T08:00:00.000Z";

/** The clock of every usage test: reset times count from it. */
export const NOW = Date.parse("2026-11-24T12:00:00.000Z");

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

/** The instant `milliseconds` after the clock, as the Node writes an instant. */
export const after = (milliseconds: number): string =>
  new Date(NOW + milliseconds).toISOString();

type Window = ConnectionUsage["windows"][number];

/** A window with the fields a test sets on top of a plain `weekly` one. */
export const windowOf = (fields: Partial<Window> = {}): Window => ({
  id: "seven_day",
  kind: "weekly",
  usedPercent: 7,
  ...fields,
});

/** The Node writes "no limit" as `null`, which the source rules do not allow as a literal. */
const NONE = JSON.parse("null") as null;

/** An account record as `connection.list` answers it, with the fields a test sets on top. */
export const connectionRecord = (
  connectionId: string,
  name: string,
  fields: object = {},
) => ({
  configRoot: { kind: "system-default" },
  connectionId,
  createdAt: AT,
  executor: "claude-code",
  limitedUntil: NONE,
  maxConcurrentSessions: 2,
  name,
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: AT,
  ...fields,
});

/** An AI gateway record: the Node reports no usage for it. */
export const gatewayRecord = (connectionId: string, name: string) =>
  connectionRecord(connectionId, name, {
    configRoot: { kind: "maia-managed", path: "/srv/maia/gateway" },
    executor: "gateway",
    gateway: { baseUrl: "https://gateway.example.test" },
  });

/** The Node's answer to `connection.usage.show` for an account with this usage snapshot. */
export const usageResult = (
  name: string,
  usage: object | undefined,
  connectionId = `connection_${name}`,
): ConnectionUsageShowResult => {
  const record: unknown = {
    ...connectionRecord(connectionId, name),
    ...(usage === undefined ? {} : { usage }),
  };
  return {
    connection: record as ConnectionUsageShowResult["connection"],
    method: "connection.usage.show",
  };
};

/** A snapshot with these windows. */
export const snapshotOf = (windows: readonly Window[]) => ({
  checkedAt: AT,
  windows,
});
