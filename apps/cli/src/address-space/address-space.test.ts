import assert from "node:assert/strict";
import test from "node:test";

import type { RemoteNodeRecord } from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";

import {
  type CliDependencies,
  type CliDependencyResolver,
  type CliIo,
  makeCli,
} from "../index.js";
import type { CliNodeResult } from "../local-node/index.js";
import { testEnvironment } from "../testing/cli.js";

const at = "2026-10-01T00:00:00.000Z";
const routineId = `routine_${"a".repeat(32)}`;
const sessionId = `session_${"b".repeat(32)}`;
const projectId = `project_${"d".repeat(32)}`;
const workspaceId = `workspace_${"e".repeat(32)}`;
const terminalId = `terminal_${"f".repeat(32)}`;
const turnId = `turn_${"1".repeat(32)}`;
const approvalId = `approval_${"2".repeat(32)}`;

const routine = {
  confirmedBy: "actor_local_user",
  createdAt: at,
  id: routineId,
  name: "Quarter hour",
  nextFireAt: "2026-10-01T00:15:00.000Z",
  revision: "1",
  schedule: { expression: "*/15 * * * *", timezone: "UTC" },
  schemaVersion: "maia.routine/v1",
  state: "active",
  template: {
    executor: "claude-code",
    projectId: "project_01",
    prompt: "Triage the queue.",
  },
  updatedAt: at,
} as const;
const session = {
  createdAt: at,
  id: sessionId,
  projectId: "project_01",
  revision: "1",
  schemaVersion: 4,
  state: "idle",
  updatedAt: at,
  workspaceId: "workspace_01",
  workspaceRevision: "1",
} as const;
const turn = {
  createdAt: at,
  id: turnId,
  input: { text: "PING", type: "text" },
  revision: "1",
  schemaVersion: 1,
  sessionId,
  sessionRevision: "2",
  state: "queued",
  updatedAt: at,
} as const;
const approval = {
  approvalId,
  createdAt: at,
  executor: "codex-cli",
  expiresAt: "2026-10-01T00:10:00.000Z",
  forSessionOffered: false,
  kind: "command",
  requestDigest: `sha256:${"c".repeat(64)}`,
  revision: "1",
  schemaVersion: "maia.approval/v1",
  sessionId,
  status: "pending",
  summary: "npm test",
  turnId,
  workspaceId,
} as const;
const receipt = <TMethod extends string>(method: TMethod, id: string) =>
  ({
    actorId: "actor_local_user",
    aggregateRevision: "2",
    commandId: "command_01",
    createdAt: at,
    eventCursor: "4",
    method,
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id, type: id.split("_")[0] ?? "" },
    updatedAt: at,
  }) as const;

/** What one fake Node holds, whether it answers and where its list's next page starts. */
type FakeNode = {
  readonly held?: readonly string[];
  readonly nextCursor?: string;
  readonly reach?: "down" | "silent";
};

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

/**
 * One fake Node's operations; `calls` gets `<node> <operation>` for each call.
 * A `down` Node fails every call; a `silent` one never answers.
 */
