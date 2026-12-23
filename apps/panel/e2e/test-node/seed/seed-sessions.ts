import type { LocalNodeClient, Session, SessionEvent, Turn } from "@maiaos/sdk";

import type { AreaSeed } from "./areas.js";

/**
 * The Sessions, Agents, steer and goal area's seed: it runs after the base
 * seed. The test Node cannot start a Session (it has no qualified host for a
 * process), so it holds none and seeds nothing. A spec for a Session answers
 * the Session's methods at the relay (`overrideMethod`) with the records below.
 * The SDK's types describe them, so a drift from the protocol fails the build.
 */
export const seed: AreaSeed = () => Promise.resolve();

const AT = "2026-11-23T08:00:00.000Z";

/** The Project and Workspace a faked Session belongs to: the test Node's real ones. */
export type SessionPlace = {
  readonly projectId: string;
  readonly workspaceId: string;
};

/**
 * The named Project of the test Node and the Workspace the Node made for it:
 * the place a faked Session names, so its IDs are real ones.
 */
export const sessionPlaceOf = async (
  client: LocalNodeClient,
  projectName: string,
): Promise<SessionPlace> => {
  const { items: projects } = await client.listProjects(
    { afterCursor: "0", limit: 20 },
    { messageId: "request_panel_sessions_projects" },
  );
  const project = projects.find(({ name }) => name === projectName);
  if (project === undefined) throw new Error(`No Project ${projectName}.`);
  const { items: workspaces } = await client.listWorkspaces(
    { afterCursor: "0", limit: 20, projectId: project.id },
    { messageId: "request_panel_sessions_workspaces" },
  );
  const [workspace] = workspaces;
  if (workspace === undefined)
    throw new Error(`Project ${projectName} has no Workspace.`);
  return { projectId: project.id, workspaceId: workspace.id };
};

/** The identifier of the faked Session of the Sessions specs. */
export const SESSION_ID = "session_panel_one";

/** A running coding Session on its own worktree branch, as `session.show` would answer it. */
export const codingSession = (
  place: SessionPlace,
  revision = "7",
): Session => ({
  createdAt: AT,
  executor: { connectionId: "connection_panel", kind: "codex-cli" },
  id: SESSION_ID,
  ...place,
  revision,
  schemaVersion: 4,
  state: "running",
  title: "Fix the flaky panel test",
  updatedAt: AT,
  workspaceRevision: "1",
  worktree: {
    baseRef: "main",
    baseRevision: "a".repeat(40),
    branch: "maia/fix-flaky-test",
    setup: "none",
    state: "active",
  },
});

/** A running Session of an Agent's chat: no executor of its own and no worktree. */
export const chatSession = (
  place: SessionPlace,
  id: string,
  revision = "1",
): Session => ({
  createdAt: AT,
  id,
  ...place,
  revision,
  schemaVersion: 4,
  state: "running",
  title: "Chat with Panel reviewer",
  updatedAt: AT,
  workspaceRevision: "1",
});

const turnBase = (sessionId: string, id: string, text: string) => ({
  createdAt: AT,
  id,
  input: { text, type: "text" as const },
  revision: "1",
  schemaVersion: 1 as const,
  sessionId,
  sessionRevision: "7",
  updatedAt: AT,
});

/** A turn that finished: the person's `text` and the `responseText` the agent gave. */
export const completedTurn = (
  sessionId: string,
  id: string,
  words: { readonly responseText: string; readonly text: string },
): Turn => ({
  ...turnBase(sessionId, id, words.text),
  responseText: words.responseText,
  state: "completed",
});

/** A turn that runs now. */
export const runningTurn = (
  sessionId: string,
  id: string,
  text: string,
): Turn => ({ ...turnBase(sessionId, id, text), state: "running" });

const eventBase = (sessionId: string, cursor: number) => ({
  commandId: "command_panel_turn",
  globalCursor: String(cursor),
  recordedAt: AT,
  schemaVersion: 4 as const,
  sessionCursor: String(cursor),
  sessionId,
});

/**
 * The events that name a turn, from the cursor on: queued and started, then
 * completed when the turn finished. Each payload sits in a variable: the
 * inferred event type lists the turn ID alone, so an inline payload with a
 * digest fails the excess-property check although the protocol requires it.
 */
export const turnEvents = (
  sessionId: string,
  turn: Turn,
  firstCursor: number,
): readonly SessionEvent[] => {
  const queued = { inputDigest: "a".repeat(64), turnId: turn.id };
  const started = { turnId: turn.id };
  const completed = { outputDigest: "b".repeat(64), turnId: turn.id };
  return [
    {
      ...eventBase(sessionId, firstCursor),
      eventType: "turn.queued",
      payload: queued,
    },
    {
      ...eventBase(sessionId, firstCursor + 1),
      eventType: "turn.started",
      payload: started,
    },
    ...(turn.state === "completed"
      ? [
          {
            ...eventBase(sessionId, firstCursor + 2),
            eventType: "turn.completed" as const,
            payload: completed,
          },
        ]
      : []),
  ];
};

/** The receipt of a command the Node took, as every mutation's result carries it. */
export const receiptOf = (
  method: string,
  commandId: string,
  target: { readonly id: string; readonly type: string },
) => ({
  actorId: "actor_local_user",
  aggregateRevision: "8",
  commandId,
  createdAt: AT,
  eventCursor: "9",
  method,
  receiptId: `receipt_${commandId}`,
  schemaVersion: 1,
  state: "succeeded",
  target,
  updatedAt: AT,
});

/** A board task a Session holds, as one item of `board.task.list` by Project: claimed, with the claim of that Session. */
export type HeldTask = {
  readonly claim: {
    readonly claimant: {
      readonly agent: string;
      readonly kind: "session";
      readonly sessionId: string;
      readonly via: { readonly id: string; readonly kind: "person" };
    };
    readonly claimedAt: string;
    readonly leaseExpiresAt: string;
  };
  readonly createdAt: string;
  readonly id: string;
  readonly labels: readonly [];
  readonly ownedBy: "board";
  readonly path: string;
  readonly revision: string;
  readonly schemaVersion: "maia.board/v1";
  readonly state: "claimed";
  readonly title: string;
  readonly updatedAt: string;
  readonly workspaceId: string;
};

/** A lease that ends long after any run of the specs. */
export const LEASE_LATER = "2099-01-01T00:05:00.000Z";

/** A lease that ended before any run of the specs. */
export const LEASE_ENDED = "2026-01-01T00:00:00.000Z";

/** A task `holderSessionId` claimed, with the lease of its claim. */
export const heldTask = (
  holderSessionId: string,
  words: {
    readonly id: string;
    readonly leaseExpiresAt: string;
    readonly title: string;
  },
): HeldTask => ({
  claim: {
    claimant: {
      agent: "coder",
      kind: "session",
      sessionId: holderSessionId,
      via: { id: "person_panel", kind: "person" },
    },
    claimedAt: AT,
    leaseExpiresAt: words.leaseExpiresAt,
  },
  createdAt: AT,
  id: words.id,
  labels: [],
  ownedBy: "board",
  path: "dev",
  revision: "2",
  schemaVersion: "maia.board/v1",
  state: "claimed",
  title: words.title,
  updatedAt: AT,
  workspaceId: "workspace_panel",
});

/** What `board.task.list` by Project answers with the tasks its Sessions hold. */
export const heldTasksResult = (items: readonly HeldTask[]) => ({
  items,
  method: "board.task.list",
});
