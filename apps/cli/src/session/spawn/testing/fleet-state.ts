import {
  exactReference,
  type ScriptedAnswer,
} from "../../../testing/scripted-node.js";

/** The parent Session the fleet's `local` Node holds. */
export const SUPERVISED_PARENT = `session_${"a".repeat(32)}`;
export const SUPERVISED_WORKSPACE = `workspace_${"e".repeat(32)}`;

export const at = "2026-11-26T10:00:00.000Z";
/** The instant the parent's Node stamps on an orphan in this fleet: the 12 s fleet ask deadline after `at`. */
export const SUPERVISED_ORPHANED_AT = "2026-11-26T10:00:12.000Z";

/**
 * How the child's Node answers: `up`; `dropped`, no reply to anything;
 * `lossy`, it applies the first stop it gets, then the reply and every later
 * request get lost, as when a partition starts mid-request.
 */
export type WorkerReach = "dropped" | "lossy" | "up";

export type NodeName = "local" | "worker";

export type Held = { node: NodeName; session: Record<string, unknown> };

/** A child record on the parent's Node, as `session.show` lists it. */
type RemoteChild = {
  linkedAt: string;
  node: string;
  observedState?: string;
  orphanedAt?: string;
  sessionId: string;
  state: "linked" | "orphaned";
};

/** What the two Nodes hold and what the tests read back. */
export type FleetState = {
  readonly asked: string[];
  /** The Sessions whose Node refuses every stop as busy, with a retryable conflict. */
  readonly busy: Set<string>;
  readonly held: Map<string, Held>;
  /** The Sessions whose Node refuses every read. */
  readonly hidden: Set<string>;
  /** The parent whose Node holds each recorded child's link. */
  readonly parents: Map<string, string>;
  readonly reach: { mode: WorkerReach };
  readonly records: Record<string, unknown>[];
  readonly remote: Map<string, RemoteChild>;
  readonly resumes: string[];
  stopsApplied: number;
};

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;

const fieldsOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null
    ? Object.fromEntries(Object.entries(value))
    : {};

export const refusal = (code: string, message: string, retryable = false) =>
  ({ error: { code, message, retryable }, ok: false }) as const;

export const SILENT = refusal(
  "node_unavailable",
  "Node worker did not answer.",
  true,
);

export const receipt = (method: string, commandId: string, target: object) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId,
  createdAt: at,
  eventCursor: "1",
  method,
  receiptId: `receipt_${commandId}`,
  schemaVersion: 1,
  state: "succeeded",
  target,
  updatedAt: at,
});

export const base = {
  createdAt: at,
  projectId: `project_${"d".repeat(32)}`,
  schemaVersion: 4,
  updatedAt: at,
  workspaceId: SUPERVISED_WORKSPACE,
  workspaceRevision: "1",
};

/** A request to `name`: false when it gives no reply. */
export const answers = (state: FleetState, name: NodeName) =>
  name !== "worker" || state.reach.mode !== "dropped";

/** Why `local` refuses a record, as a Node does, or none. */
const recordRefusal = (
  outcome: string,
  prior: RemoteChild | undefined,
  reported: unknown,
): ScriptedAnswer | undefined => {
  if (outcome !== "linked" && prior === undefined)
    return refusal("resource_not_found", "No such child.");
  if (outcome === "reconciled" && prior?.state !== "orphaned")
    return refusal("storage_conflict", "The child is not orphaned.");
  if (
    outcome === "reconciled" &&
    !["failed", "stopped"].includes(String(reported))
  )
    return refusal("storage_conflict", "Stop it before reconciling.");
  return undefined;
};

/** The child a record leaves on `local`: the first link and orphan instants stay. */
const recordedChild = (
  parameters: unknown,
  prior: RemoteChild | undefined,
): RemoteChild => {
  const outcome = String(field(parameters, "outcome"));
  const reported = field(parameters, "state");
  return {
    linkedAt: prior?.linkedAt ?? at,
    node: String(field(parameters, "node")),
    sessionId: String(field(parameters, "childSessionId")),
    state: outcome === "orphaned" ? "orphaned" : "linked",
    ...(typeof reported === "string" ? { observedState: reported } : {}),
    ...(outcome === "orphaned"
      ? { orphanedAt: prior?.orphanedAt ?? SUPERVISED_ORPHANED_AT }
      : {}),
  };
};