const fakeNode = (
  name: string,
  { held = [], nextCursor, reach }: FakeNode,
  calls: string[],
): Partial<CliDependencies> => {
  const reply = <TValue>(
    operation: string,
    value: TValue | undefined,
  ): Effect.Effect<CliNodeResult<TValue>> =>
    reach === "silent"
      ? Effect.never
      : Effect.sync(() => {
          calls.push(`${name} ${operation}`);
          if (reach === "down")
            return {
              error: {
                code: "node_unavailable",
                message: `Node ${name} is unreachable.`,
                retryable: true,
              },
              ok: false,
            };
          return value === undefined
            ? {
                error: {
                  code: "resource_not_found",
                  message: "Not on this Node.",
                  retryable: false,
                },
                ok: false,
              }
            : { ok: true, value };
        });
  const holds = (id: string) => held.includes(id);
  const page = nextCursor === undefined ? {} : { nextCursor };
  /** A partial answer: it carries the fields `--json` output reads. */
  const answer = <TValue>(operation: string, id: string, value: object) =>
    reply(`${operation} ${id}`, holds(id) ? (value as TValue) : undefined);
  const heldOf = (kind: string) =>
    held.filter((id) => id.startsWith(`${kind}_`));
  return {
    archiveSession: (input) =>
      reply(
        `session.archive ${input.sessionId}`,
        holds(input.sessionId)
          ? {
              delivery: "new" as const,
              method: "session.archive" as const,
              receipt: receipt("session.archive", input.sessionId),
              session: { ...session, revision: "2", state: "stopped" as const },
            }
          : undefined,
      ),
    /** Any Node's stream is unavailable here: the call is what a test reads. */
    attachSession: (input) =>
      Effect.sync(() => {
        calls.push(`${name} session.attach ${input.sessionId}`);
        return {
          error: {
            code: "node_unavailable",
            message: "No stream in this test.",
            retryable: true,
          },
          ok: false,
        };
      }),
    configureWorkspaceExecution: (input) =>
      answer("workspace.execution.configure", input.workspaceId, {
        delivery: "new",
        receipt: receipt("workspace.execution.configure", input.workspaceId),
        resolution: {},
        workspace: { id: input.workspaceId, revision: "2" },
      }),
    confirmProjectGuard: (input) =>
      answer("project.guard.confirm", input.projectId, {
        method: "project.guard.confirm",
      }),
    confirmRoutineCreate: (input) =>
      answer("routine.create.confirm", input.template.projectId, {
        method: "routine.create.confirm",
      }),
    confirmRoutineDisable: (input) =>
      reply(
        `routine.disable.confirm ${input.routineId}`,
        holds(input.routineId)
          ? {
              delivery: "new" as const,
              method: "routine.disable.confirm" as const,
              receipt: receipt("routine.disable.confirm", input.routineId),
              routine: {
                ...routine,
                revision: "2",
                state: "disabled" as const,
              },
            }
          : undefined,
      ),
    createTerminal: (input) =>
      answer(
        [
          "terminal.create",
          ...(input.interactive === true && input.program !== undefined
            ? [input.program.name, ...input.program.argv]
            : []),
        ].join(" "),
        input.workspaceId,
        { accepted: true, method: "terminal.create" },
      ),
    getReceipt: (commandId) =>
      answer("receipt.get", commandId, {
        receipt: receipt("session.create", sessionId),
      }),
    listApprovals: (input) =>
      reply("approval.list", {
        items: held
          .filter((id) => id.startsWith("approval_"))
          .flatMap((id) => [
            { ...approval, approvalId: id },
            ...(input.pendingOnly === false
              ? [
                  {
                    ...approval,
                    approvalId: `${id}9`,
                    status: "denied" as const,
                  },
                ]
              : []),
          ]),
        method: "approval.list" as const,
      }),
    listProjects: () =>
      reply("project.list", {
        items: heldOf("project").map((id) => ({
          id,
          name: "app",
          revision: "1",
        })),
        method: "project.list",
        ...page,
      } as never),
    listRoutines: () =>
      reply("routine.list", {
        items: held
          .filter((id) => id.startsWith("routine_"))
          .map((id) => ({ ...routine, id })),
        method: "routine.list" as const,
        ...page,
      }),
    listSessions: () =>
      reply("session.list", {
        items: held
          .filter((id) => id.startsWith("session_"))
          .map((id) => ({ ...session, id })),
        method: "session.list" as const,
        ...page,
      }),
    listWorkspaces: (input) =>
      answer("workspace.list", input.projectId, {
        items: [],
        method: "workspace.list",
      }),
    pauseRoutine: (input) =>
      reply(
        `routine.pause ${input.routineId}`,
        holds(input.routineId)
          ? {
              delivery: "new" as const,
              method: "routine.pause" as const,
              receipt: receipt("routine.pause", input.routineId),
              routine: { ...routine, revision: "2", state: "paused" as const },
            }
          : undefined,
      ),
    planSessions: (input) =>
      answer("session.plan", input.projectId ?? input.workspaceId ?? "", {
        items: [],
        refusals: [],
        workspaceId,
      }),
    previewRoutineCreate: (input) =>
      answer("routine.create.preview", input.template.projectId, {
        method: "routine.create.preview",
      }),
    previewRoutineDisable: () => Effect.die(new Error("Not previewed here.")),
    readSessionHistory: (input) =>
      answer(
        "session.history.read",
        input.target.kind === "session" ? input.target.sessionId : "",
        { items: [] },
      ),
    requestTerminalController: (input) =>
      answer("terminal.controller.request", input.terminalId, {
        method: "terminal.controller.request",
      }),
    respondToApproval: (input) =>
      answer("approval.respond", input.approvalId, {
        approval: { ...approval, status: "approved" },
        commandId: input.commandId,
        delivery: "new",
        method: "approval.respond",
      }),
    runSessions: () => reply("session.run", []),
    sendTurn: (input) =>
      answer("turn.send", input.sessionId, {
        delivery: "new",
        method: "turn.send",
        receipt: receipt("turn.send", turnId),
        turn,
      }),
    showApproval: (input) =>
      answer("approval.show", input.approvalId, {
        approval,
        method: "approval.show",
      }),
    showProject: (id) => answer("project.show", id, { method: "project.show" }),
    showRoutine: (input) =>
      reply(
        `routine.show ${input.routineId}`,
        holds(input.routineId)
          ? { fires: [], method: "routine.show" as const, routine }
          : undefined,
      ),
    showSession: (id) =>
      reply(
        `session.show ${id}`,
        holds(id) ? { method: "session.show" as const, session } : undefined,
      ),
    showTerminal: (id) =>
      answer("terminal.show", id, { method: "terminal.show" }),
    showTurn: (id) => answer("turn.show", id, { method: "turn.show", turn }),
    showWorkspace: (id) =>
      answer("workspace.show", id, { method: "workspace.show" }),
    stopSession: (input) =>
      reply(
        `session.stop ${input.sessionId}`,
        holds(input.sessionId)
          ? {
              delivery: "new" as const,
              method: "session.stop" as const,
              receipt: receipt("session.stop", input.sessionId),
              session: { ...session, revision: "2", state: "stopped" as const },
            }
          : undefined,
      ),
    waitTurns: (input) =>
      answer("turn.wait", input.turnIds[0] ?? "", {
        method: "turn.wait",
        satisfied: true,
        turns: [{ ...turn, revision: "2", state: "completed" }],
      }),
  };
};

/**
 * A fleet: this machine's Node (`local`) and the remote Nodes it registered.
 * `registry` names the registered Nodes, by default every fake but `local`,
 * or is the error the local Node answers `node.remote.list` with.
 */
const fleet = (
  nodes: Readonly<Record<string, FakeNode>>,
  registry:
    | readonly string[]
    | { readonly code: string; readonly message: string } = Object.keys(
    nodes,
  ).filter((name) => name !== "local"),
) => {
  const calls: string[] = [];
  const bound = new Map(
    Object.entries(nodes).map(([name, node]) => [
      name,
      fakeNode(name, node, calls),
    ]),
  );
  /** A fake answers the operations these commands call; any other is a defect. */
  const resolver: CliDependencyResolver = (_profile, remote) =>
    (remote === undefined
      ? {
          ...bound.get("local"),
          listRemoteNodes: () =>
            Effect.sync(() => {
              calls.push("local node.remote.list");
              return "code" in registry
                ? { error: { ...registry, retryable: false }, ok: false }
                : {
                    ok: true,
                    value: {
                      method: "node.remote.list",
                      nodes: registry.map(record),
                    },
                  };
            }),
        }
      : (bound.get(remote.name) ?? {})) as CliDependencies;
  return { calls, resolver };
};

/** What an invocation reads: its environment variables and any piped JSON. */
type Inputs = {
  readonly environment?: readonly (readonly [string, string])[];
  readonly stdin?: unknown;
};

/** Runs one invocation with no ambient environment: its exit code and output. */
const invoke = (
  resolver: CliDependencyResolver,
  argv: readonly string[],
  { environment = [], stdin }: Inputs = {},
) => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => stderr.push(text),
    ...(stdin === undefined
      ? {}
      : { stdin: () => Effect.succeed(JSON.stringify(stdin)) }),
    stdout: (text) => stdout.push(text),
  };
  return makeCli(resolver)(argv, "0.0.0", io).pipe(
    Effect.provide(testEnvironment(environment)),
    Effect.map((code) => ({
      code,
      stderr: stderr.join(""),
      stdout: stdout.join(""),
    })),
  );
};

type Output = Effect.Success<ReturnType<typeof invoke>>;

const run = (
  resolver: CliDependencyResolver,
  argv: readonly string[],
  inputs?: Inputs,
) => Effect.runPromise(invoke(resolver, argv, inputs));

/** The JSON error a refused command writes. */
type Refusal = {
  readonly error: { readonly code: string; readonly message: string };
  readonly nodes?: unknown;
};
const refusal = (stderr: string) => JSON.parse(stderr) as Refusal;

const pause = [
  "routine",
  "pause",
  routineId,
  "--expected-revision",
  "1",
  "--command-id",
  "command_01",
] as const;
const stop = [
  "session",
  "stop",
  sessionId,
  "--expected-revision",
  "1",
  "--command-id",
  "command_01",
] as const;

