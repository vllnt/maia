import { EXECUTOR_IDS } from "@maiaos/sdk";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import type { CliDependencies, CliDependencyResolver } from "../../../index.js";
import type { CliNodeResult } from "../../../local-node/index.js";
import { registeredNode } from "../../../testing/remote-node.js";
import { scriptedCall } from "../../../testing/scripted-node.js";

import {
  answer,
  answers,
  at,
  base,
  childrenOn,
  type FleetState,
  type Held,
  type NodeName,
  receipt,
  refusal,
  SILENT,
  SUPERVISED_PARENT,
} from "./fleet-state.js";

const NOT_HELD = refusal("resource_not_found", "No such Session.");

/** What a Node answers a stop of a Session it cannot stop yet. */
const BUSY = refusal("storage_conflict", "The session is interrupted.", true);

const HIDDEN = refusal("permission_denied", "This client may not read it.");

const ok = (value: object): CliNodeResult<never> => ({
  ok: true,
  value: value as never,
});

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
