import assert from "node:assert/strict";
import test from "node:test";

import type { RemoteNodeRecord } from "@maiaos/sdk";
import { EXECUTOR_IDS } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import type { LeafRunner } from "../../command-tree/index.js";
import {
  type CliDependencies,
  type CliDependencyResolver,
  type CliIo,
  makeCli,
} from "../../index.js";
import type { CliNodeResult } from "../../local-node/index.js";
import { testEnvironment } from "../../testing/cli.js";
import { FIRST_ACCOUNT } from "../../testing/executors.js";
import {
  exactReference,
  type ScriptedAnswer,
  scriptedCall,
} from "../../testing/scripted-node.js";

import { runSessionSpawn } from "./index.js";

void test("the spawn's own context type fits the CLI's context", () => {
  const runner: LeafRunner = runSessionSpawn;
  assert.equal(typeof runner, "function");
});

const at = "2026-11-24T10:00:00.000Z";
const DIGEST = "d".repeat(64);
const PROOF = "p".repeat(43);
const VALID_UNTIL = "2026-11-24T10:00:30.000Z";
const parentId = `session_${"a".repeat(32)}`;
const workspaceId = `workspace_${"e".repeat(32)}`;

/** The two Nodes: the parent's, and where a child lands. */
type NodeName = "local" | "worker";

type Options = {
  /** The Node holding the parent. */
  readonly holder?: NodeName;
  /** The parent's role as its Node reports it; `none` is a Node that reports no role. */
  readonly role?: "none" | "orchestrator" | "worker";
  /** The parent runs in the Maia sandbox: it holds no host authority and no permission mode. */
  readonly sandboxed?: boolean;
  /** Children the parent already has on each Node. */
  readonly siblings?: Partial<Record<NodeName, number>>;
  /** The state the Claude Code parent is in. */
  readonly state?: string;
  /** The worker answers no request. */
  readonly unreachable?: boolean;
};

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;

const fieldsOf = (value: unknown): object =>
  typeof value === "object" && value !== null ? value : {};