const otherRoutine = `routine_${"c".repeat(32)}`;

void test("an exact ID routes a mutation to the one Node that holds it", async () => {
  const { calls, resolver } = fleet({
    alpha: { held: [routineId] },
    beta: {},
    local: {},
  });
  const output = await run(resolver, ["--json", ...pause]);
  assert.equal(output.code, 0);
  assert.deepEqual(calls.toSorted(), [
    `alpha routine.pause ${routineId}`,
    `alpha routine.show ${routineId}`,
    `beta routine.show ${routineId}`,
    "local node.remote.list",
    `local routine.show ${routineId}`,
  ]);
  const json = JSON.parse(output.stdout) as {
    readonly ok: boolean;
    readonly resolved: unknown;
    readonly result: { readonly command: string };
  };
  assert.equal(json.ok, true);
  assert.deepEqual(json.resolved, [
    {
      argument: "--node",
      id: "alpha",
      kind: "node",
      match: "id",
      reference: routineId,
    },
  ]);
  assert.equal(json.result.command, "routine.pause");
  assert.equal(output.stderr, "");
});

void test("an exact-ID read selects one Node like a mutation, and says which in text", async () => {
  const { calls, resolver } = fleet({
    alpha: {},
    local: { held: [sessionId] },
  });
  const shown = await run(resolver, ["session", "show", sessionId]);
  assert.equal(shown.code, 0);
  assert.equal(shown.stderr, `node: local (holds ${sessionId})\n`);
  calls.length = 0;
  const stopped = await run(resolver, [...stop]);
  assert.equal(stopped.code, 0);
  const archive = ["session", "archive", sessionId, "--expected-revision", "1"];
  const archived = await run(resolver, archive);
  assert.equal(archived.code, 0);
  assert.deepEqual(
    calls.filter((call) => /session\.(?:archive|stop)/u.test(call)),
    [`local session.stop ${sessionId}`, `local session.archive ${sessionId}`],
  );
});

void test("a name or prefix is no exact ID: it resolves on this machine's Node, no other Node is asked, and a not-found says so", async () => {
  const { calls, resolver } = fleet({ alpha: {}, local: {} });
  const output = await run(resolver, ["--json", "session", "show", "build"]);
  assert.equal(output.code, 66);
  assert.deepEqual(calls, [
    "local node.remote.list",
    "local session.show build",
  ]);
  const hint =
    "Names and prefixes resolve on this machine's Node; pass --node <name> or use an exact ID.";
  assert.equal((JSON.parse(output.stderr) as { hint?: string }).hint, hint);
  const text = await run(resolver, ["project", "show", "beta"]);
  assert.equal(text.code, 66);
  assert.equal(text.stderr, `maia: Not on this Node.\n${hint}\n`);
});

void test("without remote Nodes, or with --node, a name's not-found adds no hint", async () => {
  const alone = fleet({ local: {} });
  const bare = await run(alone.resolver, [
    "--json",
    "session",
    "show",
    "build",
  ]);
  const named = fleet({ alpha: {}, local: {} });
  const narrowed = await run(named.resolver, [
    "--json",
    "--node",
    "alpha",
    "session",
    "show",
    "build",
  ]);
  assert.deepEqual(
    [bare, narrowed].map(({ code, stderr }) => [
      code,
      (JSON.parse(stderr) as { hint?: string }).hint,
    ]),
    [
      [66, undefined],
      [66, undefined],
    ],
  );
  assert.deepEqual(named.calls, ["alpha session.show build"]);
});

void test("a malformed routed command is a usage error before any Node is asked", async () => {
  const { calls, resolver } = fleet({
    alpha: { held: [routineId] },
    local: {},
  });
  const output = await run(resolver, ["--json", ...pause, "--bogus"]);
  assert.equal(output.code, 64);
  assert.equal(refusal(output.stderr).error.code, "invalid_argument");
  assert.deepEqual(calls, []);
});

void test("an ID two Nodes hold is refused for a mutation and a read alike, naming both", async () => {
  const { calls, resolver } = fleet({
    alpha: { held: [routineId] },
    beta: { held: [routineId] },
    local: {},
  });
  const mutation = await run(resolver, ["--json", ...pause]);
  assert.equal(mutation.code, 64);
  assert.equal(mutation.stdout, "");
  assert.deepEqual(JSON.parse(mutation.stderr), {
    error: {
      code: "node_ambiguous",
      message: `${routineId} is on 2 Nodes: alpha, beta. Pass --node <name> to choose one.`,
      retryable: false,
    },
    nodes: [
      { node: "local", state: "absent" },
      { node: "alpha", state: "holds" },
      { node: "beta", state: "holds" },
    ],
    ok: false,
  });
  assert.ok(!calls.some((call) => call.includes("routine.pause")));
  const read = await run(resolver, ["--json", "routine", "show", routineId]);
  assert.equal(read.code, 64);
  assert.equal(read.stdout, "");
  assert.equal(refusal(read.stderr).error.code, "node_ambiguous");
});

void test("an ID no Node holds is resource_not_found", async () => {
  const { resolver } = fleet({ alpha: {}, local: {} });
  const output = await run(resolver, ["--json", "session", "show", sessionId]);
  assert.equal(output.code, 66);
  const json = refusal(output.stderr);
  assert.equal(json.error.code, "resource_not_found");
  assert.equal(json.error.message, `No Node holds ${sessionId}.`);
  assert.deepEqual(json.nodes, [
    { node: "local", state: "absent" },
    { node: "alpha", state: "absent" },
  ]);
});

void test("one unreachable Node makes an exact-ID mutation refuse even though another Node holds the ID", async () => {
  const { calls, resolver } = fleet({
    alpha: { held: [routineId] },
    beta: { reach: "down" },
    local: {},
  });
  const json = await run(resolver, ["--json", ...pause]);
  assert.equal(json.code, 69);
  assert.deepEqual(refusal(json.stderr).error, {
    code: "node_unavailable",
    message: `${routineId} could be on a Node that did not answer: beta (Node beta is unreachable.). Retry, or pass --node <name>.`,
    retryable: true,
  });
  const text = await run(resolver, [...pause]);
  assert.equal(text.code, 69);
  assert.match(text.stderr, /did not answer: beta .*pass --node <name>\./u);
  assert.ok(!calls.some((call) => call.includes("routine.pause")));
});