const record = (state: FleetState, parameters: unknown): ScriptedAnswer => {
  const sessionId = String(field(parameters, "childSessionId"));
  const prior = state.remote.get(sessionId);
  const refused = recordRefusal(
    String(field(parameters, "outcome")),
    prior,
    field(parameters, "state"),
  );
  if (refused !== undefined) return refused;
  state.records.push(fieldsOf(parameters));
  const child = recordedChild(parameters, prior);
  const parentSessionId = String(field(parameters, "parentSessionId"));
  state.remote.set(sessionId, child);
  state.parents.set(sessionId, parentSessionId);
  const commandId = String(field(parameters, "commandId"));
  return {
    ok: true,
    result: {
      child,
      delivery: "new",
      method: "session.spawn.record",
      parentSessionId,
      receipt: receipt("session.spawn.record", commandId, {
        id: sessionId,
        type: "session-child",
      }),
    },
  };
};

export const childrenOn = (
  state: FleetState,
  name: NodeName,
  parentSessionId: string = SUPERVISED_PARENT,
) =>
  [...state.held.values()].filter(
    ({ node, session }) =>
      node === name && session.parentSessionId === parentSessionId,
  );

const live = ({ session }: Held) =>
  !["failed", "stopped"].includes(String(session.state));

const standing = (
  state: FleetState,
  name: NodeName,
  sessionId: string,
): ScriptedAnswer => ({
  ok: true,
  result: {
    caps: {
      caps: { concurrency: 4, depth: 3, fanOut: 8 },
      revision: "0",
      source: "default",
    },
    method: "session.spawn-caps.show",
    standing: {
      children: {
        live: childrenOn(state, name).filter(live).length,
        total: childrenOn(state, name).length,
      },
      ...(state.held.get(sessionId)?.node === name
        ? { depth: 0, role: "worker" }
        : {}),
      sessionId,
    },
  },
});

const create = (state: FleetState, parameters: unknown): ScriptedAnswer => {
  const commandId = String(field(parameters, "commandId"));
  const id = `session_${String(state.held.size).padStart(32, "0")}`;
  const session = {
    ...base,
    executor: {
      connectionId: "connection_01",
      kind: String(field(parameters, "executor")),
    },
    id,
    parentSessionId: SUPERVISED_PARENT,
    revision: "1",
    state: "running",
  };
  state.held.set(id, { node: "worker", session });
  return {
    ok: true,
    result: {
      delivery: "new",
      method: "session.spawn.confirm",
      parentSessionId: SUPERVISED_PARENT,
      receipt: receipt("session.create", commandId, { id, type: "session" }),
      session,
    },
  };
};

const preview = (method: string, parameters: unknown): ScriptedAnswer => ({
  ok: true,
  result: {
    ...fieldsOf(parameters),
    expectedRevision: "0",
    inputDigest: "d".repeat(64),
    method,
    proof: "p".repeat(43),
    validUntil: "2026-11-26T10:00:30.000Z",
  },
});

export const answer = (
  state: FleetState,
  name: NodeName,
  payload: unknown,
): ScriptedAnswer => {
  const exact = exactReference(payload);
  if (exact !== undefined) return exact;
  if (!answers(state, name)) return SILENT;
  const method = String(field(payload, "method"));
  const parameters = field(payload, "parameters");
  if (method === "session.spawn-caps.show")
    return standing(state, name, String(field(parameters, "sessionId")));
  if (method === "session.spawn.record" && name === "local")
    return record(state, parameters);
  if (method === "session.spawn.preview") return preview(method, parameters);
  if (method === "session.spawn.confirm") return create(state, parameters);
  return refusal("command_not_implemented", `${method} is not scripted.`);
};