const record = (name: string): RemoteNodeRecord => ({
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

const receiptOf = (method: string, commandId: string, target: string) =>
  ({
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId,
    createdAt: at,
    eventCursor: "9",
    method,
    receiptId: `receipt_${commandId}`,
    schemaVersion: 1,
    state: "succeeded",
    target: { id: target, type: "session" },
    updatedAt: at,
  }) as const;

const unavailable = {
  error: {
    code: "node_unavailable",
    message: "Node worker did not answer.",
    retryable: true,
  },
  ok: false,
} as const;

const refusal = (code: string, message: string) =>
  ({ error: { code, message, retryable: false }, ok: false }) as const;

const notFound = () => refusal("resource_not_found", "No such Session.");

/** What a Node answers to a stop of a Session in a state it does not stop. */
const STOP_REFUSED = {
  error: {
    code: "storage_conflict",
    message: "The session is waiting-approval.",
    retryable: true,
  },
  ok: false,
} as const;

/** The permission modes a parent on `default` admits in a child: its own and a narrower one. */
const WITHIN_DEFAULT: ReadonlySet<unknown> = new Set([
  "default",
  "plan",
  "untrusted",
]);

/** The default fan-out and concurrency caps (D-320): a destination refuses a ninth child, or a fifth live one, as the Node package tests it does. */
const FAN_OUT = 8;
const CONCURRENCY = 4;

/** The refusal a destination Node gives a child past the fan-out or the concurrency cap: the children the request carries from the other Nodes plus the ones it holds (D-329). */
const capped = (
  parameters: unknown,
  own: { readonly live: number; readonly total: number },
): ScriptedAnswer | undefined => {
  const claimed = field(field(parameters, "parent"), "children");
  const total = own.total + Number(field(claimed, "total"));
  const live = own.live + Number(field(claimed, "live"));
  if (total >= FAN_OUT)
    return refusal(
      "spawn_fan_out_exceeded",
      `The spawn fan-out cap is ${String(FAN_OUT)} children per parent Session, and this Session has ${String(total)}.`,
    );
  return live >= CONCURRENCY
    ? refusal(
        "spawn_concurrency_exceeded",
        `The spawn concurrency cap is ${String(CONCURRENCY)} live children per parent Session, and this Session has ${String(live)}.`,
      )
    : undefined;
};

/** The refusal a destination Node gives a child wider than the parent grant the request carries. */
const wider = (parameters: unknown): ScriptedAnswer | undefined => {
  const carried = field(parameters, "parent");
  const asksHost = field(parameters, "hostAuthority") === true;
  const holdsHost = field(carried, "hostAuthority") === true;
  const permission = field(parameters, "permission");
  if (
    (asksHost && !holdsHost) ||
    (permission !== undefined &&
      !WITHIN_DEFAULT.has(permission) &&
      field(carried, "permission") === "default")
  )
    return refusal(
      "session_spawn_wider",
      "A child Session cannot hold more host authority or a wider permission mode than its parent.",
    );
  return undefined;
};

const reply = <TValue>(value: object): Effect.Effect<CliNodeResult<TValue>> =>
  Effect.succeed({ ok: true, value: value as TValue });
const fail = (result: {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly retryable: boolean;
  };
}): Effect.Effect<CliNodeResult<never>> =>
  Effect.succeed({ error: result.error, ok: false });

/**
 * Two deterministic Nodes, `local` and the registered `worker`. A Node
 * refuses a child wider than the parent grant the request carries, as the
 * real destination Node does; the protocol and Node packages test the rule
 * itself. `calls` names every request as `<node> <operation>`.
 */
const world = ({
  holder = "local",
  role = "worker",
  sandboxed = false,
  siblings = {},
  state = "running",
  unreachable = false,
}: Options = {}) => {
  const calls: string[] = [];
  const requests: { node: NodeName; parameters: unknown }[] = [];
  const resumes: {
    node: NodeName;
    parameters: { readonly parent?: unknown };
  }[] = [];
  /** `refusesStop`: the child its Node will not stop; `unread`: the parent's Node cannot read the child's Node. */
  const reach: {
    refusesStop?: string;
    unreachable: boolean;
    unread?: boolean;
  } = { unreachable };
  /** Runs when the destination answers a spawn preview: what changes on the Nodes before the confirmation. */
  const hooks: { afterPreview?: () => void } = {};
  const held = new Map<
    string,
    { node: NodeName; session: Record<string, unknown> }
  >();
  const base = {
    createdAt: at,
    projectId: `project_${"d".repeat(32)}`,
    schemaVersion: 4,
    updatedAt: at,
    workspaceId,
    workspaceRevision: "1",
  };
  held.set(parentId, {
    node: holder,
    session: {
      ...base,
      ...(sandboxed ? {} : { containment: "none", permission: "default" }),
      executor: {
        connectionId: FIRST_ACCOUNT,
        kind: EXECUTOR_IDS.claudeCode,
      },
      id: parentId,
      revision: "3",
      state,
    },
  });
  /** The children of a Session one Node holds. */
  const childrenOn = (name: NodeName, sessionId: string) =>
    [...held.values()].filter(
      ({ node: at, session }) =>
        at === name && session.parentSessionId === sessionId,
    );

  const childIds = new Map<string, string>();
  /** The children on other Nodes each Node records for a parent it holds (D-SPAWN); the supervision suite tests the records themselves. */
  const links = new Map<string, { holder: NodeName; node: string }>();
  const linkOn = (name: NodeName, parameters: unknown): ScriptedAnswer => {
    const sessionId = String(field(parameters, "childSessionId"));
    const node = String(field(parameters, "node"));
    links.set(sessionId, { holder: name, node });
    const child = {
      linkedAt: at,
      node,
      sessionId,
      state: "linked",
      ...(reach.unread === true ? { unreachable: true } : {}),
    };
    return {
      ok: true,
      result: {
        child,
        delivery: "new",
        method: "session.spawn.record",
        parentSessionId: String(field(parameters, "parentSessionId")),
        receipt: {
          ...receiptOf(
            "session.spawn.record",
            String(field(parameters, "commandId")),
            sessionId,
          ),
          target: { id: sessionId, type: "session-child" },
        },
      },
    };
  };
  const linkedOn = (name: NodeName) =>
    [...links.entries()]
      .filter(([, { holder }]) => holder === name)
      .map(([sessionId, { node }]) => ({
        linkedAt: at,
        node,
        sessionId,
        state: "linked",
      }));
  /** A child of the parent, or of `below`, that lands on a Node outside the command under test. */
  const addChild = (name: NodeName, state = "idle", below = parentId) => {
    const index =
      below === parentId ? childrenOn(name, parentId).length : held.size;
    const kind = `${name === "local" ? "b" : "c"}${below === parentId ? "" : "f"}`;
    const id = `session_${kind}${String(index).padStart(32 - kind.length, "0")}`;
    held.set(id, {
      node: name,
      session: {
        ...base,
        id,
        parentSessionId: below,
        revision: "1",
        state,
      },
    });
    return id;
  };
  (["local", "worker"] as const).forEach((name) => {
    Array.from({ length: siblings[name] ?? 0 }, () => addChild(name));
  });
  /** A child that ends, or one that stopped before, outside the command under test. */
  const setState = (id: string, state: string) => {
    const found = held.get(id);
    if (found !== undefined) found.session.state = state;
  };

  /** The children of a Session one Node counts for the caps: every one, and those that have not ended. */
  const countOn = (name: NodeName, sessionId: string) => {
    const children = childrenOn(name, sessionId);
    return {
      live: children.filter(
        ({ session }) => !["failed", "stopped"].includes(String(session.state)),
      ).length,
      total: children.length,
    };
  };

  /** The role the holder reports: the parent's as the options set it, a child's as a worker. */
  const roleOf = (sessionId: string) => {
    if (sessionId !== parentId) return { role: "worker" };
    return role === "none" ? {} : { role };
  };

  /** What one Node counts of a Session for the caps: its children there, and its depth and role on the Node that holds it. */
  const standingOn = (name: NodeName, sessionId: string): ScriptedAnswer => {
    const holds = held.get(sessionId)?.node === name;
    return {
      ok: true,
      result: {
        caps: {
          caps: { concurrency: CONCURRENCY, depth: 3, fanOut: FAN_OUT },
          revision: "0",
          source: "default",
        },
        method: "session.spawn-caps.show",
        standing: {
          children: countOn(name, sessionId),
          ...(holds ? { depth: sessionId === parentId ? 0 : 1 } : {}),
          ...(holds ? roleOf(sessionId) : {}),
          sessionId,
        },
      },
    };
  };

  const create = (name: NodeName, parameters: unknown): ScriptedAnswer => {
    const commandId = String(field(parameters, "commandId"));
    const known = childIds.get(commandId);
    const id =
      known ?? `session_${String(childIds.size + 1).padStart(32, "0")}`;
    childIds.set(commandId, id);
    const session = {
      ...base,
      executor: {
        connectionId: FIRST_ACCOUNT,
        kind: String(field(parameters, "executor")),
      },
      id,
      parentSessionId: String(field(field(parameters, "parent"), "sessionId")),
      revision: "1",
      state: "idle",
    };
    if (known === undefined) held.set(id, { node: name, session });
    return {
      ok: true,
      result: {
        delivery: known === undefined ? "new" : "duplicate",
        method: "session.spawn.confirm",
        parentSessionId: session.parentSessionId,
        receipt: receiptOf("session.create", commandId, id),
        session: held.get(id)?.session ?? session,
      },
    };
  };

  const answer = (name: NodeName, payload: unknown): ScriptedAnswer => {
    const exact = exactReference(payload);
    if (exact !== undefined) return exact;
    const method = String(field(payload, "method"));
    const parameters = field(payload, "parameters");
    calls.push(`${name} ${method}`);
    if (name === "worker" && reach.unreachable) return unavailable;
    if (method === "session.spawn-caps.show")
      return standingOn(name, String(field(parameters, "sessionId")));
    if (method === "session.spawn.record") return linkOn(name, parameters);
    requests.push({ node: name, parameters });
    const own = countOn(
      name,
      String(field(field(parameters, "parent"), "sessionId")),
    );
    if (method === "session.spawn.preview") {
      const refused = wider(parameters) ?? capped(parameters, own);
      if (refused === undefined) hooks.afterPreview?.();
      return (
        refused ?? {
          ok: true,
          result: {
            ...fieldsOf(parameters),
            expectedRevision: "0",
            inputDigest: DIGEST,
            method,
            proof: PROOF,
            validUntil: VALID_UNTIL,
          },
        }
      );
    }
    if (method === "session.spawn.confirm")
      return (
        wider(parameters) ?? capped(parameters, own) ?? create(name, parameters)
      );
    return refusal("command_not_implemented", `${method} is not scripted.`);
  };

  const node = (name: NodeName): Partial<CliDependencies> => ({
    /** The wait after a resume: the Session this Node holds runs. */
    awaitSessionRunning: ({ sessionId }) => {
      const found = held.get(sessionId);
      if (found?.node !== name) return fail(notFound());
      found.session.state = "running";
      return reply(found.session);
    },
    call: scriptedCall((payload) => answer(name, payload)),
    listRemoteNodes: () =>
      reply({ method: "node.remote.list", nodes: [record("worker")] }),
    listSessions: (input) => {
      calls.push(`${name} session.list`);
      if (name === "worker" && reach.unreachable) return fail(unavailable);
      return reply({
        items: [...held.values()]
          .filter(
            ({ node: at, session }) =>
              at === name &&
              session.parentSessionId === input.parentSessionId &&
              (input.states === undefined ||
                input.states.includes(String(session.state))),
          )
          .map(({ session }) => session),
        method: "session.list",
      });
    },
    /** Resumes a Session as the Node does: a stopped child carries its parent's children on the other Nodes, and the Node adds its own live ones (D-336). */
    resumeSession: (input) => {
      calls.push(`${name} session.resume ${input.sessionId}`);
      resumes.push({ node: name, parameters: input });
      if (name === "worker" && reach.unreachable) return fail(unavailable);
      const found = held.get(input.sessionId);
      if (found?.node !== name) return fail(notFound());
      const parent = found.session.parentSessionId;
      const ended = ["failed", "stopped"].includes(String(found.session.state));
      if (typeof parent === "string" && ended) {
        if (input.parent?.sessionId !== parent)
          return fail(refusal("storage_conflict", "A claim is needed."));
        const live = countOn(name, parent).live + input.parent.children.live;
        if (live >= CONCURRENCY)
          return fail(
            refusal(
              "spawn_concurrency_exceeded",
              `The spawn concurrency cap is ${String(CONCURRENCY)} live children per parent Session, and this Session has ${String(live)}.`,
            ),
          );
      }
      found.session.state = "starting";
      found.session.revision = String(Number(found.session.revision) + 1);
      return reply({
        delivery: "new",
        method: "session.resume",
        receipt: receiptOf("session.resume", "resume", input.sessionId),
        session: found.session,
      });
    },
    showSession: (id) => {
      calls.push(`${name} session.show`);
      if (name === "worker" && reach.unreachable) return fail(unavailable);
      const found = held.get(id);
      const remoteChildren = id === parentId ? linkedOn(name) : [];
      return found?.node === name
        ? reply({
            method: "session.show",
            ...(remoteChildren.length === 0 ? {} : { remoteChildren }),
            session: found.session,
          })
        : fail(notFound());
    },
    startSession: (input) => {
      calls.push(`${name} session.start ${input.sessionId}`);
      const found = held.get(input.sessionId);
      if (found?.node !== name) return fail(notFound());
      found.session.state = "running";
      found.session.revision = "2";
      return reply({
        delivery: "new",
        method: "session.start",
        receipt: receiptOf("session.start", "start", input.sessionId),
        session: found.session,
      });
    },
    stopSession: (input) => {
      calls.push(`${name} session.stop ${input.sessionId}`);
      if (name === "worker" && reach.unreachable) return fail(unavailable);
      const found = held.get(input.sessionId);
      if (found?.node !== name) return fail(notFound());
      if (reach.refusesStop === input.sessionId) return fail(STOP_REFUSED);
      found.session.state = "stopped";
      found.session.revision = String(Number(found.session.revision) + 1);
      return reply({
        delivery: "new",
        method: "session.stop",
        receipt: receiptOf("session.stop", "stop", input.sessionId),
        session: found.session,
      });
    },
  });
  const resolver: CliDependencyResolver = (_profile, remote) =>
    node(remote?.name === "worker" ? "worker" : "local") as CliDependencies;

  /** The child Sessions of the parent that still hold a runtime. */
  const running = () =>
    [...held.entries()].filter(
      ([id, { session }]) =>
        id !== parentId &&
        session.parentSessionId === parentId &&
        session.state === "running",
    ).length;
  const children = () =>
    [...held.entries()]
      .filter(([, { session }]) => session.parentSessionId === parentId)
      .map(([id, { node: at }]) => `${at} ${id}`);
  return {
    addChild,
    calls,
    children,
    hooks,
    reach,
    requests,
    resolver,
    resumes,
    running,
    setState,
  };
};

/** What a person at the terminal answers to the confirmation prompt. */
type AtPrompt = { readonly prompt: NonNullable<CliIo["prompt"]> };

const run = async (
  fleet: ReturnType<typeof world>,
  argv: readonly string[],
  input?: AtPrompt | string,
) => {
  const stdin = typeof input === "string" ? input : undefined;
  const prompt = typeof input === "object" ? input.prompt : undefined;
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => stderr.push(text),
    ...(stdin === undefined ? {} : { stdin: () => Effect.succeed(stdin) }),
    ...(prompt === undefined ? {} : { interactive: true, prompt }),
    stdout: (text) => stdout.push(text),
  };
  const code = await Effect.runPromise(
    makeCli(fleet.resolver)(argv, "0.0.0", io).pipe(
      Effect.provide(testEnvironment([])),
    ),
  );
  return { code, stderr: stderr.join(""), stdout: stdout.join("") };
};