void test("Nodes that could hold the ID and fail to answer refuse the mutation, each named", async () => {
  const { calls, resolver } = fleet({
    alpha: { held: [routineId] },
    beta: { reach: "down" },
    gamma: { reach: "down" },
    local: {},
  });
  const output = await run(resolver, ["--json", ...pause]);
  assert.equal(output.code, 69);
  const json = JSON.parse(output.stderr) as Refusal & {
    readonly error: { readonly retryable: boolean };
  };
  assert.equal(json.error.code, "node_unavailable");
  assert.equal(json.error.retryable, true);
  assert.equal(
    json.error.message,
    `${routineId} could be on a Node that did not answer: beta (Node beta is unreachable.), gamma (Node gamma is unreachable.). Retry, or pass --node <name>.`,
  );
  assert.deepEqual(json.nodes, [
    { node: "local", state: "absent" },
    { node: "alpha", state: "holds" },
    { node: "beta", state: "unavailable" },
    { node: "gamma", state: "unavailable" },
  ]);
  assert.ok(!calls.some((call) => call.includes("routine.pause")));
});

void test("a Node silent for 12 seconds refuses the mutation, naming it", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { calls, resolver } = fleet({
        alpha: { held: [routineId] },
        beta: { reach: "silent" },
        local: {},
      });
      const fiber = yield* Effect.forkChild(
        invoke(resolver, ["--json", ...pause]),
      );
      yield* TestClock.adjust("12 seconds");
      const output = yield* Fiber.join(fiber);
      assert.equal(output.code, 69);
      assert.match(
        refusal(output.stderr).error.message,
        /did not answer: beta \(Node beta did not answer within 12s\.\)\./u,
      );
      assert.ok(!calls.some((call) => call.includes("routine.pause")));
    }).pipe(Effect.provide(TestClock.layer())),
  ));

void test("when this machine's Node cannot list the registry, a mutation refuses", async () => {
  const { calls, resolver } = fleet(
    { alpha: { held: [routineId] }, local: {} },
    { code: "node_unavailable", message: "The local Node is not running." },
  );
  const output = await run(resolver, ["--json", ...pause]);
  assert.equal(output.code, 69);
  assert.equal(refusal(output.stderr).error.code, "node_unavailable");
  assert.deepEqual(calls, ["local node.remote.list"]);
});

void test("a local Node without the registry has no remote Node, so it alone takes the command", async () => {
  const { calls, resolver } = fleet(
    { alpha: { held: [routineId] }, local: { held: [routineId] } },
    { code: "unsupported_method", message: "Unknown method." },
  );
  const paused = await run(resolver, [...pause]);
  assert.equal(paused.code, 0);
  assert.deepEqual(calls, [
    "local node.remote.list",
    `local routine.pause ${routineId}`,
  ]);
});

void test("--node narrows a mutation and an exact-ID read to one Node, asking no other", async () => {
  const { calls, resolver } = fleet({
    alpha: { held: [routineId] },
    beta: { held: [routineId], reach: "down" },
    local: { held: [routineId] },
  });
  const remote = await run(resolver, ["--node", "alpha", ...pause]);
  assert.equal(remote.code, 0);
  const local = await run(resolver, ["--node", "local", ...pause]);
  assert.equal(local.code, 0);
  const read = await run(resolver, [
    "--node",
    "alpha",
    "routine",
    "show",
    routineId,
  ]);
  assert.equal(read.code, 0);
  assert.equal(read.stderr, "");
  assert.deepEqual(calls, [
    `alpha routine.pause ${routineId}`,
    `local routine.pause ${routineId}`,
    `alpha routine.show ${routineId}`,
  ]);
});

void test("MAIA_NODE narrows like --node", async () => {
  const { calls, resolver } = fleet({
    alpha: { held: [routineId] },
    local: { held: [routineId] },
  });
  const output = await run(resolver, ["--json", ...pause], {
    environment: [["MAIA_NODE", "alpha"]],
  });
  assert.equal(output.code, 0);
  assert.deepEqual(calls, [`alpha routine.pause ${routineId}`]);
});

void test("a launched Session's credential addresses its own Node alone", async () => {
  const { calls, resolver } = fleet({
    alpha: { held: [sessionId] },
    local: {},
  });
  const output = await run(resolver, ["--json", "session", "show", sessionId], {
    environment: [["MAIA_SESSION_CREDENTIAL", "credential"]],
  });
  assert.equal(output.code, 66);
  assert.deepEqual(calls, [`local session.show ${sessionId}`]);
});

void test("a piped disable preview confirms on the Node that holds its Routine", async () => {
  const { calls, resolver } = fleet({
    alpha: {},
    beta: { held: [routineId] },
    local: {},
  });
  const preview = {
    actorId: "actor_local_user",
    commandId: "command_01",
    expectedRevision: "1",
    expiresAt: "2026-10-01T00:00:30.000Z",
    inputDigest: `sha256:${"b".repeat(64)}`,
    issuedAt: at,
    method: "routine.disable.preview",
    name: routine.name,
    proof: "p".repeat(43),
    routineId,
  };
  const output = await run(
    resolver,
    ["--json", "routine", "disable", "--confirm-stdin"],
    { stdin: preview },
  );
  assert.equal(output.code, 0);
  const confirmed = JSON.parse(output.stdout) as {
    readonly resolved: readonly { readonly id: string }[];
  };
  assert.equal(confirmed.resolved[0]?.id, "beta");
  assert.deepEqual(
    calls.filter((call) => call.includes("routine.disable")),
    [`beta routine.disable.confirm ${routineId}`],
  );
});

void test("a list without --node merges every Node and labels each row, in JSON and text", async () => {
  const { resolver } = fleet({
    alpha: { held: [otherRoutine], nextCursor: "cursor_alpha" },
    local: { held: [routineId] },
  });
  const json = await run(resolver, ["--json", "routine", "list"]);
  assert.equal(json.code, 0);
  assert.deepEqual(JSON.parse(json.stdout), {
    ok: true,
    result: {
      command: "routine.list",
      result: {
        items: [
          { ...routine, node: "local" },
          { ...routine, id: otherRoutine, node: "alpha" },
        ],
        method: "routine.list",
        nodes: [
          { node: "local", reachability: "reachable" },
          {
            nextCursor: "cursor_alpha",
            node: "alpha",
            reachability: "reachable",
          },
        ],
      },
    },
  });
  const text = await run(resolver, ["routine", "list"]);
  assert.equal(text.code, 0);
  assert.match(text.stdout, /^NODE {3}ROUTINE /u);
  assert.match(text.stdout, /\nlocal {2}routine_a+ /u);
  assert.match(text.stdout, /\nalpha {2}routine_c+ /u);
  assert.match(text.stdout, /\nnext: --node alpha --after cursor_alpha\n$/u);
});

