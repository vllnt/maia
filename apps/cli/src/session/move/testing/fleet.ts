import type { SessionCreationInput } from "@maiaos/sdk";

import type { CreateSessionInput } from "../../index.js";

import { at, type Options, sourceId, turnId, worktree } from "./records.js";

/** The options with their defaults filled in. */
type Settings = Options &
  Required<
    Pick<
      Options,
      | "archivedSource"
      | "coding"
      | "committed"
      | "createFails"
      | "dirty"
      | "holder"
      | "paired"
      | "startFails"
      | "unreachable"
    >
  >;

/** What one world remembers: the requests each Node got, and what it holds now. */
export type Fleet = Settings & {
  readonly archived: Set<string>;
  archiveFailures: number;
  readonly calls: string[];
  readonly created: Map<string, string>;
  readonly creates: CreateSessionInput[];
  killAt: Options["kill"];
  /** The Sessions that may run a turn, as `<node> <id>`: the source until its archive commits. */
  readonly live: Set<string>;
  readonly notes: Map<string, { body: string; id: string }>;
  peak: number;
  readonly planned: SessionCreationInput[];
  readonly prompts: string[];
  readonly recorded: { projectId: string }[];
  readonly session: Readonly<Record<string, unknown>>;
  startFailures: number;
};

export type ArchiveInput = { commandId?: string; sessionId: string };

const settingsOf = ({
  archivedSource = false,
  coding = false,
  committed = false,
  createFails = false,
  dirty = false,
  holder = "local",
  paired = {},
  startFails = false,
  unreachable = false,
  ...rest
}: Options): Settings => ({
  ...rest,
  archivedSource,
  coding,
  committed,
  createFails,
  dirty,
  holder,
  paired,
  startFails,
  unreachable,
});

const sessionOf = ({
  archivedSource,
  inFlight,
  sourceState,
  turnText,
}: Settings) => ({
  createdAt: at,
  executor: { connectionId: "connection_01", kind: "codex-cli" },
  id: sourceId,
  projectId: "project_01",
  revision: "7",
  schemaVersion: 4,
  state: "idle",
  updatedAt: at,
  workspaceId: "workspace_01",
  workspaceRevision: "1",
  ...(sourceState === undefined ? {} : { state: sourceState }),
  ...(archivedSource
    ? { state: "stopped", worktree: worktree("archived") }
    : {}),
  ...(turnText === undefined && inFlight === undefined
    ? {}
    : {
        latestTurnId: turnId,
        latestTurnState: inFlight ?? "completed",
      }),
});

export const fleetOf = (options: Options): Fleet => {
  const settings = settingsOf(options);
  const live = new Set<string>(
    settings.archivedSource ? [] : [`${settings.holder} ${sourceId}`],
  );
  return {
    ...settings,
    archived: new Set<string>(),
    archiveFailures: settings.archive === undefined ? 0 : 1,
    calls: [],
    created: new Map<string, string>(),
    creates: [],
    killAt: settings.kill,
    live,
    notes: new Map<string, { body: string; id: string }>(),
    peak: live.size,
    planned: [],
    prompts: [],
    recorded: [],
    session: sessionOf(settings),
    startFailures: settings.startFails ? 1 : 0,
  };
};

export const goLive = (fleet: Fleet, name: string, sessionId: string) => {
  fleet.live.add(`${name} ${sessionId}`);
  fleet.peak = Math.max(fleet.peak, fleet.live.size);
};

export const retire = (fleet: Fleet, name: string, input: ArchiveInput) => {
  fleet.archived.add(input.commandId ?? "");
  fleet.live.delete(`${name} ${input.sessionId}`);
};

/** What the holder reports now: a coding Session's worktree retires with its archive. */
export const sourceNow = (fleet: Fleet) => {
  if (!fleet.coding) return fleet.session;
  return fleet.archived.size > 0
    ? {
        ...fleet.session,
        revision: "8",
        state: "stopped",
        worktree: worktree("archived"),
      }
    : { ...fleet.session, worktree: worktree("active") };
};

export const sessionIdFor = (fleet: Fleet, key: string) => {
  const sessionId =
    fleet.created.get(key) ??
    `session_${"0".repeat(31)}${String(fleet.created.size + 1)}`;
  fleet.created.set(key, sessionId);
  return sessionId;
};