const SPAWN = [
  "session",
  "spawn",
  parentId,
  "--harness",
  EXECUTOR_IDS.codex,
  "--workspace",
  workspaceId,
  "--to-node",
  "worker",
  "--command-id",
  "spawn_1",
] as const;
const HOST = ["--host-authority", "--permission", "untrusted"] as const;

/** The requests that act on or ask the destination, without the routing reads that find the Node holding an ID or count the parent's children, and the link the parent's Node records (D-SPAWN). */
const acts = (calls: readonly string[]) =>
  calls.filter(
    (call) =>
      !call.endsWith(" session.show") &&
      !call.endsWith(" session.list") &&
      !call.endsWith(" session.spawn-caps.show") &&
      !call.endsWith(" session.spawn.record"),
  );

/** The standing reads a spawn made, one per Node. */
const standingReads = (calls: readonly string[]) =>
  calls.filter((call) => call.endsWith(" session.spawn-caps.show"));

const rootStanding = {
  children: { live: 0, total: 0 },
  depth: 0,
  role: "worker",
} as const;

type Envelope = {
  readonly error?: { readonly code: string };
  readonly ok: boolean;
  readonly result: {
    readonly command: string;
    readonly result: Record<string, unknown>;
  };
};
const envelope = (stdout: string) => JSON.parse(stdout) as Envelope;
const errorOf = (stderr: string) =>
  (JSON.parse(stderr) as { error: { code: string; message: string } }).error;