void test("a Node that does not answer a merged list shows as unknown with its error, and the exit is its failure's", async () => {
  const { resolver } = fleet({
    alpha: { reach: "down" },
    local: { held: [sessionId] },
  });
  const json = await run(resolver, [
    "--json",
    "session",
    "list",
    "--all-nodes",
  ]);
  assert.equal(json.code, 69);
  assert.deepEqual(JSON.parse(json.stdout), {
    error: {
      code: "node_unavailable",
      message: "Node alpha is unreachable.",
      retryable: true,
    },
    ok: false,
    result: {
      command: "session.list",
      result: {
        items: [{ ...session, node: "local" }],
        method: "session.list",
        nodes: [
          { node: "local", reachability: "reachable" },
          {
            error: {
              code: "node_unavailable",
              message: "Node alpha is unreachable.",
              retryable: true,
            },
            node: "alpha",
            reachability: "unknown",
          },
        ],
      },
    },
  });
  const text = await run(resolver, ["session", "list", "--all"]);
  assert.equal(text.code, 69);
  assert.match(text.stdout, /^NODE {3}SESSION /u);
  assert.match(
    text.stdout,
    /\nunknown: alpha: Node alpha is unreachable\.\n$/u,
  );
  assert.equal(text.stderr, "");
});

void test("a Node silent for 12 seconds shows as unknown in a merged list, and the others still list", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { resolver } = fleet({
        alpha: { reach: "silent" },
        local: { held: [sessionId] },
      });
      const fiber = yield* Effect.forkChild(
        invoke(resolver, ["session", "list", "--all-nodes"]),
      );
      yield* TestClock.adjust("12 seconds");
      const output = yield* Fiber.join(fiber);
      assert.equal(output.code, 69);
      assert.match(output.stdout, /\nlocal {2}session_b+ /u);
      assert.match(
        output.stdout,
        /\nunknown: alpha: Node alpha did not answer within 12s\.\n$/u,
      );
    }).pipe(Effect.provide(TestClock.layer())),
  ));

void test("--node narrows a list to that Node's own result, unlabeled", async () => {
  const { calls, resolver } = fleet({
    alpha: { held: [otherRoutine], nextCursor: "cursor_alpha" },
    local: { held: [routineId] },
  });
  const output = await run(resolver, [
    "--json",
    "--node",
    "alpha",
    "routine",
    "list",
    "--after",
    "cursor_1",
  ]);
  assert.equal(output.code, 0);
  assert.deepEqual(JSON.parse(output.stdout), {
    ok: true,
    result: {
      command: "routine.list",
      result: {
        items: [{ ...routine, id: otherRoutine }],
        method: "routine.list",
        nextCursor: "cursor_alpha",
      },
    },
  });
  assert.deepEqual(calls, ["alpha routine.list"]);
});

void test("with no remote Node registered, a list keeps its own shape and pages as before", async () => {
  const { resolver } = fleet(
    { local: { held: [sessionId], nextCursor: "9" } },
    [],
  );
  const output = await run(resolver, [
    "--json",
    "session",
    "list",
    "--all",
    "--after",
    "5",
  ]);
  assert.equal(output.code, 0);
  assert.deepEqual(JSON.parse(output.stdout), {
    ok: true,
    result: {
      command: "session.list",
      result: {
        items: [session],
        method: "session.list",
        nextCursor: "9",
      },
    },
  });
});

void test("with several Nodes, a cursor pages one Node, so --after needs --node", async () => {
  const { calls, resolver } = fleet({ alpha: {}, local: {} });
  const output = await run(resolver, [
    "--json",
    "routine",
    "list",
    "--after",
    "cursor_alpha",
  ]);
  assert.equal(output.code, 64);
  assert.equal(refusal(output.stderr).error.code, "invalid_argument");
  assert.deepEqual(calls, ["local node.remote.list"]);
});

void test("a remote Node registered as 'local' refuses, since the name is this machine's Node", async () => {
  const { calls, resolver } = fleet({ local: { held: [routineId] } }, [
    "local",
  ]);
  const output = await run(resolver, ["--json", ...pause]);
  assert.equal(output.code, 64);
  assert.match(
    refusal(output.stderr).error.message,
    /^A remote Node is registered as 'local'/u,
  );
  assert.deepEqual(calls, ["local node.remote.list"]);
});

/** The Node the last `resolved` entry names, from a command's JSON. */
const routedTo = (stdout: string) =>
  (
    JSON.parse(stdout) as {
      readonly resolved?: readonly { readonly id: string }[];
    }
  ).resolved?.at(-1)?.id;

void test("an exact Project, Workspace or terminal ID selects the one Node that holds it, for a read and a mutation", async () => {
  const { calls, resolver } = fleet({
    alpha: { held: [projectId] },
    beta: { held: [workspaceId] },
    local: { held: [terminalId] },
  });
  const cases = [
    [["project", "show", projectId], "alpha"],
    [["workspace", "show", workspaceId], "beta"],
    [
      [
        "workspace",
        "execution",
        "clear",
        workspaceId,
        "--expected-revision",
        "1",
        "--command-id",
        "command_01",
      ],
      "beta",
    ],
    [
      [
        "terminal",
        "controller",
        "request",
        "create",
        "--terminal",
        terminalId,
        "--terminal-generation",
        "1",
        "--lease-ms",
        "1000",
        "--command-id",
        "command_01",
      ],
      "local",
    ],
  ] as const;
  await Effect.runPromise(
    Effect.forEach(cases, ([argv, node]) =>
      Effect.map(invoke(resolver, ["--json", ...argv]), (output) => {
        assert.equal(output.code, 0, argv.join(" "));
        assert.equal(routedTo(output.stdout), node, argv.join(" "));
      }),
    ),
  );
  assert.deepEqual(
    calls.filter((call) => /configure|controller/u.test(call)),
    [
      `beta workspace.execution.configure ${workspaceId}`,
      `local terminal.controller.request ${terminalId}`,
    ],
  );
});

void test("terminal create runs on the Node that holds its Workspace and keeps every token after '--' for the program", async () => {
  const { calls, resolver } = fleet({
    alpha: { held: [workspaceId] },
    local: { held: [] },
  });
  const output = await Effect.runPromise(
    invoke(resolver, [
      "--json",
      "terminal",
      "create",
      "--workspace",
      workspaceId,
      "--interactive",
      "--command-id",
      "command_01",
      "--",
      "codex",
      "--model",
      "m",
      "--json",
    ]),
  );
  assert.equal(output.code, 0);
  assert.equal(routedTo(output.stdout), "alpha");
  assert.deepEqual(
    calls.filter((call) => call.includes("terminal.create")),
    [`alpha terminal.create codex --model m --json ${workspaceId}`],
  );
});

