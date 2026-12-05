import { EXECUTOR_IDS } from "@maiaos/sdk";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import type { CliDependencies, CliDependencyResolver } from "../index.js";
import type { CliNodeResult } from "../local-node/index.js";

import { registeredNode } from "./remote-node.js";
import {
  exactReference,
  type ScriptedAnswer,
  scriptedCall,
} from "./scripted-node.js";

/** The parent Session the fleet's `local` Node holds. */
export const SUPERVISED_PARENT = `session_${"a".repeat(32)}`;
export const SUPERVISED_WORKSPACE = `workspace_${"e".repeat(32)}`;

const at = "2026-11-26T10:00:00.000Z";
/** The instant the parent's Node stamps on an orphan in this fleet: the 12 s fleet ask deadline after `at`. */
export const SUPERVISED_ORPHANED_AT = "2026-11-26T10:00:12.000Z";

/**
 * How the child's Node answers: `up`; `dropped`, no reply to anything;
 * `lossy`, it applies the first stop it gets, then the reply and every later
 * request get lost, as when a partition starts mid-request.
 */
export type WorkerReach = "dropped" | "lossy" | "up";

type NodeName = "local" | "worker";

type Held = { node: NodeName; session: Record<string, unknown> };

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
type FleetState = {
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

const refusal = (code: string, message: string, retryable = false) =>
  ({ error: { code, message, retryable }, ok: false }) as const;

const SILENT = refusal("node_unavailable", "Node worker did not answer.", true);

const NOT_HELD = refusal("resource_not_found", "No such Session.");

/** What a Node answers a stop of a Session it cannot stop yet. */
const BUSY = refusal("storage_conflict", "The session is interrupted.", true);

const HIDDEN = refusal("permission_denied", "This client may not read it.");

const ok = (value: object): CliNodeResult<never> => ({
  ok: true,
  value: value as never,
});

const receipt = (method: string, commandId: string, target: object) => ({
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

const base = {
  createdAt: at,
  projectId: `project_${"d".repeat(32)}`,
  schemaVersion: 4,
  updatedAt: at,
  workspaceId: SUPERVISED_WORKSPACE,
  workspaceRevision: "1",
};

/** A request to `name`: false when it gives no reply. */
const answers = (state: FleetState, name: NodeName) =>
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

const childrenOn = (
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

const answer = (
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

/** Logs a worker request at the clock's instant; false when the worker gives no reply. */
const ask = (state: FleetState, name: NodeName, call: string) =>
  Effect.map(Clock.currentTimeMillis, (now) => {
    if (name === "worker") state.asked.push(`${String(now)} ${call}`);
    return answers(state, name);
  });

const show = (state: FleetState, name: NodeName, id: string) =>
  Effect.map(ask(state, name, "show"), (answered): CliNodeResult<never> => {
    if (!answered) return SILENT;
    const found = state.held.get(id);
    if (found?.node !== name) return NOT_HELD;
    if (state.hidden.has(id)) return HIDDEN;
    const children = [...state.remote.values()].filter(
      ({ sessionId }) => state.parents.get(sessionId) === id,
    );
    return ok({
      method: "session.show",
      ...(children.length === 0 ? {} : { remoteChildren: children }),
      session: found.session,
    });
  });

/** A stop the Node carries out; the `lossy` worker then drops its reply and every later request. */
const applyStop = (state: FleetState, name: NodeName, found: Held) => {
  found.session.state = "stopped";
  found.session.revision = String(Number(found.session.revision) + 1);
  if (name !== "worker") return true;
  state.stopsApplied += 1;
  if (state.reach.mode !== "lossy") return true;
  state.reach.mode = "dropped";
  return false;
};

const stop = (
  state: FleetState,
  name: NodeName,
  input: { readonly expectedRevision: string; readonly sessionId: string },
) =>
  Effect.map(ask(state, name, "stop"), (answered): CliNodeResult<never> => {
    if (!answered) return SILENT;
    const found = state.held.get(input.sessionId);
    if (found?.node !== name) return NOT_HELD;
    if (state.busy.has(input.sessionId)) return BUSY;
    if (found.session.revision !== input.expectedRevision)
      return refusal("storage_conflict", "The revision moved.", true);
    if (!applyStop(state, name, found)) return SILENT;
    return ok({
      delivery: "new",
      method: "session.stop",
      receipt: receipt("session.stop", "stop", {
        id: input.sessionId,
        type: "session",
      }),
      session: found.session,
    });
  });

const resume = (state: FleetState, name: NodeName, sessionId: string) =>
  Effect.sync((): CliNodeResult<never> => {
    state.resumes.push(`${name} ${sessionId}`);
    const found = state.held.get(sessionId);
    if (found?.node !== name) return NOT_HELD;
    found.session.state = "starting";
    return ok({
      delivery: "new",
      method: "session.resume",
      receipt: receipt("session.resume", "resume", {
        id: sessionId,
        type: "session",
      }),
      session: found.session,
    });
  });

/** The wait a resume makes: the Session held here runs. */
const launched = (state: FleetState, name: NodeName, sessionId: string) =>
  Effect.sync((): CliNodeResult<never> => {
    const found = state.held.get(sessionId);
    if (found?.node !== name) return NOT_HELD;
    found.session.state = "running";
    return ok(found.session);
  });

const list = (
  state: FleetState,
  name: NodeName,
  { parentSessionId, states }: Parameters<CliDependencies["listSessions"]>[0],
): CliNodeResult<never> =>
  answers(state, name)
    ? ok({
        items: childrenOn(state, name, parentSessionId)
          .filter(
            ({ session }) =>
              states === undefined || states.includes(String(session.state)),
          )
          .map(({ session }) => session),
        method: "session.list",
      })
    : SILENT;

const node = (state: FleetState, name: NodeName): Partial<CliDependencies> => ({
  awaitSessionRunning: (input) => launched(state, name, input.sessionId),
  call: scriptedCall((payload) => answer(state, name, payload)),
  listRemoteNodes: () =>
    Effect.succeed(
      ok({ method: "node.remote.list", nodes: [registeredNode("worker")] }),
    ),
  listSessions: (input) => Effect.succeed(list(state, name, input)),
  resumeSession: (input) => resume(state, name, input.sessionId),
  showSession: (id) => show(state, name, id),
  stopSession: (input) => stop(state, name, input),
});

/** The running Claude Code parent `local` holds. */
const parentHeld = (): Held => ({
  node: "local",
  session: {
    ...base,
    executor: { connectionId: "connection_01", kind: EXECUTOR_IDS.claudeCode },
    id: SUPERVISED_PARENT,
    revision: "3",
    state: "running",
  },
});

/** Puts a running Session below another on a Node, outside any command: on the worker, `local` holds its link. */
const plantIn =
  (state: FleetState) =>
  (name: NodeName, parentSessionId: string): string => {
    const id = `session_${String(state.held.size).padStart(32, "0")}`;
    const session = { ...base, id, parentSessionId, revision: "1" };
    state.held.set(id, {
      node: name,
      session: { ...session, state: "running" },
    });
    if (name === "worker") {
      const link = { linkedAt: at, node: name, sessionId: id };
      state.remote.set(id, { ...link, state: "linked" });
      state.parents.set(id, parentSessionId);
    }
    return id;
  };

/** Two Nodes that answer, with the parent on `local` and nothing below it. */
const parentAlone = (): FleetState => ({
  asked: [],
  busy: new Set(),
  held: new Map([[SUPERVISED_PARENT, parentHeld()]]),
  hidden: new Set(),
  parents: new Map(),
  reach: { mode: "up" },
  records: [],
  remote: new Map(),
  resumes: [],
  stopsApplied: 0,
});

/**
 * Two deterministic Nodes for child supervision (D-SPAWN): `local` holds a
 * running Claude Code parent and records its children on other Nodes as a
 * Node does (`session.spawn.record`), and the registered `worker` creates
 * children and can drop. `asked` names each request the worker got with the
 * clock's milliseconds, `records` each record `local` accepted, and
 * `stopsApplied` each stop the worker carried out. `plant` puts a running
 * Session below another on a Node, outside any command: on the worker,
 * `local` holds its link. A Session in `busy` has every stop refused as
 * busy, and one in `hidden` every read refused.
 */
export const supervisedFleet = () => {
  const state = parentAlone();
  const resolver: CliDependencyResolver = (_profile, target) =>
    node(
      state,
      target?.name === "worker" ? "worker" : "local",
    ) as CliDependencies;
  return {
    asked: state.asked,
    busy: state.busy,
    hidden: state.hidden,
    plant: plantIn(state),
    reach: state.reach,
    records: state.records,
    remote: state.remote,
    resolver,
    resumes: state.resumes,
    stateOf: (id: string) => state.held.get(id)?.session.state,
    stopsApplied: () => state.stopsApplied,
  };
};