void test("previews a Codex child on the worker with the parent's grant read from its own Node, and creates nothing", async () => {
  const fleet = world();
  const { code, stderr, stdout } = await run(fleet, [
    "--json",
    ...SPAWN,
    ...HOST,
    "--dry-run",
  ]);
  assert.equal(code, 0, stderr);
  assert.deepEqual(acts(fleet.calls), ["worker session.spawn.preview"]);
  assert.deepEqual(fleet.requests[0]?.parameters, {
    commandId: "spawn_1",
    executor: EXECUTOR_IDS.codex,
    hostAuthority: true,
    parent: {
      ...rootStanding,
      hostAuthority: true,
      permission: "default",
      sessionId: parentId,
    },
    permission: "untrusted",
    workspaceId,
  });
  assert.equal(envelope(stdout).result.command, "session.spawn.preview");
  assert.deepEqual(fleet.children(), []);
  const text = await run(fleet, [...SPAWN, ...HOST, "--dry-run"]);
  assert.match(text.stdout, /^Node: +worker$/mu);
  assert.match(text.stdout, /^Parent grant: +host authority, default$/mu);
  assert.match(text.stdout, /^Child grant: +host authority, untrusted$/mu);
  assert.equal(text.stdout.includes(PROOF), false);
});

void test("--connection names the child's account, a gateway's alongside its harness, in the preview and the confirmation", async () => {
  const fleet = world();
  const named = [...SPAWN, "--connection", "connection_gateway"];
  const text = await run(fleet, [...named, "--dry-run"]);
  assert.equal(text.code, 0, text.stderr);
  assert.match(text.stdout, /^Connection: +connection_gateway$/mu);
  const { code, stderr } = await run(fleet, ["--json", ...named, "--yes"]);
  assert.equal(code, 0, stderr);
  assert.deepEqual(
    fleet.requests.map(({ parameters }) => field(parameters, "connectionId")),
    ["connection_gateway", "connection_gateway", "connection_gateway"],
  );
});

void test("a Claude Code parent spawns a Codex child on the second Node and its result lists under the parent", async () => {
  const fleet = world();
  const spawned = await run(fleet, ["--json", ...SPAWN, ...HOST, "--yes"]);
  assert.equal(spawned.code, 0, spawned.stderr);
  const { result } = envelope(spawned.stdout).result;
  assert.equal(result.node, "worker");
  assert.equal(result.parentSessionId, parentId);
  assert.equal(result.executor, EXECUTOR_IDS.codex);
  assert.equal(result.delivery, "new");
  assert.deepEqual(acts(fleet.calls), [
    "worker session.spawn.preview",
    "worker session.spawn.confirm",
  ]);
  assert.deepEqual(fleet.requests[1]?.parameters, {
    ...fieldsOf(fleet.requests[0]?.parameters),
    expectedRevision: "0",
    inputDigest: DIGEST,
    proof: PROOF,
    validUntil: VALID_UNTIL,
  });
  const listed = await run(fleet, [
    "--json",
    "session",
    "list",
    "--all-nodes",
    "--parent",
    parentId,
  ]);
  const items = envelope(listed.stdout).result.result.items as {
    node: string;
    parentSessionId: string;
  }[];
  assert.deepEqual(
    items.map(({ node, parentSessionId }) => [node, parentSessionId]),
    [["worker", parentId]],
  );
  assert.deepEqual(fleet.children(), [`worker ${String(result.sessionId)}`]);
});

void test("says when the parent's Node cannot read the child's Node, so the parent is never woken, and how to fix it", async () => {
  const blind = world();
  blind.reach.unread = true;
  const text = await run(blind, [...SPAWN, "--yes"]);
  assert.equal(text.code, 0, text.stderr);
  assert.match(
    text.stdout,
    /^Parent wake: +none, Node local cannot read Node worker; register it there: maia node register <host> --name worker$/mu,
  );
  const json = await run(world(), ["--json", ...SPAWN, "--yes"]);
  assert.equal(envelope(json.stdout).result.result.unreachable, undefined);
  const blindJson = world();
  blindJson.reach.unread = true;
  const marked = await run(blindJson, ["--json", ...SPAWN, "--yes"]);
  assert.equal(envelope(marked.stdout).result.result.unreachable, true);
  const read = await run(world(), [...SPAWN, "--yes"]);
  assert.doesNotMatch(read.stdout, /Parent wake/u);
});

void test("a retry with the same command ID returns the recorded child and creates no second", async () => {
  const fleet = world();
  const first = await run(fleet, ["--json", ...SPAWN, "--yes"]);
  const retry = await run(fleet, ["--json", ...SPAWN, "--yes"]);
  assert.equal(envelope(retry.stdout).result.result.delivery, "duplicate");
  assert.equal(
    envelope(retry.stdout).result.result.sessionId,
    envelope(first.stdout).result.result.sessionId,
  );
  assert.equal(fleet.children().length, 1);
});

void test("a piped preview confirms on the Node it names, carrying the preview's proof", async () => {
  const fleet = world();
  const previewed = await run(fleet, [
    "--json",
    ...SPAWN,
    ...HOST,
    "--dry-run",
  ]);
  const confirmed = await run(
    fleet,
    ["--json", "session", "spawn", "--confirm-stdin", "--to-node", "worker"],
    previewed.stdout,
  );
  assert.equal(confirmed.code, 0, confirmed.stderr);
  assert.equal(
    envelope(confirmed.stdout).result.command,
    "session.spawn.confirm",
  );
  // The confirmation, then the link on the parent's Node (D-SPAWN).
  assert.deepEqual(fleet.calls.slice(-2), [
    "worker session.spawn.confirm",
    "local session.spawn.record",
  ]);
  assert.equal(fleet.children().length, 1);
});