void test("a Project ID two Nodes hold, or a Workspace ID a silent Node could hold, refuses; --node settles it", async () => {
  const { calls, resolver } = fleet({
    alpha: { held: [projectId, workspaceId] },
    beta: { held: [projectId], reach: "down" },
    gamma: { held: [projectId] },
    local: {},
  });
  const shared = await run(resolver, ["--json", "project", "show", projectId]);
  assert.equal(shared.code, 64);
  assert.equal(refusal(shared.stderr).error.code, "node_ambiguous");
  const silent = await run(resolver, [
    "--json",
    "workspace",
    "show",
    workspaceId,
  ]);
  assert.equal(silent.code, 69);
  assert.match(
    refusal(silent.stderr).error.message,
    /did not answer: beta \(Node beta is unreachable\.\)\. Retry, or pass --node <name>\./u,
  );
  calls.length = 0;
  const narrowed = await run(resolver, [
    "--json",
    "--node",
    "alpha",
    "workspace",
    "show",
    workspaceId,
  ]);
  assert.equal(narrowed.code, 0);
  assert.deepEqual(calls, [`alpha workspace.show ${workspaceId}`]);
});

void test("a list scoped to an exact Project reads the Node that holds it alone, in that Node's own shape", async () => {
  const { calls, resolver } = fleet({
    alpha: { held: [projectId, otherRoutine, sessionId] },
    local: { held: [routineId] },
  });
  const families = ["workspace", "routine", "session"] as const;
  await Effect.runPromise(
    Effect.forEach(families, (family) =>
      Effect.map(
        invoke(resolver, ["--json", family, "list", "--project", projectId]),
        (output) => {
          assert.equal(output.code, 0, family);
          const { result } = JSON.parse(output.stdout) as {
            readonly result: { readonly result: object };
          };
          assert.ok(!("nodes" in result.result), family);
          assert.equal(routedTo(output.stdout), "alpha");
        },
      ),
    ),
  );
  assert.deepEqual(
    calls.filter((call) => call.includes(".list")),
    [
      "local node.remote.list",
      `alpha workspace.list ${projectId}`,
      "local node.remote.list",
      "alpha routine.list",
      "local node.remote.list",
      "alpha session.list",
    ],
  );
});

void test("project list merges every Node and labels each row, in JSON and text", async () => {
  const localProject = `project_${"0".repeat(32)}`;
  const { resolver } = fleet({
    alpha: { held: [projectId], nextCursor: "7" },
    local: { held: [localProject] },
  });
  const json = await run(resolver, ["--json", "project", "list"]);
  assert.equal(json.code, 0);
  assert.deepEqual(JSON.parse(json.stdout), {
    ok: true,
    result: {
      command: "project.list",
      result: {
        items: [
          { id: localProject, name: "app", node: "local", revision: "1" },
          { id: projectId, name: "app", node: "alpha", revision: "1" },
        ],
        method: "project.list",
        nodes: [
          { node: "local", reachability: "reachable" },
          { nextCursor: "7", node: "alpha", reachability: "reachable" },
        ],
      },
    },
  });
  const text = await run(resolver, ["project", "list"]);
  assert.equal(text.code, 0);
  assert.match(text.stdout, /^NODE {3}PROJECT /u);
  assert.match(text.stdout, /\nalpha {2}project_d+ /u);
  assert.match(text.stdout, /\nnext: --node alpha --after 7\n$/u);
});

/** A guard preview piped back to `--confirm-stdin`, as `--json --dry-run` printed it. */
const guardPreview = {
  actorId: "actor_local_user",
  approvalGrants: { coordinator: "none" },
  commandId: "command_01",
  current: {
    approvalGrants: { coordinator: "none" },
    limits: {
      maxDepth: 1,
      maxLeasesPerSession: 8,
      maxLiveChildren: 8,
      maxMessagesPerMinute: 60,
    },
    projectId,
    revision: "0",
    schemaVersion: "maia.session-guard/v1",
    source: "default",
  },
  expectedRevision: "0",
  expiresAt: "2026-10-01T00:00:30.000Z",
  inputDigest: `sha256:${"b".repeat(64)}`,
  issuedAt: at,
  limits: {
    maxDepth: 2,
    maxLeasesPerSession: 8,
    maxLiveChildren: 4,
    maxMessagesPerMinute: 120,
  },
  method: "project.guard.preview",
  projectId,
  proof: "p".repeat(43),
};

void test("a piped guard preview confirms on the Node that holds its Project", async () => {
  const { calls, resolver } = fleet({
    alpha: {},
    beta: { held: [projectId] },
    local: {},
  });
  const output = await run(
    resolver,
    ["--json", "project", "guard", "set", "--confirm-stdin"],
    { stdin: guardPreview },
  );
  assert.equal(output.code, 0);
  assert.equal(routedTo(output.stdout), "beta");
  assert.deepEqual(
    calls.filter((call) => call.includes("project.guard")),
    [`beta project.guard.confirm ${projectId}`],
  );
});

/** A routine's input on standard input, naming the Project its fires start Sessions in. */
const routineInput = {
  commandId: "command_create",
  name: "Quarter hour",
  schedule: { expression: "*/15 * * * *", timezone: "UTC" },
  template: { executor: "claude-code", projectId, prompt: "Triage the queue." },
} as const;
const previewRoutine = [
  "--json",
  "routine",
  "create",
  "--input-stdin",
] as const;

void test("routine create previews and confirms on the Node that holds its input's Project", async () => {
  const { calls, resolver } = fleet({
    alpha: {},
    beta: { held: [projectId] },
    local: {},
  });
  const previewed = await run(resolver, [...previewRoutine, "--dry-run"], {
    stdin: routineInput,
  });
  assert.equal(previewed.code, 0);
  assert.equal(routedTo(previewed.stdout), "beta");
  const preview = {
    ...routineInput,
    actorId: "actor_local_user",
    expiresAt: "2026-10-01T00:00:30.000Z",
    inputDigest: `sha256:${"b".repeat(64)}`,
    issuedAt: at,
    method: "routine.create.preview",
    nextFires: ["2026-10-01T00:15:00.000Z"],
    proof: "p".repeat(43),
    routineId,
  };
  const confirmed = await run(
    resolver,
    ["--json", "routine", "create", "--confirm-stdin"],
    {
      stdin: {
        ok: true,
        result: { command: "routine.create.preview", result: preview },
      },
    },
  );
  assert.equal(confirmed.code, 0);
  assert.equal(routedTo(confirmed.stdout), "beta");
  assert.deepEqual(
    calls.filter((call) => call.includes("routine.create")),
    [
      `beta routine.create.preview ${projectId}`,
      `beta routine.create.confirm ${projectId}`,
    ],
  );
});

