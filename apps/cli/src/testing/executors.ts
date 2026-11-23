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
export const STALE_ACCOUNT = "connection_c";
export const UNREAD_ACCOUNT = "connection_d";

const fiveHours = (usedPercent: number) => ({
  id: "five_hour",
  kind: "session",
  resetsAt: "2026-11-19T15:00:00.000Z",
  usedPercent,
});

const ONE_HOUR_MS = 3_600_000;

/** A reading of the five hour window taken `agoMs` before `now`. */
const reading = (now: number, agoMs: number, usedPercent: number) => ({
  checkedAt: new Date(now - agoMs).toISOString(),
  windows: [fiveHours(usedPercent)],
});

/** The probe of an account with no session: no windows, and the reason. */
const signedOutReading = (now: number) => ({
  checkedAt: new Date(now).toISOString(),
  unavailable: { message: "Signed out.", reason: "signed_out" },
  windows: [],
});

/** An account as the Node lists it, with its sign-in state and no models. */
const listed = (connection: ReturnType<typeof account>, login: string) => ({
  connection,
  login,
  models: [],
});

/**
 * The four accounts of one executor, as the Node reports them at `now`
 * (epoch milliseconds):
 *
 * - the first has a reading from this moment: `live`;
 * - the second has no session, so the probe gave no reading: `unknown`;
 * - the third has a reading an hour old: `stale`;
 * - the fourth has no usage at all: `unknown`.
 */
const codexAccounts = (now: number) => [
  listed(account(FIRST_ACCOUNT, { usage: reading(now, 0, 42) }), "signed-in"),
  listed(
    account(SECOND_ACCOUNT, {
      state: "disabled",
      usage: signedOutReading(now),
    }),
    "signed-out",
  ),
  listed(
    account(STALE_ACCOUNT, { usage: reading(now, ONE_HOUR_MS, 80) }),
    "signed-in",
  ),
  listed(account(UNREAD_ACCOUNT, {}), "unknown"),
];

/** What a Node with two executors reports at `now`: four accounts on one, none on the other. */
export const executorsReport = (now: number) =>
  [
    {
      capabilities: ["contextHandoff", "fork", "turnStart"],
      connections: codexAccounts(now),
      executor: EXECUTOR_IDS.codex,
    },
    {
      capabilities: ["fork"],
      connections: [],
      executor: EXECUTOR_IDS.claudeCode,
    },
  ] as const;