void test("a parent's cancel with --children leaves no child running on any Node", async () => {
  const fleet = world();
  const children = await Promise.all(
    ["spawn_a", "spawn_b"].map(async (commandId, index) => {
      const node = index === 0 ? "worker" : "local";
      const spawned = await run(fleet, [
        ...SPAWN.slice(0, 7),
        "--to-node",
        node,
        "--command-id",
        commandId,
        "--json",
        "--yes",
      ]);
      assert.equal(spawned.code, 0, spawned.stderr);
      return String(envelope(spawned.stdout).result.result.sessionId);
    }),
  );
  await Promise.all(
    children.map(async (child) => {
      const started = await run(fleet, [
        "session",
        "start",
        child,
        "--expected-revision",
        "1",
      ]);
      assert.equal(started.code, 0, started.stderr);
    }),
  );
  assert.equal(fleet.running(), 2);
  const stopped = await run(fleet, [
    "--json",
    "session",
    "stop",
    parentId,
    "--expected-revision",
    "3",
    "--children",
  ]);
  assert.equal(stopped.code, 0, stopped.stderr);
  assert.equal(fleet.running(), 0);
  const { result } = envelope(stopped.stdout).result;
  assert.deepEqual(
    [
      ...(result.children as {
        node: string;
        sessionId: string;
        state: string;
      }[]),
    ]
      .map(({ node, state }) => [node, state])
      .sort(),
    [
      ["local", "stopped"],
      ["worker", "stopped"],
    ],
  );
  assert.equal(result.state, "stopped");
});

void test("a parent's stop without --children leaves its children running", async () => {
  const fleet = world();
  const spawned = await run(fleet, ["--json", ...SPAWN, "--yes"]);
  await run(fleet, [
    "session",
    "start",
    String(envelope(spawned.stdout).result.result.sessionId),
    "--expected-revision",
    "1",
  ]);
  const stopped = await run(fleet, [
    "session",
    "stop",
    parentId,
    "--expected-revision",
    "3",
  ]);
  assert.equal(stopped.code, 0, stopped.stderr);
  assert.equal(fleet.running(), 1);
});

type ListedChild = {
  readonly error?: { readonly code: string };
  readonly node: string;
  readonly sessionId: string;
  readonly state?: string;
};

const STOP_WITH_CHILDREN = [
  "--json",
  "session",
  "stop",
  parentId,
  "--expected-revision",
  "3",
  "--children",
] as const;

const stopsAsked = (fleet: ReturnType<typeof world>) =>
  fleet.calls
    .filter((call) => call.includes(" session.stop session_"))
    .filter((call) => !call.endsWith(parentId));

void test("a parent's cancel with --children asks every child that has not ended, on its own Node too, a never-started one included (D-375)", async () => {
  // Two idle children per Node; one more in each state that is not an ended one, and one of each ended state.
  const fleet = world({ siblings: { local: 2, worker: 2 } });
  const live = [
    "starting",
    "running",
    "waiting-approval",
    "interrupted",
    "recovering",
    "stopping",
  ].map((state) => fleet.addChild("local", state));
  const ended = ["stopped", "failed"].map((state) =>
    fleet.addChild("worker", state),
  );
  const stopped = await run(fleet, [...STOP_WITH_CHILDREN]);
  assert.equal(stopped.code, 0, stopped.stderr);
  const listed = envelope(stopped.stdout).result.result
    .children as ListedChild[];
  assert.deepEqual(
    listed.map(({ node, state }) => `${node} ${String(state)}`).sort(),
    [
      ...Array.from({ length: 8 }, () => "local stopped"),
      ...Array.from({ length: 2 }, () => "worker stopped"),
    ],
  );
  assert.equal(
    live.every((id) => listed.some(({ sessionId }) => sessionId === id)),
    true,
  );
  assert.equal(stopsAsked(fleet).length, 10);
  assert.deepEqual(
    stopsAsked(fleet).filter((call) => ended.some((id) => call.endsWith(id))),
    [],
  );
});

void test("a child its Node refuses to stop is named with that refusal, never reported stopped, and fails the command", async () => {
  const fleet = world({ siblings: { local: 2 } });
  const [refusing = "", stopping = ""] = fleet
    .children()
    .map((child) => child.replace("local ", ""));
  fleet.reach.refusesStop = refusing;
  const stopped = await run(fleet, [...STOP_WITH_CHILDREN]);
  assert.equal(stopped.code, 75, stopped.stderr);
  const output = envelope(stopped.stdout);
  assert.equal(output.ok, false);
  assert.equal(output.error?.code, "storage_conflict");
  assert.deepEqual(
    [...(output.result.result.children as ListedChild[])].sort((left, right) =>
      left.sessionId.localeCompare(right.sessionId),
    ),
    [
      {
        error: STOP_REFUSED.error,
        node: "local",
        parentSessionId: parentId,
        sessionId: refusing,
      },
      {
        node: "local",
        parentSessionId: parentId,
        sessionId: stopping,
        state: "stopped",
      },
    ],
  );
});

/** A parent with one child on its own Node, which has an idle grandchild there and a running one on the worker. */
const family = () => {
  const fleet = world({ siblings: { local: 1 } });
  const child = fleet.children()[0]?.replace("local ", "") ?? "";
  const idle = fleet.addChild("local", "idle", child);
  const running = fleet.addChild("worker", "running", child);
  return { child, fleet, idle, running };
};

const listedBySession = (stdout: string) =>
  [...(envelope(stdout).result.result.children as ListedChild[])].sort(
    (left, right) => left.sessionId.localeCompare(right.sessionId),
  );

