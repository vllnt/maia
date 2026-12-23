import type { Duration, Effect } from "effect";

import type { Connection } from "../../connection";
import {
  failedWith,
  type Sent,
  sessionRecord,
  succeeded,
} from "../../testing/fake-page";
import { connectionRecord, gatewayRecord } from "../../testing/usage-fixtures";
import {
  makeReadCache,
  readSettings,
  readSnapshot,
  readTranscript,
} from "../assemble";
import { readChangedFiles } from "../chat";
import { makePickerSource } from "../picker";
import { readRequests } from "../requests";
import {
  makeReadingSessions,
  readRowPullRequests,
  readSessionReview,
} from "../review";

export const NODE_SLOTS = 9;

const WORKTREE = {
  baseRef: "main",
  baseRevision: "a".repeat(40),
  branch: "maia/one",
  setup: "none",
  state: "active",
} as const;
const EXECUTOR = { connectionId: "connection_codex", kind: "codex-cli" };

export const homeSessions = [
  sessionRecord("session_open", {
    executor: EXECUTOR,
    latestTurnId: "turn_open",
    projectId: "project_one",
    worktree: WORKTREE,
  }),
  sessionRecord("session_reading", {
    executor: EXECUTOR,
    latestTurnId: "turn_reading",
    projectId: "project_one",
  }),
  ...["a", "b", "c"].map((id) =>
    sessionRecord(`session_${id}`, { projectId: "project_one" }),
  ),
];

export const loadSessions = Array.from({ length: 106 }, (_, index) =>
  sessionRecord(`session_load_${String(index)}`, {
    projectId: "project_load",
    ...(index % 2 === 0 ? { executor: EXECUTOR, worktree: WORKTREE } : {}),
  }),
);

const HISTORY_LENGTH = 1234;

export type Body = {
  readonly method: string;
  readonly parameters: Record<string, unknown>;
};

const recordOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null
    ? Object.fromEntries(Object.entries(value))
    : {};

export const bodyOf = (sent: Sent): Body => {
  const payload: unknown = Reflect.get(
    new Object(JSON.parse(sent.body)),
    "payload",
  );
  return {
    method: String(Reflect.get(new Object(payload), "method")),
    parameters: recordOf(Reflect.get(new Object(payload), "parameters")),
  };
};

export const notFound = (sent: Sent) =>
  failedWith(sent, { code: "resource_not_found", message: "Not here." }, 404);

export const preconditionRefused = (sent: Sent, message: string) =>
  failedWith(sent, { code: "configuration_invalid", message }, 500);

export const historyPage = (sent: Sent, parameters: Body["parameters"]) => {
  const offset = Number(parameters.offset ?? 0);
  const limit = Number(parameters.limit);
  const end = Math.min(HISTORY_LENGTH, offset + limit);
  return succeeded(sent, {
    executor: "codex-cli",
    messages: Array.from({ length: Math.max(0, end - offset) }, (_, at) => ({
      index: offset + at,
      role: "assistant",
      text: `Message ${String(offset + at)}`,
      truncated: false,
    })),
    method: "session.history.read",
    nativeId: "native_open",
    ...(end < HISTORY_LENGTH ? { nextOffset: end } : {}),
    offset,
  });
};

export const CONNECTIONS = [
  connectionRecord("connection_claude", "claude"),
  connectionRecord("connection_codex", "codex", { executor: "codex-cli" }),
  gatewayRecord("connection_gateway", "gateway"),
];

export const WORKTREES = new Set(
  [...homeSessions, ...loadSessions]
    .filter((session) => "worktree" in session)
    .map(({ id }) => id),
);

/** One live source a page mounts: its read and the wait after each answer. */
export type Source = {
  readonly every?: Duration.Input;
  readonly read: Effect.Effect<unknown, unknown, Connection>;
};

/** A put that keeps nothing: the harness counts requests, not what a view shows. */
export const dropped = (): undefined => undefined;

/** The sources every signed-in page mounts: the snapshot (10 s) and the picker's offer (60 s). */
const everyPage = (): readonly Source[] => [
  { every: "10 seconds", read: readSnapshot(makeReadCache()) },
  makePickerSource(),
];

const WAITING = ["approval_one", "approval_two", "approval_three"];

export const PAGES = {
  ["Inbox"]: (): readonly Source[] => [
    ...everyPage(),
    { every: "5 seconds", read: readRequests(WAITING) },
  ],
  ["Load Project (106 Sessions)"]: (): readonly Source[] => [
    ...everyPage(),
    {
      every: "30 seconds",
      read: readRowPullRequests(
        loadSessions
          .slice(0, 100)
          .filter(({ id }) => WORKTREES.has(id))
          .map(({ id }) => id),
      ),
    },
  ],
  ["Session"]: (): readonly Source[] => {
    const cache = makeReadCache();
    return [
      { every: "10 seconds", read: readSnapshot(cache) },
      makePickerSource(),
      {
        every: "3 seconds",
        read: readTranscript("session_open", true, cache.histories),
      },
      {
        every: "10 seconds",
        read: readChangedFiles(["session_open"], makeReadingSessions()),
      },
      {
        every: "10 seconds",
        read: readSessionReview("session_open", makeReadingSessions()),
      },
    ];
  },
  ["Session without a worktree"]: (): readonly Source[] => [
    ...everyPage(),
    {
      every: "10 seconds",
      read: readChangedFiles(["session_reading"], makeReadingSessions()),
    },
    {
      every: "10 seconds",
      read: readSessionReview("session_reading", makeReadingSessions()),
    },
  ],
  ["Settings"]: (): readonly Source[] => [
    ...everyPage(),
    { every: "30 seconds", read: readSettings },
  ],
  ["Workspace home"]: everyPage,
} as const;

/**
 * The most requests a page may send the Node in a minute while it shows (the
 * page budget): what the page sends on 27 Nov with about 10 % headroom.
 * The snapshot's fan-out makes up most of it (one read per Project per list,
 * every 10 s, the Routines' too since each Project's count is exact) until
 * the Node pushes changes (G01); Load Project adds one `pr.status` per row
 * with a branch, every 30 s (150 of its 259; latency-gaps L3). On 6 Dec the
 * snapshot's MCP server list (`mcp.servers.list`) added one read a pass,
 * 6 a minute, to every page's budget. On 7 Dec the transcript's approval
 * history (`approval.list`, read with each transcript read) added about 10
 * a minute to a Session page's.
 */
export const BUDGET_PER_MINUTE: Readonly<Record<keyof typeof PAGES, number>> = {
  ["Inbox"]: 171,
  ["Load Project (106 Sessions)"]: 291,
  ["Session"]: 232,
  ["Session without a worktree"]: 136,
  ["Settings"]: 151,
  ["Workspace home"]: 131,
};

export const pageNames = Object.keys(PAGES) as (keyof typeof PAGES)[];
