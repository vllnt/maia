import type { RemoteNodeRecord, Session } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import type { CliDependencies } from "../../../index.js";
import type { CliNodeResult } from "../../../local-node/index.js";

export const at = "2026-11-01T00:00:00.000Z";
export const sourceId = `session_${"b".repeat(32)}`;
export const movedId = `session_${"0".repeat(31)}1`;
/** The revision a Session a Node started reads at once it runs. */
export const STARTED_REVISION = "3";
export const noteId = `note_${"0".repeat(31)}1`;
export const turnId = `turn_${"1".repeat(32)}`;
export const projectId = `project_${"d".repeat(32)}`;
export const workspaceId = `workspace_${"e".repeat(32)}`;
export const finalText =
  "The build is fixed; the next step is the release notes.";
export const header = `Moved from Maia Node local, Session ${sourceId}.\n\n`;

export const record = (name: string): RemoteNodeRecord => ({
  createdAt: at,
  executors: [],
  host: `ubuntu@${name}`,
  launcherPath: "/home/u/.maia/profiles/default/bridge",
  maiaVersion: "0.1.0-nightly.20261023.1",
  name,
  profile: "default",
  releaseId: "0.1.0-nightly.20261023.1-abcdefabcdef",
  revision: "1",
  root: "/home/u/.maia",
  schemaVersion: "maia.remote-node/v1",
  state: "ready",
  unitName: "maia-node-default.service",
  updatedAt: at,
});

export const reply = <TValue>(
  value: object,
): Effect.Effect<CliNodeResult<TValue>> =>
  Effect.succeed({ ok: true, value: value as TValue });

export const refuse = (
  code: string,
  recovery?: string,
): Effect.Effect<CliNodeResult<never>> =>
  Effect.succeed({
    error: { code, message: `Refused: ${code}.`, retryable: false },
    ok: false,
    ...(recovery === undefined ? {} : { recovery: { commandId: recovery } }),
  });

export type Options = {
  /** The first archive fails this way; the next succeeds. */
  readonly archive?: "unavailable" | "unknown";
  /** The source is a coding Session whose worktree was already archived. */
  readonly archivedSource?: boolean;
  /** The source is a coding Session: its worktree retires once an archive commits. */
  readonly coding?: boolean;
  /** The archive that answers `unknown` had committed on the Node. */
  readonly committed?: boolean;
  /** The new Session's create stops with an error that still names the Session. */
  readonly createFails?: boolean;
  /** The coding Session's worktree holds work the archive commits to its branch. */
  readonly dirty?: boolean;
  /** The Node holding the source Session. */
  readonly holder?: "local" | "worker";
  /** The source Session's latest turn is in this state: still in flight. */
  readonly inFlight?: "dispatching" | "queued" | "running";
  /** The process dies at the archive: before it commits, or right after, with its answer gone. */
  readonly kill?: "after-archive" | "before-archive";
  /** The Nodes this client paired with, by role: each refuses what its role may not call. */
  readonly paired?: Readonly<Record<string, PairingRole>>;
  /** The source Session is in this state, not idle. */
  readonly sourceState?: Session["state"];
  /** The new Session fails to start on the target, once. */
  readonly startFails?: boolean;
  /** The latest turn's final text; without it the Session ran no turn. */
  readonly turnText?: string;
  /** The Node holding the source Session does not answer. */
  readonly unreachable?: boolean;
};

/** A step the Node refused after the new Session existed: the outcome carries both the error and the Session's id. */
export const refusedOutcome = (sessionId: string) => ({
  error: {
    _tag: "MaiaError",
    code: "session_failed",
    kind: "refused",
    operationId: "session.show",
    retryable: true,
  },
  index: 0,
  receipts: {},
  sent: {},
  sessionId,
  stage: "refused",
});

export const worktree = (state: "active" | "archived") => ({
  baseRef: "main",
  baseRevision: "a".repeat(40),
  branch: "maia/session_01",
  setup: "none",
  state,
});

type PairingRole = "operator" | "reader";

/** The Node methods each dependency the move calls sends. */
const SENDS: Readonly<Record<string, readonly string[]>> = {
  archiveSession: ["session.archive"],
  awaitSessionRunning: ["session.show"],
  createSession: ["session.create"],
  getReceipt: ["receipt.get"],
  planSessions: ["workspace.list", "session.defaults.show"],
  recordProjectContext: ["project.context.record"],
  runSessions: ["session.create", "session.start", "session.show", "turn.send"],
  sendTurn: ["turn.send"],
  showProjectContext: ["project.context.show"],
  showSession: ["session.show"],
  showTurn: ["turn.show"],
  showWorkspace: ["workspace.show"],
  startSession: ["session.start"],
  waitTurns: ["turn.wait"],
};

/**
 * What the protocol registry lets each pairing role call, of the methods
 * above; the Node's pairing executor test pins the same lists.
 * `project.context.record` is in neither.
 */
const PAIRED_READS = [
  "project.context.show",
  "receipt.get",
  "session.defaults.show",
  "session.show",
  "turn.show",
  "turn.wait",
  "workspace.list",
  "workspace.show",
];
const PAIRED: Readonly<Record<PairingRole, ReadonlySet<string>>> = {
  operator: new Set([
    ...PAIRED_READS,
    "session.archive",
    "session.create",
    "session.start",
    "turn.send",
  ]),
  reader: new Set(PAIRED_READS),
};

/**
 * A paired Node's dependencies: the Node's pairing gate refuses each one
 * whose methods its role may not call, or that the list above does not
 * name, and `calls` records it as `<node> role_denied <method>`.
 */
export const pairedGate = ({
  calls,
  dependencies,
  name,
  role,
}: {
  readonly calls: string[];
  readonly dependencies: Partial<CliDependencies>;
  readonly name: string;
  readonly role: PairingRole;
}): Partial<CliDependencies> =>
  Object.fromEntries(
    Object.entries(dependencies).map(([key, dependency]) => {
      const denied = (SENDS[key] ?? [key]).find(
        (method) => !PAIRED[role].has(method),
      );
      return [
        key,
        denied === undefined
          ? dependency
          : () => {
              calls.push(`${name} role_denied ${denied}`);
              return refuse("role_denied");
            },
      ];
    }),
  );