void test("a parent's cancel with --children reaches its grandchildren: an idle and a running one get exactly one stop each, named with their own parent (D-389)", async () => {
  const { child, fleet, idle, running } = family();
  const stopped = await run(fleet, [...STOP_WITH_CHILDREN]);
  assert.equal(stopped.code, 0, stopped.stderr);
  assert.deepEqual(listedBySession(stopped.stdout), [
    {
      node: "local",
      parentSessionId: parentId,
      sessionId: child,
      state: "stopped",
    },
    {
      node: "local",
      parentSessionId: child,
      sessionId: idle,
      state: "stopped",
    },
    {
      node: "worker",
      parentSessionId: child,
      sessionId: running,
      state: "stopped",
    },
  ]);
  assert.deepEqual(stopsAsked(fleet).toSorted(), [
    `local session.stop ${child}`,
    `local session.stop ${idle}`,
    `worker session.stop ${running}`,
  ]);
});

void test("a grandchild its Node refuses to stop is named with that refusal and fails the command with a direct child's code (D-389)", async () => {
  const { child, fleet, idle, running } = family();
  fleet.reach.refusesStop = running;
  const stopped = await run(fleet, [...STOP_WITH_CHILDREN]);
  assert.equal(stopped.code, 75, stopped.stderr);
  assert.equal(envelope(stopped.stdout).error?.code, "storage_conflict");
  assert.deepEqual(
    listedBySession(stopped.stdout).map(({ error, sessionId, state }) => [
      sessionId,
      state ?? error,
    ]),
    [
      [child, "stopped"],
      [idle, "stopped"],
      [running, STOP_REFUSED.error],
    ],
  );
});

void test("the first error in walk order sets the exit code: a Node silent at the first level comes before a refusal at the second (D-389)", async () => {
  const { child, fleet, idle } = family();
  fleet.reach.unreachable = true;
  fleet.reach.refusesStop = idle;
  // The command names the parent's Node: with a Node silent, routing the ID across every Node refuses.
  const [json, ...stop] = STOP_WITH_CHILDREN;
  const stopped = await run(fleet, [json, "--node", "local", ...stop]);
  assert.equal(stopped.code, 69, stopped.stderr);
  assert.equal(envelope(stopped.stdout).error?.code, "node_unavailable");
  const lines = envelope(stopped.stdout).result.result.children as {
    readonly error?: { readonly code: string };
    readonly node: string;
    readonly sessionId?: string;
    readonly state?: string;
  }[];
  // The refusal one level down is still named: the exit code is the first error's, not the last or the gravest.
  assert.deepEqual(
    lines.map(({ error, node, sessionId, state }) => [
      sessionId ?? node,
      state ?? error?.code,
    ]),
    [
      ["worker", "node_unavailable"],
      [child, "stopped"],
      [idle, "storage_conflict"],
    ],
  );
});

void test("a child with a wider permission mode than its parent is refused at the preview and at the confirmation, and nothing is created", async () => {
  const fleet = world();
  const wide = ["--host-authority", "--permission", "never"];
  const preview = await run(fleet, ["--json", ...SPAWN, ...wide, "--dry-run"]);
  const yes = await run(fleet, ["--json", ...SPAWN, ...wide, "--yes"]);
  [preview, yes].forEach(({ code, stderr }) => {
    assert.equal(code, 77);
    assert.equal(errorOf(stderr).code, "session_spawn_wider");
  });
  assert.deepEqual(fleet.children(), []);
  assert.equal(fleet.calls.includes("worker session.spawn.confirm"), false);
});

void test("a destination refuses host authority for a child of a sandboxed parent", async () => {
  const fleet = world({ sandboxed: true });
  const refused = await run(fleet, [
    "--json",
    ...SPAWN,
    "--host-authority",
    "--yes",
  ]);
  assert.equal(refused.code, 77);
  assert.equal(errorOf(refused.stderr).code, "session_spawn_wider");
  assert.deepEqual(fleet.children(), []);
  const sandboxedChild = await run(fleet, ["--json", ...SPAWN, "--yes"]);
  assert.equal(sandboxedChild.code, 0, sandboxedChild.stderr);
  assert.equal(fleet.children().length, 1);
});

void test("a parent that has ended spawns no child and no Node is asked to create one", async () => {
  const fleet = world({ state: "stopped" });
  const { code, stderr } = await run(fleet, ["--json", ...SPAWN, "--yes"]);
  assert.equal(code, 70);
  assert.match(errorOf(stderr).message, /has ended/u);
  assert.deepEqual(acts(fleet.calls), []);
});

void test("an unreachable Node creates nothing: the spawn cannot count the parent's children there, and the failure names it", async () => {
  const fleet = world({ unreachable: true });
  const { code, stderr } = await run(fleet, [
    "--json",
    "--node",
    "local",
    ...SPAWN,
    "--yes",
  ]);
  assert.equal(code, 69);
  assert.equal(errorOf(stderr).code, "node_unavailable");
  assert.match(
    errorOf(stderr).message,
    /^Node worker did not count the children/u,
  );
  assert.deepEqual(fleet.children(), []);
  assert.deepEqual(acts(fleet.calls), []);
});

void test("counts the parent's children on every Node but the destination, which adds its own, and its refusal names the cap", async () => {
  const fleet = world({ siblings: { local: 5, worker: 3 } });
  const { code, stderr } = await run(fleet, [
    "--json",
    ...SPAWN,
    ...HOST,
    "--yes",
  ]);
  assert.deepEqual(standingReads(fleet.calls).toSorted(), [
    "local session.spawn-caps.show",
    "local session.spawn-caps.show",
    "worker session.spawn-caps.show",
  ]);
  // The worker is the destination: it counts its own 3, the claim carries local's 5.
  assert.deepEqual(field(fleet.requests[0]?.parameters, "parent"), {
    children: { live: 5, total: 5 },
    depth: 0,
    hostAuthority: true,
    permission: "default",
    role: "worker",
    sessionId: parentId,
  });
  assert.equal(code, 70);
  assert.deepEqual(errorOf(stderr), {
    code: "spawn_fan_out_exceeded",
    message:
      "The spawn fan-out cap is 8 children per parent Session, and this Session has 8.",
    retryable: false,
  });
  assert.deepEqual(acts(fleet.calls), ["worker session.spawn.preview"]);
  assert.equal(fleet.children().length, 8);
});

