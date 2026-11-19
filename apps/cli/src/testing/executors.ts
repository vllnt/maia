import { EXECUTOR_IDS } from "@maiaos/sdk";

const at = "2026-11-19T10:00:00.000Z";
const nil = JSON.parse("null") as null;

/** The path a vendor account's config root holds; no CLI output may carry it. */
export const ACCOUNT_ROOT = "/example/accounts";

/** A vendor account as the Node lists it. */
const account = (
  connectionId: string,
  overrides: Readonly<Record<string, unknown>>,
) => ({
  configRoot: { kind: "maia-managed", path: `${ACCOUNT_ROOT}/${connectionId}` },
  connectionId,
  createdAt: at,
  executor: EXECUTOR_IDS.codex,
  limitedUntil: nil,
  maxConcurrentSessions: 2,
  name: connectionId.replace("connection_", "account-"),
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: at,
  ...overrides,
});

export const FIRST_ACCOUNT = "connection_a";
export const SECOND_ACCOUNT = "connection_b";

/**
 * What a Node with two executors reports: two accounts of one, the first
 * signed in with a usage reading and the second signed out, and a second
 * executor that no account runs on yet.
 */
export const EXECUTORS_REPORT = [
  {
    capabilities: ["contextHandoff", "fork", "turnStart"],
    connections: [
      {
        connection: account(FIRST_ACCOUNT, {
          usage: {
            checkedAt: at,
            windows: [
              {
                id: "five_hour",
                kind: "session",
                resetsAt: "2026-11-19T15:00:00.000Z",
                usedPercent: 42,
              },
            ],
          },
        }),
        login: "signed-in",
        models: [],
      },
      {
        connection: account(SECOND_ACCOUNT, {
          state: "disabled",
          usage: {
            checkedAt: at,
            unavailable: { message: "Signed out.", reason: "signed_out" },
            windows: [],
          },
        }),
        login: "signed-out",
        models: [],
      },
    ],
    executor: EXECUTOR_IDS.codex,
  },
  {
    capabilities: ["fork"],
    connections: [],
    executor: EXECUTOR_IDS.claudeCode,
  },
] as const;