void test("a routine input whose Project a silent Node could hold refuses, naming it; --node settles it", async () => {
  const { calls, resolver } = fleet({
    alpha: { held: [projectId] },
    beta: { reach: "down" },
    local: {},
  });
  const refused = await run(resolver, [...previewRoutine, "--dry-run"], {
    stdin: routineInput,
  });
  assert.equal(refused.code, 69);
  assert.match(
    refusal(refused.stderr).error.message,
    /did not answer: beta \(Node beta is unreachable\.\)/u,
  );
  assert.equal(
    calls.some((call) => call.includes("routine.create")),
    false,
  );
  calls.length = 0;
  const narrowed = await run(
    resolver,
    ["--node", "alpha", ...previewRoutine, "--dry-run"],
    { stdin: routineInput },
  );
  assert.equal(narrowed.code, 0);
  assert.deepEqual(calls, [`alpha routine.create.preview ${projectId}`]);
});

void test("session create --project starts its Sessions on the Node that holds the Project", async () => {
  const { calls, resolver } = fleet({
    alpha: { held: [projectId] },
    local: {},
  });
  const output = await run(resolver, [
    "--json",
    "session",
    "create",
    "--project",
    projectId,
    "--executor",
    "codex-cli",
    "--message",
    "Fix the build",
  ]);
  assert.equal(output.code, 0);
  assert.equal(routedTo(output.stdout), "alpha");
  assert.deepEqual(
    calls.filter((call) => call.startsWith("alpha session.")),
    [`alpha session.plan ${projectId}`, "alpha session.run"],
  );
});

void test("a stdin stream that breaks fails routine create with its own usage error, before any Node is asked", async () => {
  const { calls, resolver } = fleet({
    alpha: { held: [projectId] },
    local: {},
  });
  const written: string[] = [];
  const io: CliIo = {
    stderr: (text) => written.push(text),
    stdin: () => Effect.die(new Error("The pipe was reset.")),
    stdout: (text) => written.push(text),
  };
  const code = await Effect.runPromise(
    makeCli(resolver)([...previewRoutine, "--dry-run"], "0.0.0", io).pipe(
      Effect.provide(testEnvironment([])),
    ),
  );
  assert.equal(code, 64);
  assert.equal(
    refusal(written.join("")).error.message,
    "The routine input is invalid.",
  );
  assert.deepEqual(calls, []);
});

void test("a piped guard preview whose Project is no exact ID confirms on this machine's Node, asking no other", async () => {
  const { calls, resolver } = fleet({ alpha: {}, local: {} });
  const output = await run(
    resolver,
    ["--json", "project", "guard", "set", "--confirm-stdin"],
    { stdin: { ...guardPreview, projectId: "project_01" } },
  );
  assert.equal(output.code, 66);
  assert.deepEqual(calls, [
    "local node.remote.list",
    "local project.guard.confirm project_01",
  ]);
});

void test("the agent loop follows a remote Session by its exact IDs: turn send, wait and show, history read", async () => {
  const { calls, resolver } = fleet({
    alpha: { held: [sessionId, turnId] },
    beta: {},
    local: {},
  });
  const loop = [
    [
      ["turn", "send", "--session", sessionId, "--prompt-stdin"],
      "--expected-revision",
      "2",
    ],
    ["turn", "wait", turnId],
    ["turn", "show", turnId],
    ["history", "read", sessionId],
  ].map((words) => ["--json", "session", ...words.flat()]);
  const outputs = await loop.reduce<Promise<readonly Output[]>>(
    async (done, argv) => [
      ...(await done),
      await run(resolver, argv, { stdin: "PING" }),
    ],
    Promise.resolve([]),
  );
  assert.deepEqual(
    outputs.map(({ code, stdout }) => [code, routedTo(stdout)]),
    loop.map(() => [0, "alpha"]),
  );
  const ran = calls.filter((call) => !call.startsWith("alpha"));
  assert.deepEqual(
    calls.filter(
      (call) =>
        call.startsWith("alpha") &&
        !call.startsWith("alpha session.show") &&
        call !== `alpha turn.show ${turnId}`,
    ),
    [
      `alpha turn.send ${sessionId}`,
      `alpha turn.wait ${turnId}`,
      `alpha session.history.read ${sessionId}`,
    ],
  );
  assert.ok(
    ran.every((call) =>
      /^(?:local|beta) (?:node\.remote\.list|session\.show|turn\.show) /u.test(
        `${call} `,
      ),
    ),
    ran.join("\n"),
  );
});

void test("receipt show asks every Node for a command ID: its one holder answers, two holders or a silent Node refuse, none is not found", async () => {
  const show = ["--json", "receipt", "show", "create-1"];
  const one = fleet({ alpha: { held: ["create-1"] }, beta: {}, local: {} });
  const found = await run(one.resolver, show);
  assert.equal(found.code, 0);
  assert.equal(routedTo(found.stdout), "alpha");
  const two = fleet({
    alpha: { held: ["create-1"] },
    beta: { held: ["create-1"] },
    local: {},
  });
  const ambiguous = await run(two.resolver, show);
  assert.equal(ambiguous.code, 64);
  assert.equal(refusal(ambiguous.stderr).error.code, "node_ambiguous");
  const silent = fleet({ alpha: {}, beta: { reach: "down" }, local: {} });
  const unanswered = await run(silent.resolver, show);
  assert.equal(unanswered.code, 69);
  assert.equal(refusal(unanswered.stderr).error.code, "node_unavailable");
  const none = fleet({ alpha: {}, local: {} });
  const missing = await run(none.resolver, show);
  assert.equal(missing.code, 66);
  assert.equal(
    refusal(missing.stderr).error.message,
    "No Node holds create-1.",
  );
});

void test("a turn ID that is no exact ID, or a malformed command ID, stays on this machine's Node", async () => {
  const { calls, resolver } = fleet({ alpha: {}, local: {} });
  await run(resolver, ["--json", "session", "turn", "show", "turn_1"]);
  await run(resolver, ["--json", "receipt", "show", "-x"]);
  assert.deepEqual(calls, [
    "local node.remote.list",
    "local turn.show turn_1",
    "local node.remote.list",
    "local receipt.get -x",
  ]);
});

void test("session create --workspace starts its Sessions on the Node that holds the Workspace; --project with --workspace refuses, --node or not", async () => {
  const { calls, resolver } = fleet({
    alpha: { held: [workspaceId] },
    local: {},
  });
  const output = await run(resolver, [
    "--json",
    "session",
    "create",
    "--workspace",
    workspaceId,
    "--executor",
    "codex-cli",
    "--message",
    "Fix the build",
  ]);
  assert.equal(output.code, 0);
  assert.equal(routedTo(output.stdout), "alpha");
  assert.deepEqual(
    calls.filter((call) => call.includes(" session.")),
    [`alpha session.plan ${workspaceId}`, "alpha session.run"],
  );
  const asked = calls.length;
  const pair = [
    "session",
    "create",
    "--project",
    projectId,
    "--workspace",
    workspaceId,
  ];
  const both = [
    await run(resolver, ["--json", ...pair]),
    await run(resolver, ["--json", "--node", "alpha", ...pair]),
  ];
  assert.deepEqual(
    both.map(({ code, stderr }) => [code, refusal(stderr).error.message]),
    [
      [64, "Give one of --project or --workspace."],
      [64, "Give one of --project or --workspace."],
    ],
  );
  assert.equal(calls.length, asked);
});