void test("a preview confirmed after a child landed on another Node is refused, and the next preview names the concurrency cap (D-332)", async () => {
  // 2 live children on this machine's Node, 1 on the worker, cap 4.
  const fleet = world({ siblings: { local: 2, worker: 1 } });
  const previewed = await run(fleet, ["--json", ...SPAWN, "--dry-run"]);
  assert.equal(previewed.code, 0, previewed.stderr);
  const elsewhere = await run(fleet, [
    "--json",
    ...SPAWN.slice(0, 7),
    "--to-node",
    "local",
    "--command-id",
    "spawn_a",
    "--yes",
  ]);
  assert.equal(elsewhere.code, 0, elsewhere.stderr);
  const stale = await run(
    fleet,
    ["--json", "session", "spawn", "--confirm-stdin", "--to-node", "worker"],
    previewed.stdout,
  );
  assert.equal(stale.code, 70);
  assert.equal(errorOf(stale.stderr).code, "storage_conflict");
  assert.match(errorOf(stale.stderr).message, /; preview again\.$/u);
  assert.equal(fleet.calls.includes("worker session.spawn.confirm"), false);
  assert.equal(fleet.children().length, 4);
  const again = await run(fleet, ["--json", ...SPAWN, "--dry-run"]);
  assert.equal(again.code, 75);
  assert.equal(errorOf(again.stderr).code, "spawn_concurrency_exceeded");
});

void test("a Node that stops answering between the preview and the confirmation refuses the confirmation and names it", async () => {
  const fleet = world();
  const toLocal = SPAWN.map((word) => (word === "worker" ? "local" : word));
  const previewed = await run(fleet, ["--json", ...toLocal, "--dry-run"]);
  assert.equal(previewed.code, 0, previewed.stderr);
  fleet.reach.unreachable = true;
  const confirmed = await run(
    fleet,
    ["--json", "session", "spawn", "--confirm-stdin", "--to-node", "local"],
    previewed.stdout,
  );
  assert.equal(confirmed.code, 69);
  assert.equal(errorOf(confirmed.stderr).code, "node_unavailable");
  assert.match(
    errorOf(confirmed.stderr).message,
    /^Node worker did not count the children/u,
  );
  assert.equal(fleet.calls.includes("local session.spawn.confirm"), false);
  assert.deepEqual(fleet.children(), []);
});

/** A spawn on the worker confirmed in the same run, by `--yes` or by a person at the prompt, while `change` moves the count on this machine's Node between the two. */
const confirmAfter = async (
  path: "prompt" | "yes",
  change: (fleet: ReturnType<typeof world>) => void,
) => {
  const fleet = world({ siblings: { local: 2, worker: 1 } });
  if (path === "yes")
    fleet.hooks.afterPreview = () => {
      change(fleet);
    };
  const run_ =
    path === "yes"
      ? await run(fleet, ["--json", ...SPAWN, "--yes"])
      : await run(fleet, [...SPAWN], {
          prompt: () =>
            Effect.sync(() => {
              // The person reads the preview while the count moves.
              change(fleet);
              return "y";
            }),
        });
  return { fleet, run: run_ };
};

const refusedAsMoved = (
  { fleet, run: { code, stderr } }: Awaited<ReturnType<typeof confirmAfter>>,
  before: number,
) => {
  assert.equal(code, 70, stderr);
  assert.match(stderr, /since the preview counted .*; preview again\./u);
  assert.equal(fleet.calls.includes("worker session.spawn.confirm"), false);
  assert.equal(fleet.children().length, before);
};

void test("the confirmation re-reads the count on --yes and at the prompt alike, and refuses a count that moved (D-332)", async () => {
  // A child lands on this machine's Node between the preview and the confirmation.
  const runs = await Promise.all(
    (["yes", "prompt"] as const).map((path) =>
      confirmAfter(path, (fleet) => fleet.addChild("local")),
    ),
  );
  runs.forEach((ran) => {
    refusedAsMoved(ran, 4);
  });
});

void test("the confirmation refuses a count whose total moved while its live count did not: a child ended and another landed", async () => {
  refusedAsMoved(
    await confirmAfter("yes", (fleet) => {
      fleet.setState(`session_b${"0".repeat(31)}`, "stopped");
      fleet.addChild("local");
    }),
    4,
  );
});

void test("the confirmation refuses a count whose live count moved while its total did not: a child stopped", async () => {
  refusedAsMoved(
    await confirmAfter("yes", (fleet) => {
      fleet.setState(`session_b${"0".repeat(31)}`, "stopped");
    }),
    3,
  );
});

const workerChild = `session_c${"0".repeat(31)}`;
const RESUME_WORKER_CHILD = [
  "--json",
  "--node",
  "worker",
  "session",
  "resume",
  workerChild,
  "--expected-revision",
  "1",
] as const;

void test("a resumed child carries its parent's children on every Node but its own, read fresh, and is refused when its slot was taken (D-336)", async () => {
  // Cap 4: one child on the worker stopped, and a third live one landed on this machine's Node.
  const fleet = world({ siblings: { local: 2, worker: 2 } });
  fleet.setState(workerChild, "stopped");
  fleet.addChild("local");
  const refused = await run(fleet, [...RESUME_WORKER_CHILD]);
  fleet.setState(`session_b${"0".repeat(31)}`, "stopped");
  const resumed = await run(fleet, [...RESUME_WORKER_CHILD]);

  assert.equal(refused.code, 75, refused.stderr);
  assert.equal(errorOf(refused.stderr).code, "spawn_concurrency_exceeded");
  assert.deepEqual(standingReads(fleet.calls).slice(0, 2), [
    "local session.spawn-caps.show",
    "worker session.spawn-caps.show",
  ]);
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.deepEqual(
    fleet.resumes.map(({ parameters }) => parameters.parent),
    [
      { children: { live: 3, total: 3 }, sessionId: parentId },
      { children: { live: 2, total: 3 }, sessionId: parentId },
    ],
  );
});

void test("a resume refuses when a Node does not count the parent's children, naming it, and sends nothing", async () => {
  const fleet = world({ siblings: { local: 1, worker: 1 } });
  fleet.setState(`session_b${"0".repeat(31)}`, "stopped");
  fleet.reach.unreachable = true;
  const silent = await run(fleet, [
    "--json",
    "--node",
    "local",
    "session",
    "resume",
    `session_b${"0".repeat(31)}`,
    "--expected-revision",
    "1",
  ]);

  assert.equal(silent.code, 69, silent.stderr);
  assert.equal(errorOf(silent.stderr).code, "node_unavailable");
  assert.match(
    errorOf(silent.stderr).message,
    /^Node worker did not count the children/u,
  );
  assert.deepEqual(fleet.resumes, []);
});