void test("session attach opens its stream on the remote Node that holds the Session, routed or named with --node", async () => {
  const { calls, resolver } = fleet({
    alpha: { held: [sessionId] },
    local: {},
  });
  const attach = ["--json", "session", "attach", sessionId, "--no-follow"];
  const routed = await run(resolver, attach);
  const named = await run(resolver, ["--node", "alpha", ...attach]);
  // The fleet has no stream to give; the test checks where the calls went.
  assert.ok(
    [routed, named].every(({ stderr }) => !stderr.includes("not implemented")),
  );
  assert.deepEqual(
    calls.filter((call) => call.includes("session.attach")),
    [`alpha session.attach ${sessionId}`, `alpha session.attach ${sessionId}`],
  );
});

void test("session attach to a Session this machine's Node holds attaches here", async () => {
  const { calls, resolver } = fleet({
    alpha: {},
    local: { held: [sessionId] },
  });
  await run(resolver, [
    "--json",
    "session",
    "attach",
    sessionId,
    "--no-follow",
  ]);
  assert.ok(calls.includes(`local session.attach ${sessionId}`));
  assert.ok(!calls.some((call) => call.startsWith("alpha session.attach")));
});

void test("an approval ID selects the Node that holds it: a person approves there, after reading it there", async () => {
  const { calls, resolver } = fleet({
    alpha: { held: [approvalId] },
    beta: {},
    local: {},
  });
  const written: string[] = [];
  const io: CliIo = {
    interactive: true,
    prompt: () => Effect.succeed("y"),
    stderr: (text) => written.push(text),
    stdout: (text) => written.push(text),
  };
  const code = await Effect.runPromise(
    makeCli(resolver)(
      ["session", "approval", "approve", approvalId],
      "0.0.0",
      io,
    ).pipe(Effect.provide(testEnvironment([]))),
  );
  assert.equal(code, 0);
  assert.match(
    written.join(""),
    new RegExp(`node: alpha \\(holds ${approvalId}\\)`, "u"),
  );
  assert.deepEqual(
    calls.filter((call) => call.includes("approval.respond")),
    [`alpha approval.respond ${approvalId}`],
  );
});

void test("an agent caller is still refused on a remote approval, and nothing answers it", async () => {
  const approve = ["--json", "session", "approval", "approve", approvalId];
  const { calls, resolver } = fleet({
    alpha: { held: [approvalId] },
    local: {},
  });
  const output = await run(resolver, approve);
  assert.equal(output.code, 64);
  assert.match(
    refusal(output.stderr).error.message,
    /^Only a person can approve/u,
  );
  assert.ok(!calls.some((call) => call.includes("approval.respond")));
  // The CLI asks the Nodes before the person check, so a silent Node refuses first; nothing answers either way.
  const silent = fleet({
    alpha: { held: [approvalId] },
    beta: { reach: "down" },
    local: {},
  });
  const unanswered = await run(silent.resolver, approve);
  assert.equal(unanswered.code, 69);
  assert.ok(!silent.calls.some((call) => call.includes("approval.respond")));
});

void test("an approval ID two Nodes hold, or that a silent Node could hold, refuses before anything answers it", async () => {
  const show = ["--json", "session", "approval", "show", approvalId];
  const two = fleet({
    alpha: { held: [approvalId] },
    beta: { held: [approvalId] },
    local: {},
  });
  const ambiguous = await run(two.resolver, show);
  assert.equal(ambiguous.code, 64);
  const silent = fleet({ alpha: {}, beta: { reach: "down" }, local: {} });
  const unanswered = await run(silent.resolver, show);
  assert.equal(unanswered.code, 69);
  const none = fleet({ alpha: {}, local: {} });
  const missing = await run(none.resolver, show);
  assert.equal(missing.code, 66);
});

void test("approval list merges every Node, pending before resolved, and names a failed Node", async () => {
  const otherApproval = `approval_${"3".repeat(32)}`;
  const { resolver } = fleet({
    alpha: { held: [approvalId] },
    beta: { reach: "down" },
    local: { held: [otherApproval] },
  });
  const output = await run(resolver, [
    "--json",
    "session",
    "approval",
    "list",
    "--all",
  ]);
  assert.equal(output.code, 69);
  const json = JSON.parse(output.stdout) as {
    readonly error: unknown;
    readonly ok: boolean;
    readonly result: {
      readonly result: {
        readonly items: readonly {
          readonly approvalId: string;
          readonly node: string;
          readonly status: string;
        }[];
        readonly nodes: readonly {
          readonly error?: unknown;
          readonly node: string;
        }[];
      };
    };
  };
  assert.equal(json.ok, false);
  assert.deepEqual(json.error, {
    code: "node_unavailable",
    message: "Node beta is unreachable.",
    retryable: true,
  });
  assert.deepEqual(
    json.result.result.items.map(({ approvalId: id, node, status }) => [
      node,
      id,
      status,
    ]),
    [
      ["local", otherApproval, "pending"],
      ["alpha", approvalId, "pending"],
      ["local", `${otherApproval}9`, "denied"],
      ["alpha", `${approvalId}9`, "denied"],
    ],
  );
  assert.deepEqual(
    json.result.result.nodes.flatMap(({ error, node }) =>
      error === undefined ? [] : [node],
    ),
    ["beta"],
  );
  const text = await run(resolver, ["session", "approval", "list"]);
  assert.match(
    text.stdout,
    new RegExp(`^alpha\\t${approvalId}\\tcommand\\tpending`, "mu"),
  );
  assert.match(text.stdout, /^unknown: beta: Node beta is unreachable\.$/mu);
});

void test("approval list --session reads the Session's Node alone", async () => {
  const { calls, resolver } = fleet({
    alpha: { held: [sessionId, approvalId] },
    local: {},
  });
  const output = await run(resolver, [
    "--json",
    "session",
    "approval",
    "list",
    "--session",
    sessionId,
  ]);
  assert.equal(output.code, 0);
  assert.equal(routedTo(output.stdout), "alpha");
  assert.deepEqual(
    calls.filter((call) => call.includes("approval.list")),
    ["alpha approval.list"],
  );
});