void test("a Session with no parent, or a child still live, resumes without a claim or a count", async () => {
  const fleet = world({ siblings: { worker: 1 }, state: "stopped" });
  fleet.setState(workerChild, "recovering");
  const root = await run(fleet, [
    "--json",
    "session",
    "resume",
    parentId,
    "--expected-revision",
    "3",
  ]);
  const recovering = await run(fleet, [...RESUME_WORKER_CHILD]);

  assert.equal(root.code, 0, root.stderr);
  assert.equal(recovering.code, 0, recovering.stderr);
  assert.deepEqual(standingReads(fleet.calls), []);
  assert.deepEqual(
    fleet.resumes.map(({ parameters }) => parameters.parent),
    [undefined, undefined],
  );
});

void test("a child's depth comes from the Node that holds its parent", async () => {
  const fleet = world();
  const first = await run(fleet, ["--json", ...SPAWN, ...HOST, "--yes"]);
  assert.equal(first.code, 0, first.stderr);
  const child = String(envelope(first.stdout).result.result.sessionId);
  const grandchild = await run(fleet, [
    "--json",
    "session",
    "spawn",
    child,
    "--harness",
    EXECUTOR_IDS.codex,
    "--workspace",
    workspaceId,
    "--to-node",
    "local",
    "--command-id",
    "spawn_2",
    "--dry-run",
  ]);
  assert.equal(grandchild.code, 0, grandchild.stderr);
  assert.deepEqual(field(fleet.requests.at(-1)?.parameters, "parent"), {
    children: { live: 0, total: 0 },
    depth: 1,
    role: "worker",
    sessionId: child,
  });
});

void test("the parent's role comes from the Node that holds it, and a Node that reports none refuses the spawn (D-346)", async () => {
  const lead = world({ role: "orchestrator" });
  const previewed = await run(lead, ["--json", ...SPAWN, ...HOST, "--dry-run"]);
  assert.equal(previewed.code, 0, previewed.stderr);
  assert.equal(
    field(field(lead.requests[0]?.parameters, "parent"), "role"),
    "orchestrator",
  );
  const silent = world({ role: "none" });
  const refused = await run(silent, ["--json", ...SPAWN, ...HOST, "--dry-run"]);
  assert.notEqual(refused.code, 0);
  assert.equal(errorOf(refused.stderr).code, "resource_not_found");
  assert.deepEqual(silent.requests, []);
});

void test("a cancel with --children names the Node it could not ask and never reports its child stopped", async () => {
  const fleet = world();
  const spawned = await run(fleet, ["--json", ...SPAWN, "--yes"]);
  assert.equal(spawned.code, 0, spawned.stderr);
  const lost = world({ unreachable: true });
  const stopped = await run(lost, [
    "--json",
    "--node",
    "local",
    "session",
    "stop",
    parentId,
    "--expected-revision",
    "3",
    "--children",
  ]);
  assert.notEqual(stopped.code, 0);
  const output = envelope(stopped.stdout);
  assert.equal(output.ok, false);
  assert.deepEqual(
    (
      output.result.result.children as {
        error?: { code: string };
        node: string;
      }[]
    ).map(({ error, node }) => [node, error?.code]),
    [["worker", "node_unavailable"]],
  );
});

void test("a parent on the worker spawns a child on this machine's Node, and its cancel reaches the child there", async () => {
  const fleet = world({ holder: "worker" });
  const spawned = await run(fleet, [
    "--json",
    ...SPAWN.map((word) => (word === "worker" ? "local" : word)),
    ...HOST,
    "--yes",
  ]);
  assert.equal(spawned.code, 0, spawned.stderr);
  assert.deepEqual(
    fleet.requests.map(({ node }) => node),
    ["local", "local"],
  );
  assert.deepEqual(field(fleet.requests[0]?.parameters, "parent"), {
    ...rootStanding,
    hostAuthority: true,
    permission: "default",
    sessionId: parentId,
  });
  const child = String(envelope(spawned.stdout).result.result.sessionId);
  await run(fleet, ["session", "start", child, "--expected-revision", "1"]);
  assert.equal(fleet.running(), 1);
  const stopped = await run(fleet, [
    "session",
    "stop",
    parentId,
    "--expected-revision",
    "3",
    "--children",
  ]);
  assert.equal(stopped.code, 0, stopped.stderr);
  assert.equal(fleet.running(), 0);
});

void test("a spawn on the parent's own Node needs no --to-node", async () => {
  const fleet = world();
  const { code, stdout } = await run(fleet, [
    "--json",
    ...SPAWN.filter((word, index) => index < 7 || index > 8),
    "--yes",
  ]);
  assert.equal(code, 0);
  assert.equal(envelope(stdout).result.result.node, "local");
  assert.deepEqual(
    acts(fleet.calls).filter((call) => call.startsWith("worker ")),
    [],
  );
});

void test("session spawn refuses bad input before any request", async () => {
  const fleet = world();
  const runs = await Promise.all([
    run(fleet, [
      "session",
      "spawn",
      parentId,
      "--workspace",
      workspaceId,
      "--yes",
    ]),
    run(fleet, [
      "session",
      "spawn",
      parentId,
      "--harness",
      EXECUTOR_IDS.codex,
      "--yes",
    ]),
    run(fleet, [...SPAWN, "--permission", "untrusted", "--yes"]),
    run(fleet, [...SPAWN, "--host-authority", "--permission", "plan", "--yes"]),
    run(fleet, [
      "session",
      "spawn",
      "--harness",
      EXECUTOR_IDS.codex,
      "--workspace",
      workspaceId,
      "--yes",
    ]),
    run(fleet, [...SPAWN]),
    run(fleet, [...SPAWN, "--dry-run", "--yes"]),
    run(fleet, ["session", "spawn", parentId, "--confirm-stdin"], "{}"),
    run(
      fleet,
      ["session", "spawn", "--confirm-stdin", "--harness", EXECUTOR_IDS.codex],
      "{}",
    ),
  ]);
  assert.deepEqual(
    runs.map(({ code }) => code),
    runs.map(() => 64),
  );
  assert.deepEqual(acts(fleet.calls), []);
});
