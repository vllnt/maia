import assert from "node:assert/strict";
import test from "node:test";

import type {
  RemoteNodeRecord,
  Session,
  SessionCreationInput,
  SessionCreationPlan,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import type { LeafRunner } from "../../command-tree/index.js";
import {
  type CliDependencies,
  type CliDependencyResolver,
  type CliIo,
  makeCli,
} from "../../index.js";
import type { CliNodeResult } from "../../local-node/index.js";
import { testEnvironment } from "../../testing/cli.js";
import type { CreateSessionInput } from "../index.js";

import { runSessionMove } from "./index.js";

void test("the move's own context type fits the CLI's context", () => {
  const runner: LeafRunner = runSessionMove;
  assert.equal(typeof runner, "function");
});

const at = "2026-11-01T00:00:00.000Z";
const sourceId = `session_${"b".repeat(32)}`;
const movedId = `session_${"0".repeat(31)}1`;
/** The revision a Session a Node started reads at once it runs. */
const STARTED_REVISION = "3";
const noteId = `note_${"0".repeat(31)}1`;
const turnId = `turn_${"1".repeat(32)}`;
const projectId = `project_${"d".repeat(32)}`;
const workspaceId = `workspace_${"e".repeat(32)}`;
const finalText = "The build is fixed; the next step is the release notes.";
const header = `Moved from Maia Node local, Session ${sourceId}.\n\n`;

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

const reply = <TValue>(value: object): Effect.Effect<CliNodeResult<TValue>> =>
  Effect.succeed({ ok: true, value: value as TValue });

const refuse = (
  code: string,
  recovery?: string,
): Effect.Effect<CliNodeResult<never>> =>
  Effect.succeed({
    error: { code, message: `Refused: ${code}.`, retryable: false },
    ok: false,
    ...(recovery === undefined ? {} : { recovery: { commandId: recovery } }),
  });

type Options = {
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
const refusedOutcome = (sessionId: string) => ({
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

const worktree = (state: "active" | "archived") => ({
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
const pairedGate = ({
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

/**
 * Two deterministic Nodes, `local` and the registered `worker`. `calls`
 * names every request as `<node> <operation>`; a create or a note replays by
 * command ID as the real Node does.
 */
const world = ({
  archive,
  archivedSource = false,
  coding = false,
  committed = false,
  createFails = false,
  dirty = false,
  holder = "local",
  inFlight,
  kill,
  paired = {},
  sourceState,
  startFails = false,
  turnText,
  unreachable = false,
}: Options = {}) => {
  const calls: string[] = [];
  const planned: SessionCreationInput[] = [];
  const creates: CreateSessionInput[] = [];
  const recorded: { projectId: string }[] = [];
  const prompts: string[] = [];
  const created = new Map<string, string>();
  const notes = new Map<string, { body: string; id: string }>();
  const archived = new Set<string>();
  let archiveFailures = archive === undefined ? 0 : 1;
  let killAt = kill;
  let startFailures = startFails ? 1 : 0;
  /** The Sessions that may run a turn, as `<node> <id>`: the source until its archive commits. */
  const live = new Set<string>(archivedSource ? [] : [`${holder} ${sourceId}`]);
  let peak = live.size;
  const goLive = (name: string, sessionId: string) => {
    live.add(`${name} ${sessionId}`);
    peak = Math.max(peak, live.size);
  };
  const retire = (
    name: string,
    input: { commandId?: string; sessionId: string },
  ) => {
    archived.add(input.commandId ?? "");
    live.delete(`${name} ${input.sessionId}`);
  };
  const session = {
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
  };
  /** What the holder reports now: a coding Session's worktree retires with its archive. */
  const sourceNow = () => {
    if (!coding) return session;
    return archived.size > 0
      ? {
          ...session,
          revision: "8",
          state: "stopped",
          worktree: worktree("archived"),
        }
      : { ...session, worktree: worktree("active") };
  };
  const sessionIdFor = (key: string) => {
    const sessionId =
      created.get(key) ??
      `session_${"0".repeat(31)}${String(created.size + 1)}`;
    created.set(key, sessionId);
    return sessionId;
  };
  const node = (name: string): Partial<CliDependencies> => ({
    archiveSession: (input) => {
      calls.push(
        `${name} session.archive ${input.sessionId} ${input.commandId ?? "-"} ${input.expectedRevision} ${input.summary ?? "-"}`,
      );
      if (killAt === "before-archive") {
        killAt = undefined;
        return Effect.interrupt;
      }
      if (archiveFailures > 0) {
        archiveFailures -= 1;
        if (committed) retire(name, input);
        return archive === "unknown"
          ? refuse("outcome_unknown", input.commandId)
          : refuse("node_unavailable");
      }
      retire(name, input);
      if (killAt === "after-archive") {
        killAt = undefined;
        return Effect.interrupt;
      }
      return reply({
        ...(coding
          ? {
              archive: {
                branch: worktree("archived").branch,
                branchRevision: "c".repeat(40),
                pruneAfter: at,
                snapshot: dirty ? "committed" : "clean",
              },
            }
          : {}),
        delivery: "new",
        method: "session.archive",
        session: { ...session, revision: "8", state: "stopped" },
      });
    },
    awaitSessionRunning: ({ sessionId }) =>
      reply({ ...session, id: sessionId, revision: "3", state: "running" }),
    createSession: (input) => {
      calls.push(`${name} session.create ${input.commandId ?? "-"}`);
      creates.push(input);
      return reply({
        delivery: "new",
        method: "session.create",
        session: {
          ...session,
          id: sessionIdFor(input.commandId ?? ""),
          revision: "1",
          state: "created",
        },
      });
    },
    getReceipt: (commandId) => {
      calls.push(`${name} receipt.get ${commandId}`);
      return archived.has(commandId)
        ? reply({
            method: "receipt.get",
            receipt: {
              method: "session.archive",
              state: "succeeded",
              target: { id: sourceId, type: "session" },
            },
          })
        : refuse("resource_not_found");
    },
    listRemoteNodes: () =>
      reply({ method: "node.remote.list", nodes: [record("worker")] }),
    planSessions: (input) => {
      calls.push(`${name} plan`);
      planned.push(input);
      const commands = (suffix: string) =>
        `plan_${String(planned.length)}.${suffix}`;
      return reply<SessionCreationPlan>({
        items: [
          {
            commands: {
              create: commands("create"),
              send: commands("send"),
              start: commands("start"),
            },
            index: 0,
            line: 1,
            task: input.text,
          },
        ],
        refusals: [],
        session: input.session,
        workspaceId: input.workspaceId ?? workspaceId,
      });
    },
    recordProjectContext: (input) => {
      const key = input.commandId ?? "";
      calls.push(`${name} note.record ${key}`);
      recorded.push({ projectId: input.projectId });
      const note = notes.get(key) ?? {
        body: input.body,
        id: `note_${"0".repeat(31)}${String(notes.size + 1)}`,
      };
      notes.set(key, note);
      return reply({ delivery: "new", method: "project.context.record", note });
    },
    runSessions: (plan, options) => {
      const key = plan.items[0]?.commands.create ?? "";
      const sessionId = sessionIdFor(key);
      if (options?.until === "created") {
        calls.push(`${name} session.create ${key}`);
        if (createFails) return reply([refusedOutcome(sessionId)]);
        return reply([
          { index: 0, receipts: {}, sent: {}, sessionId, stage: "created" },
        ]);
      }
      calls.push(`${name} run ${key}`);
      if (startFailures > 0) {
        startFailures -= 1;
        return reply([refusedOutcome(sessionId)]);
      }
      goLive(name, sessionId);
      return reply([
        { index: 0, receipts: {}, sent: {}, sessionId, stage: "sent", turnId },
      ]);
    },
    sendTurn: (input) => {
      calls.push(
        `${name} turn.send ${input.sessionId} ${input.expectedRevision}`,
      );
      prompts.push(input.prompt);
      return reply({
        delivery: "new",
        method: "turn.send",
        receipt: {},
        turn: {
          id: turnId,
          revision: "1",
          sessionId: input.sessionId,
          state: "queued",
        },
      });
    },
    showProjectContext: (id) => {
      calls.push(`${name} note.show ${id}`);
      const note = [...notes.values()].find((found) => found.id === id);
      return note === undefined
        ? refuse("resource_not_found")
        : reply({ method: "project.context.show", note });
    },
    showSession: (id) => {
      calls.push(`${name} session.show`);
      if (name === holder && unreachable) return refuse("node_unavailable");
      if (name === holder && id === sourceId)
        return reply({ method: "session.show", session: sourceNow() });
      return live.has(`${name} ${id}`)
        ? reply({
            method: "session.show",
            session: { ...session, id, revision: STARTED_REVISION },
          })
        : refuse("resource_not_found");
    },
    showTurn: () => {
      calls.push(`${name} turn.show`);
      return reply({
        method: "turn.show",
        turn: {
          createdAt: at,
          id: turnId,
          input: { text: "Fix the build", type: "text" },
          responseText: turnText,
          revision: "1",
          schemaVersion: 1,
          sessionId: sourceId,
          sessionRevision: "2",
          state: "completed",
          updatedAt: at,
        },
      });
    },
    showWorkspace: (id) => {
      calls.push(`${name} workspace.show ${id}`);
      return reply({ method: "workspace.show", workspace: { id, projectId } });
    },
    startSession: (input) => {
      calls.push(
        `${name} session.start ${input.sessionId} ${input.expectedRevision}`,
      );
      goLive(name, input.sessionId);
      return reply({
        delivery: "new",
        method: "session.start",
        receipt: {},
        session: { ...session, id: input.sessionId, revision: "2" },
      });
    },
    waitTurns: () =>
      reply({ satisfied: true, turns: [{ id: turnId, state: "completed" }] }),
  });
  /** The client's own paired Nodes, the same list whichever Node it addresses. */
  const listPairedNodes = () =>
    reply(
      Object.entries(paired).map(([name, role]) => ({
        clientId: `client_${name}`,
        expiresAt: at,
        name,
        origin: "http://192.0.2.10:7443",
        pairingId: `pairing_${name}`,
        role,
      })),
    );
  const resolver: CliDependencyResolver = (_profile, remote) => {
    const name = remote?.name ?? "local";
    const role = paired[name];
    const dependencies =
      role === undefined
        ? node(name)
        : pairedGate({ calls, dependencies: node(name), name, role });
    return {
      ...dependencies,
      listPairedNodes,
      listRemoteNodes: () =>
        reply({
          method: "node.remote.list",
          nodes: paired.worker === undefined ? [record("worker")] : [],
        }),
    } as CliDependencies;
  };
  return {
    archived,
    calls,
    created,
    creates,
    live,
    notes,
    peak: () => peak,
    planned,
    prompts,
    recorded,
    resolver,
  };
};

/** Runs one invocation; `stdin` serves `--summary-stdin`. */
const move = async (
  fleet: ReturnType<typeof world>,
  argv: readonly string[],
  stdin?: string,
) => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => stderr.push(text),
    ...(stdin === undefined ? {} : { stdin: () => Effect.succeed(stdin) }),
    stdout: (text) => stdout.push(text),
  };
  const code = await Effect.runPromise(
    makeCli(fleet.resolver)(argv, "0.0.0", io).pipe(
      Effect.provide(testEnvironment([])),
    ),
  );
  return { code, stderr: stderr.join(""), stdout: stdout.join("") };
};

/** Runs one invocation the process dies in: it ends interrupted and has printed no outcome. */
const killed = async (
  fleet: ReturnType<typeof world>,
  argv: readonly string[],
) => {
  const printed: string[] = [];
  const io: CliIo = {
    stderr: (text) => printed.push(text),
    stdout: (text) => printed.push(text),
  };
  const exit = await Effect.runPromiseExit(
    makeCli(fleet.resolver)(argv, "0.0.0", io).pipe(
      Effect.provide(testEnvironment([])),
    ),
  );
  assert.equal(Exit.hasInterrupts(exit), true);
  assert.doesNotMatch(printed.join(""), /Moved|Created|session\.move/u);
};

/** The labels the new Session carries, which name where it came from. */
const movedLabels = Object.fromEntries([
  ["moved-from-node", "local"],
  ["moved-from-session", sourceId],
]);

const MOVE = [
  "session",
  "move",
  sourceId,
  "--to-node",
  "worker",
  "--project",
  projectId,
] as const;

/** The writes a move makes: the target gains a Session (and a note), the source gets archived. */
const writes = (calls: readonly string[]) =>
  calls.filter((call) =>
    / (?:run|note\.record|session\.create|session\.archive) /u.test(call),
  );

/** A printed `maia …` command as the arguments the CLI receives. */
const argv = (command: string) => command.replace(/^maia /u, "").split(" ");

type Envelope = {
  readonly error?: { readonly code: string };
  readonly ok: boolean;
  readonly result: {
    readonly command: string;
    readonly result: Record<string, unknown>;
  };
};
const envelope = (stdout: string) => JSON.parse(stdout) as Envelope;

void test("previews the move with reads alone on --dry-run", async () => {
  const fleet = world({ turnText: finalText });
  const { code, stdout } = await move(fleet, ["--json", ...MOVE, "--dry-run"]);
  assert.equal(code, 0);
  const { result } = envelope(stdout);
  assert.equal(result.command, "session.move.preview");
  assert.deepEqual(result.result.target, {
    node: "worker",
    projectId,
    workspaceId,
  });
  assert.deepEqual(result.result.summary, {
    bytes: new TextEncoder().encode(finalText).byteLength,
    from: "turn",
  });
  assert.deepEqual(result.result.labels, movedLabels);
  assert.equal(result.result.started, true);
  assert.equal(result.result.carries, "summary");
  assert.equal("worktree" in result.result, false);
  assert.deepEqual(writes(fleet.calls), []);
  assert.equal(fleet.created.size, 0);
});

void test("pins the source revision a preview printed and refuses a Session that moved on", async () => {
  const fleet = world({ turnText: finalText });
  const preview = await move(fleet, ["--json", ...MOVE, "--dry-run"]);
  assert.deepEqual(envelope(preview.stdout).result.result.source, {
    node: "local",
    revision: "7",
    sessionId: sourceId,
  });
  const previewed = fleet.calls.length;
  const stale = await move(fleet, [
    "--json",
    ...MOVE,
    "--yes",
    "--expected-revision",
    "6",
  ]);
  assert.equal(stale.code, 75);
  assert.equal(
    (JSON.parse(stale.stderr) as { error: { code: string } }).error.code,
    "storage_conflict",
  );
  assert.deepEqual(writes(fleet.calls), []);
  assert.equal(fleet.calls.slice(previewed).includes("worker plan"), false);
  const pinned = await move(fleet, [
    ...MOVE,
    "--yes",
    "--expected-revision",
    "7",
    "--command-id",
    "pin-1",
  ]);
  assert.equal(pinned.code, 0);
  assert.deepEqual(writes(fleet.calls), [
    "worker session.create pin-1",
    `local session.archive ${sourceId} pin-1.archive 7 Moved to worker:${movedId}`,
    "worker run pin-1",
  ]);
});

void test("creates the Session on the target and archives the source", async () => {
  const fleet = world({ turnText: finalText });
  const { code, stdout } = await move(fleet, ["--json", ...MOVE, "--yes"]);
  assert.equal(code, 0);
  const { ok, result } = envelope(stdout);
  assert.equal(ok, true);
  assert.deepEqual(result, {
    command: "session.move",
    result: {
      archived: true,
      carries: "summary",
      source: { node: "local", sessionId: sourceId },
      started: true,
      target: { node: "worker", sessionId: movedId },
    },
  });
  const [create, archive, run] = writes(fleet.calls);
  const key = /^worker session\.create (\S+)$/u.exec(create ?? "")?.[1];
  assert.ok(key);
  assert.equal(
    archive,
    `local session.archive ${sourceId} ${key}.archive 7 Moved to worker:${movedId}`,
  );
  assert.equal(run, `worker run ${key}`);
  const [input] = fleet.planned;
  assert.equal(input?.projectId, projectId);
  assert.equal(input?.split, "whole");
  assert.deepEqual(input?.session, {
    executor: "codex-cli",
    labels: movedLabels,
  });
  assert.equal(input?.text, `${header}${finalText}`);
  assert.deepEqual(fleet.recorded, []);
});

void test("--confirm-stdin applies the piped preview of this very move", async () => {
  const fleet = world({ turnText: finalText });
  const preview = await move(fleet, ["--json", ...MOVE, "--dry-run"]);
  assert.deepEqual(writes(fleet.calls), []);
  const confirmed = await move(
    fleet,
    ["--json", ...MOVE, "--confirm-stdin"],
    preview.stdout,
  );
  assert.equal(confirmed.code, 0, confirmed.stderr);
  assert.equal(envelope(confirmed.stdout).result.command, "session.move");
  assert.equal(writes(fleet.calls).length, 3);
});

void test("--confirm-stdin refuses a preview that is not this move's now, before any write", async () => {
  const fleet = world({ turnText: finalText });
  const previewed = await move(fleet, ["--json", ...MOVE, "--dry-run"]);
  const preview = envelope(previewed.stdout);
  const changed = JSON.stringify({
    ...preview,
    result: {
      ...preview.result,
      result: { ...preview.result.result, started: false },
    },
  });
  const refused = await move(
    fleet,
    ["--json", ...MOVE, "--confirm-stdin"],
    changed,
  );
  assert.equal(refused.code, 64);
  assert.match(
    refused.stderr,
    /The piped preview is not this move's preview now/u,
  );
  const empty = await move(fleet, [...MOVE, "--confirm-stdin"], "{}");
  assert.equal(empty.code, 64);
  assert.deepEqual(writes(fleet.calls), []);
});

void test("--confirm-stdin and --summary-stdin each read standard input, so they refuse each other", async () => {
  const fleet = world({ turnText: finalText });
  const both = await move(
    fleet,
    [...MOVE, "--confirm-stdin", "--summary-stdin"],
    "{}",
  );
  assert.equal(both.code, 64);
  assert.match(both.stderr, /each reads standard input/u);
  assert.deepEqual(writes(fleet.calls), []);
});

void test("moves a Session held by a registered Node to this machine", async () => {
  const fleet = world({ holder: "worker", turnText: finalText });
  const { code, stdout } = await move(fleet, [
    "--json",
    "session",
    "move",
    sourceId,
    "--to-node",
    "local",
    "--workspace",
    workspaceId,
    "--yes",
    "--command-id",
    "back-1",
  ]);
  assert.equal(code, 0);
  assert.deepEqual(envelope(stdout).result.result.target, {
    node: "local",
    sessionId: movedId,
  });
  assert.deepEqual(writes(fleet.calls), [
    "local session.create back-1",
    `worker session.archive ${sourceId} back-1.archive 7 Moved to local:${movedId}`,
    "local run back-1",
  ]);
  assert.ok(fleet.calls.includes(`local workspace.show ${workspaceId}`));
});

void test("takes the summary from --summary or standard input before the latest turn", async () => {
  const option = world({ turnText: finalText });
  await move(option, [...MOVE, "--summary", "Handover notes", "--yes"]);
  assert.equal(option.planned[0]?.text.endsWith("\n\nHandover notes"), true);
  assert.equal(option.calls.includes("local turn.show"), false);
  const piped = world();
  const { code } = await move(
    piped,
    [...MOVE, "--summary-stdin", "--yes"],
    "Notes from a pipe\n",
  );
  assert.equal(code, 0);
  assert.equal(piped.planned[0]?.text.endsWith("\n\nNotes from a pipe"), true);
});

/** A move the source refuses: exit 70, the move's own refusal code and no write on either Node. */
const assertRefusedBeforeAnyWrite = async (
  fleet: ReturnType<typeof world>,
  reason: RegExp,
) => {
  const { code, stderr } = await move(fleet, ["--json", ...MOVE, "--yes"]);
  assert.equal(code, 70);
  assert.equal(
    (JSON.parse(stderr) as { error: { code: string } }).error.code,
    "session_move_refused",
  );
  assert.match(stderr, reason);
  assert.deepEqual(writes(fleet.calls), []);
  assert.equal(fleet.calls.includes("worker plan"), false);
};

(["dispatching", "queued", "running"] as const).forEach((inFlight) => {
  void test(`refuses a Session whose latest turn is ${inFlight} before any write`, () =>
    assertRefusedBeforeAnyWrite(
      world({ inFlight, turnText: finalText }),
      /has a turn in flight or queued/u,
    ));
});

(["recovering", "starting", "stopping", "waiting-approval"] as const).forEach(
  (sourceState) => {
    void test(`refuses a Session that is ${sourceState} before any write`, () =>
      assertRefusedBeforeAnyWrite(
        world({ sourceState, turnText: finalText }),
        new RegExp(`is ${sourceState}; move it once it settles`, "u"),
      ));
  },
);

void test("stops with nothing written when the source Node is unreachable", async () => {
  const fleet = world({ turnText: finalText, unreachable: true });
  const { code, stderr } = await move(fleet, ["--json", ...MOVE, "--yes"]);
  assert.equal(code, 69);
  assert.equal(
    (JSON.parse(stderr) as { error: { code: string } }).error.code,
    "node_unavailable",
  );
  assert.deepEqual(writes(fleet.calls), []);
  assert.equal(fleet.created.size, 0);
  assert.equal(fleet.calls.includes("worker plan"), false);
  assert.equal(fleet.calls.includes("local turn.show"), false);
});

void test("refuses a source that already moved or ended before any write", async () => {
  const fleet = world({ archivedSource: true, turnText: finalText });
  const { code, stderr } = await move(fleet, ["--json", ...MOVE, "--yes"]);
  assert.equal(code, 70);
  assert.match(stderr, /is archived; it has already moved or ended/u);
  assert.deepEqual(writes(fleet.calls), []);
});

void test("refuses a move with no summary to carry before any write", async () => {
  const fleet = world();
  const { code, stderr } = await move(fleet, ["--json", ...MOVE, "--yes"]);
  assert.equal(code, 70);
  assert.match(stderr, /no final text to carry over/u);
  assert.deepEqual(writes(fleet.calls), []);
  assert.equal(fleet.calls.includes("worker plan"), false);
});

void test("a retry with the same --command-id reuses the new Session and finishes the archive", async () => {
  const fleet = world({ archive: "unavailable", turnText: finalText });
  const retryable = ["--json", ...MOVE, "--yes", "--command-id", "move-1"];
  const first = await move(fleet, retryable);
  assert.equal(first.code, 69);
  const stopped = envelope(first.stdout);
  assert.equal(stopped.ok, false);
  assert.deepEqual(stopped.result.result.target, {
    node: "worker",
    sessionId: movedId,
  });
  assert.equal(stopped.result.result.archived, false);
  const second = await move(fleet, retryable);
  assert.equal(second.code, 0);
  assert.equal(envelope(second.stdout).result.result.archived, true);
  assert.equal(fleet.created.size, 1);
  const archiveCall = `local session.archive ${sourceId} move-1.archive 7 Moved to worker:${movedId}`;
  assert.deepEqual(writes(fleet.calls), [
    "worker session.create move-1",
    archiveCall,
    "worker session.create move-1",
    archiveCall,
    "worker run move-1",
  ]);
});

void test("a retry after the archive committed asks its receipt instead of archiving again", async () => {
  const fleet = world({ turnText: finalText });
  fleet.archived.add("move-2.archive");
  const { code, stdout } = await move(fleet, [
    "--json",
    ...MOVE,
    "--yes",
    "--command-id",
    "move-2",
  ]);
  assert.equal(code, 0);
  assert.equal(envelope(stdout).result.result.archived, true);
  assert.deepEqual(writes(fleet.calls), [
    "worker session.create move-2",
    "worker run move-2",
  ]);
});

void test("a retry after an unknown archive that committed finishes the move of a coding Session", async () => {
  const fleet = world({
    archive: "unknown",
    coding: true,
    committed: true,
    turnText: finalText,
  });
  const retryable = ["--json", ...MOVE, "--yes", "--command-id", "move-5"];
  const first = await move(fleet, retryable);
  assert.equal(first.code, 76);
  assert.equal(envelope(first.stdout).result.result.archived, false);
  const second = await move(fleet, retryable);
  assert.equal(second.code, 0);
  const { result } = envelope(second.stdout).result;
  assert.equal(result.archived, true);
  assert.deepEqual(result.target, { node: "worker", sessionId: movedId });
  assert.equal(fleet.created.size, 1);
  const archives = writes(fleet.calls).filter((call) =>
    call.includes("session.archive"),
  );
  assert.equal(archives.length, 1);
  assert.ok(fleet.calls.includes("local receipt.get move-5.archive"));
});

void test("a retry that pins the revision it archived still finishes", async () => {
  const fleet = world({
    archive: "unknown",
    coding: true,
    committed: true,
    turnText: finalText,
  });
  const retryable = [
    "--json",
    ...MOVE,
    "--yes",
    "--expected-revision",
    "7",
    "--command-id",
    "move-8",
  ];
  const first = await move(fleet, retryable);
  assert.equal(first.code, 76);
  const second = await move(fleet, retryable);
  assert.equal(second.code, 0);
  assert.equal(envelope(second.stdout).result.result.archived, true);
  assert.equal(fleet.created.size, 1);
});

void test("a retry under another command ID still refuses a coding Session that already moved", async () => {
  const fleet = world({ coding: true, turnText: finalText });
  const done = await move(fleet, [...MOVE, "--yes", "--command-id", "move-6"]);
  assert.equal(done.code, 0);
  const again = await move(fleet, [
    "--json",
    ...MOVE,
    "--yes",
    "--command-id",
    "move-7",
  ]);
  assert.equal(again.code, 70);
  assert.match(again.stderr, /is archived; it has already moved or ended/u);
  assert.equal(fleet.created.size, 1);
});

void test("reports an archive whose outcome is unknown with the command to reconcile", async () => {
  const fleet = world({ archive: "unknown", turnText: finalText });
  const { code, stdout } = await move(fleet, [
    "--json",
    ...MOVE,
    "--yes",
    "--command-id",
    "move-3",
  ]);
  assert.equal(code, 76);
  const { error, result } = envelope(stdout);
  assert.equal(error?.code, "outcome_unknown");
  assert.deepEqual(result.result.recovery, { commandId: "move-3.archive" });
  assert.equal(result.result.archived, false);
});

void test("says in words where the new Session is and how to finish", async () => {
  const fleet = world({ archive: "unavailable", turnText: finalText });
  const { stdout } = await move(fleet, [...MOVE, "--yes"]);
  assert.match(stdout, new RegExp(`Created ${movedId} on worker`, "u"));
  assert.match(stdout, /Run the same command again to finish/u);
  const named = world({ archive: "unavailable", turnText: finalText });
  const again = await move(named, [...MOVE, "--yes", "--command-id", "move-4"]);
  assert.match(again.stdout, /Run the same command again to finish/u);
  const done = await move(world({ turnText: finalText }), [...MOVE, "--yes"]);
  assert.match(
    done.stdout,
    /Moved .* to .* on worker; the source is archived/u,
  );
});

void test("asks for a flag where no person can confirm, and refuses a target it cannot name", async () => {
  const fleet = world({ turnText: finalText });
  const silent = await move(fleet, [...MOVE]);
  assert.equal(silent.code, 64);
  assert.match(silent.stderr, /--dry-run/u);
  const own = await move(fleet, [
    "session",
    "move",
    sourceId,
    "--to-node",
    "local",
    "--project",
    projectId,
    "--yes",
  ]);
  assert.equal(own.code, 64);
  const unscoped = await move(fleet, [
    "session",
    "move",
    sourceId,
    "--to-node",
    "worker",
    "--yes",
  ]);
  assert.equal(unscoped.code, 64);
  assert.deepEqual(writes(fleet.calls), []);
  assert.equal(fleet.calls.includes("worker plan"), false);
});

void test("--no-start stores the seed as one context note and starts nothing", async () => {
  const fleet = world({ turnText: finalText });
  const { code, stdout } = await move(fleet, [
    "--json",
    ...MOVE,
    "--no-start",
    "--yes",
    "--command-id",
    "seed-0",
  ]);
  assert.equal(code, 0);
  const { result } = envelope(stdout);
  assert.equal(result.result.started, false);
  assert.equal(result.result.seedNoteId, noteId);
  assert.equal(result.result.archived, true);
  assert.deepEqual(writes(fleet.calls), [
    "worker note.record seed-0.seed",
    "worker session.create seed-0",
    `local session.archive ${sourceId} seed-0.archive 7 Moved to worker:${movedId}`,
  ]);
  assert.equal(
    fleet.calls.some((call) =>
      / (?:run|session\.start|turn\.send) /u.test(call),
    ),
    false,
  );
  assert.equal(fleet.notes.get("seed-0.seed")?.body, `${header}${finalText}`);
  assert.deepEqual(fleet.recorded, [{ projectId }]);
  const [input] = fleet.creates;
  assert.deepEqual(
    input?.labels,
    Object.fromEntries([
      ...Object.entries(movedLabels),
      ["moved-seed-note", noteId],
    ]),
  );
  assert.equal(input?.executor, "codex-cli");
  assert.equal(input?.workspaceId, workspaceId);
});

void test("--no-start with --workspace records the note on that Workspace's Project", async () => {
  const fleet = world({ turnText: finalText });
  const { code } = await move(fleet, [
    "session",
    "move",
    sourceId,
    "--to-node",
    "worker",
    "--workspace",
    workspaceId,
    "--no-start",
    "--yes",
  ]);
  assert.equal(code, 0);
  assert.deepEqual(fleet.recorded, [{ projectId }]);
  assert.equal(fleet.creates[0]?.workspaceId, workspaceId);
  assert.ok(fleet.calls.includes(`worker workspace.show ${workspaceId}`));
});

void test("--no-start: a retry with the same --command-id adds no second note or Session", async () => {
  const fleet = world({ archive: "unavailable", turnText: finalText });
  const retryable = [
    "--json",
    ...MOVE,
    "--no-start",
    "--yes",
    "--command-id",
    "seed-1",
  ];
  const first = await move(fleet, retryable);
  assert.equal(first.code, 69);
  const stopped = envelope(first.stdout).result.result;
  assert.equal(stopped.seedNoteId, noteId);
  assert.equal(stopped.archived, false);
  assert.equal(stopped.next, undefined);
  const second = await move(fleet, retryable);
  assert.equal(second.code, 0);
  assert.equal(fleet.notes.size, 1);
  assert.equal(fleet.created.size, 1);
  const archive = `local session.archive ${sourceId} seed-1.archive 7 Moved to worker:${movedId}`;
  assert.deepEqual(writes(fleet.calls), [
    "worker note.record seed-1.seed",
    "worker session.create seed-1",
    archive,
    "worker note.record seed-1.seed",
    "worker session.create seed-1",
    archive,
  ]);
});

void test("--no-start prints commands that run against the real command tree and send the seed", async () => {
  const fleet = world({ turnText: finalText });
  const { stdout } = await move(fleet, [
    "--json",
    ...MOVE,
    "--no-start",
    "--yes",
  ]);
  const { next } = envelope(stdout).result.result as { next: string[] };
  const [start, deliver] = next;
  assert.ok(start && deliver);
  const started = await move(fleet, argv(start));
  assert.equal(started.code, 0);
  assert.ok(fleet.calls.includes(`worker session.start ${movedId} 1`));
  const [show, extract, send] = deliver.split(" | ");
  assert.ok(show && send);
  assert.equal(extract, "jq -r .result.result.note.body");
  const shown = await move(fleet, argv(show));
  assert.equal(shown.code, 0);
  const { body } = envelope(shown.stdout).result.result.note as {
    body: string;
  };
  const sent = await move(fleet, argv(send), `${body}\n`);
  assert.equal(sent.code, 0);
  assert.ok(
    fleet.calls.includes(`worker turn.send ${movedId} ${STARTED_REVISION}`),
  );
  assert.deepEqual(
    fleet.prompts.map((prompt) => prompt.trimEnd()),
    [`${header}${finalText}`],
  );
});

void test("--no-start says in words where the seed is and how to send it", async () => {
  const fleet = world({ turnText: finalText });
  const { stdout } = await move(fleet, [...MOVE, "--no-start", "--yes"]);
  assert.match(stdout, /without a first turn; the source is archived/u);
  assert.match(stdout, new RegExp(`seed note: ${noteId}`, "u"));
  assert.match(stdout, /maia --node worker session start /u);
  assert.match(stdout, /session turn send --session .* --prompt-stdin/u);
});

void test("--no-start refuses a seed longer than a context note holds, before any write", async () => {
  const limit = 4096;
  const fits = "x".repeat(limit - header.length);
  const edge = world();
  const ok = await move(edge, [
    ...MOVE,
    "--no-start",
    "--yes",
    "--summary",
    fits,
  ]);
  assert.equal(ok.code, 0);
  assert.equal(edge.notes.size, 1);
  const fleet = world();
  const { code, stderr } = await move(fleet, [
    ...MOVE,
    "--no-start",
    "--yes",
    "--summary",
    `${fits}x`,
  ]);
  assert.equal(code, 70);
  assert.match(stderr, /holds 4096/u);
  assert.deepEqual(writes(fleet.calls), []);
  assert.equal(fleet.notes.size, 0);
  const started = await move(world(), [
    ...MOVE,
    "--yes",
    "--summary",
    `${fits}x`,
  ]);
  assert.equal(started.code, 0);
});

/** The one `session.create` key a fleet saw, which every step of a move derives its own from. */
const createKey = (calls: readonly string[]) => [
  ...new Set(
    calls.flatMap((call) => {
      const key = /^worker session\.create (\S+)$/u.exec(call)?.[1];
      return key === undefined ? [] : [key];
    }),
  ),
];

const archivesOf = (calls: readonly string[]) =>
  calls.filter((call) => call.includes(" session.archive "));

/** What a move may start or send on the target: nothing before the source's archive commits. */
const startsOf = (calls: readonly string[]) =>
  calls.filter((call) => / (?:run|session\.start|turn\.send) /u.test(call));

void test("a failure between the new Session's creation and the source's archive leaves the source intact and the Session running once", async () => {
  const fleet = world({
    coding: true,
    kill: "before-archive",
    turnText: finalText,
  });
  const command = [...MOVE, "--yes"];
  await killed(fleet, command);
  assert.equal(fleet.archived.size, 0);
  assert.deepEqual([...fleet.live], [`local ${sourceId}`]);
  assert.deepEqual(startsOf(fleet.calls), []);
  const [key, ...others] = createKey(fleet.calls);
  assert.ok(key);
  assert.deepEqual(others, []);
  const archive = `local session.archive ${sourceId} ${key}.archive 7 Moved to worker:${movedId}`;
  assert.deepEqual(writes(fleet.calls), [
    `worker session.create ${key}`,
    archive,
  ]);
  const retry = await move(fleet, ["--json", ...command]);
  assert.equal(retry.code, 0, retry.stderr);
  assert.equal(envelope(retry.stdout).result.result.archived, true);
  assert.deepEqual(writes(fleet.calls), [
    `worker session.create ${key}`,
    archive,
    `worker session.create ${key}`,
    archive,
    `worker run ${key}`,
  ]);
  assert.equal(fleet.created.size, 1);
  assert.deepEqual([...fleet.live], [`worker ${movedId}`]);
  assert.equal(fleet.peak(), 1);
});

void test("a move killed right after the source's archive committed finishes on a plain retry, archiving once", async () => {
  const fleet = world({
    coding: true,
    kill: "after-archive",
    turnText: finalText,
  });
  const command = [...MOVE, "--yes"];
  await killed(fleet, command);
  assert.deepEqual([...fleet.live], []);
  assert.deepEqual(startsOf(fleet.calls), []);
  assert.equal(fleet.created.size, 1);
  const retry = await move(fleet, ["--json", ...command]);
  assert.equal(retry.code, 0, retry.stderr);
  const { result } = envelope(retry.stdout).result;
  assert.equal(result.archived, true);
  assert.deepEqual(result.target, { node: "worker", sessionId: movedId });
  assert.equal(archivesOf(fleet.calls).length, 1);
  assert.equal(fleet.created.size, 1);
  assert.deepEqual([...fleet.live], [`worker ${movedId}`]);
  assert.equal(fleet.peak(), 1);
});

void test("--no-start: a move killed before the archive finishes on a plain retry with one note and one Session", async () => {
  const fleet = world({ kill: "before-archive", turnText: finalText });
  const command = [...MOVE, "--no-start", "--yes"];
  await killed(fleet, command);
  assert.deepEqual([...fleet.live], [`local ${sourceId}`]);
  const retry = await move(fleet, ["--json", ...command]);
  assert.equal(retry.code, 0, retry.stderr);
  assert.equal(envelope(retry.stdout).result.result.archived, true);
  assert.equal(fleet.notes.size, 1);
  assert.equal(fleet.created.size, 1);
  assert.deepEqual([...fleet.live], []);
  assert.equal(fleet.peak(), 1);
});

void test("a start that fails after the archive leaves the new Session waiting, and the same command starts it", async () => {
  const fleet = world({ coding: true, startFails: true, turnText: finalText });
  const command = ["--json", ...MOVE, "--yes"];
  const first = await move(fleet, command);
  assert.notEqual(first.code, 0);
  const stopped = envelope(first.stdout);
  assert.equal(stopped.ok, false);
  assert.equal(stopped.result.result.archived, true);
  assert.deepEqual(stopped.result.result.target, {
    node: "worker",
    sessionId: movedId,
  });
  assert.deepEqual([...fleet.live], []);
  const second = await move(fleet, command);
  assert.equal(second.code, 0, second.stderr);
  assert.equal(archivesOf(fleet.calls).length, 1);
  assert.equal(fleet.created.size, 1);
  assert.deepEqual([...fleet.live], [`worker ${movedId}`]);
  assert.equal(fleet.peak(), 1);
  const words = await move(
    world({ coding: true, startFails: true, turnText: finalText }),
    [...MOVE, "--yes"],
  );
  assert.match(
    words.stdout,
    new RegExp(
      `Created ${movedId} on worker and archived the source ${sourceId}, but the new Session did not start: .* Run the same command again to finish`,
      "u",
    ),
  );
});

void test("a create that fails but names the new Session stops before the archive, leaves the source as it was and reports the error", async () => {
  const fleet = world({
    coding: true,
    createFails: true,
    turnText: finalText,
  });
  const first = await move(fleet, ["--json", ...MOVE, "--yes"]);
  assert.notEqual(first.code, 0);
  const stopped = envelope(first.stdout);
  assert.equal(stopped.ok, false);
  assert.equal(stopped.error?.code, "session_failed");
  assert.equal(stopped.result.result.archived, false);
  assert.deepEqual(stopped.result.result.target, {
    node: "worker",
    sessionId: movedId,
  });
  assert.deepEqual(archivesOf(fleet.calls), []);
  assert.deepEqual(startsOf(fleet.calls), []);
  assert.equal(fleet.archived.size, 0);
  assert.deepEqual([...fleet.live], [`local ${sourceId}`]);
  const words = await move(
    world({ coding: true, createFails: true, turnText: finalText }),
    [...MOVE, "--yes"],
  );
  assert.match(
    words.stdout,
    new RegExp(
      `Created ${movedId} on worker, but the source ${sourceId} is not archived: .* Run the same command again to finish`,
      "u",
    ),
  );
});

void test("a plain retry of a finished move creates nothing new and archives nothing again", async () => {
  const fleet = world({ coding: true, turnText: finalText });
  const command = ["--json", ...MOVE, "--yes"];
  const first = await move(fleet, command);
  assert.equal(first.code, 0);
  const second = await move(fleet, command);
  assert.equal(second.code, 0, second.stderr);
  assert.deepEqual(
    envelope(second.stdout).result.result.target,
    envelope(first.stdout).result.result.target,
  );
  assert.equal(fleet.created.size, 1);
  assert.equal(archivesOf(fleet.calls).length, 1);
  assert.deepEqual([...fleet.live], [`worker ${movedId}`]);
  assert.equal(fleet.peak(), 1);
});

void test("a move's own command ID derives from what it moves, so a plain retry finds its Session and another move gets its own", async () => {
  const keyOf = async (extra: readonly string[]) => {
    const fleet = world({ turnText: finalText });
    await move(fleet, [...MOVE, ...extra, "--yes"]);
    const keys = createKey(fleet.calls);
    assert.equal(keys.length, 1);
    return keys[0] ?? "";
  };
  const plain = await keyOf([]);
  assert.match(plain, /^move-[0-9a-f]{32}$/u);
  assert.equal(await keyOf([]), plain);
  assert.notEqual(await keyOf(["--no-start"]), plain);
  const fleet = world({ turnText: finalText });
  await move(fleet, [
    "session",
    "move",
    sourceId,
    "--to-node",
    "worker",
    "--workspace",
    workspaceId,
    "--yes",
  ]);
  assert.notEqual(createKey(fleet.calls)[0], plain);
});

void test("declares a summary move as the summary alone, with no native history and no code", async () => {
  const carries =
    /carries:\s+the summary only; no native history and no code moves with it/u;
  const fleet = world({ turnText: finalText });
  const preview = await move(fleet, [...MOVE, "--dry-run"]);
  assert.match(preview.stdout, carries);
  const moved = await move(fleet, [...MOVE, "--yes"]);
  assert.match(moved.stdout, carries);
  const seeded = await move(world({ turnText: finalText }), [
    ...MOVE,
    "--no-start",
    "--yes",
  ]);
  assert.match(seeded.stdout, carries);
  const json = await move(world({ turnText: finalText }), [
    "--json",
    ...MOVE,
    "--yes",
  ]);
  assert.equal(envelope(json.stdout).result.result.carries, "summary");
});

void test("declares where a coding Session's branch stays, and deletes nothing", async () => {
  const fleet = world({ coding: true, dirty: true, turnText: finalText });
  const preview = await move(fleet, ["--json", ...MOVE, "--dry-run"]);
  const previewed = envelope(preview.stdout).result.result;
  assert.deepEqual(previewed.worktree, {
    branch: "maia/session_01",
    node: "local",
  });
  assert.match(
    (previewed.steps as string[]).join("\n"),
    /commits any uncommitted work to branch maia\/session_01 on local\. The branch stays there, is not copied to worker and is never deleted/u,
  );
  const text = await move(fleet, [...MOVE, "--dry-run"]);
  assert.match(
    text.stdout,
    /branch:\s+maia\/session_01 stays on local, not copied/u,
  );
  assert.deepEqual(writes(fleet.calls), []);
  const applied = await move(fleet, ["--json", ...MOVE, "--yes"]);
  assert.equal(applied.code, 0, applied.stderr);
  assert.deepEqual(envelope(applied.stdout).result.result.worktree, {
    branch: "maia/session_01",
    branchRevision: "c".repeat(40),
    node: "local",
    snapshot: "committed",
  });
  const dirty = await move(
    world({ coding: true, dirty: true, turnText: finalText }),
    [...MOVE, "--yes"],
  );
  assert.match(
    dirty.stdout,
    /branch:\s+maia\/session_01 stays on local, uncommitted work committed to it/u,
  );
  const clean = await move(world({ coding: true, turnText: finalText }), [
    ...MOVE,
    "--yes",
  ]);
  assert.match(clean.stdout, /branch:\s+maia\/session_01 stays on local\n/u);
  assert.doesNotMatch(clean.stdout, /committed to it/u);
  assert.equal(
    fleet.calls.some((call) => /delete|prune|remove/u.test(call)),
    false,
  );
});

/** The calls a paired Node refused, as `<node> role_denied <method>`. */
const deniedCalls = (calls: readonly string[]) =>
  calls.filter((call) => call.includes(" role_denied "));

void test("moves a Session onto a paired Node and back with paired operations alone", async () => {
  const onto = world({ paired: { worker: "operator" }, turnText: finalText });
  const there = await move(onto, [
    "--json",
    ...MOVE,
    "--yes",
    "--command-id",
    "pair-1",
  ]);
  assert.equal(there.code, 0, there.stderr);
  assert.deepEqual(deniedCalls(onto.calls), []);
  assert.deepEqual(writes(onto.calls), [
    "worker session.create pair-1",
    `local session.archive ${sourceId} pair-1.archive 7 Moved to worker:${movedId}`,
    "worker run pair-1",
  ]);

  const back = world({
    holder: "worker",
    paired: { worker: "operator" },
    turnText: finalText,
  });
  const here = await move(back, [
    "--json",
    "--node",
    "worker",
    "session",
    "move",
    sourceId,
    "--to-node",
    "local",
    "--workspace",
    workspaceId,
    "--yes",
    "--command-id",
    "pair-2",
  ]);
  assert.equal(here.code, 0, here.stderr);
  assert.deepEqual(deniedCalls(back.calls), []);
  assert.deepEqual(writes(back.calls), [
    "local session.create pair-2",
    `worker session.archive ${sourceId} pair-2.archive 7 Moved to local:${movedId}`,
    "local run pair-2",
  ]);
});

void test("--no-start toward a paired Node is refused at the preview, before any write, and names the default move", async () => {
  const refusals = ["--dry-run", "--yes"].map(async (mode) => {
    const fleet = world({
      paired: { worker: "operator" },
      turnText: finalText,
    });
    const { code, stderr } = await move(fleet, [
      "--json",
      ...MOVE,
      "--no-start",
      mode,
    ]);
    assert.notEqual(code, 0);
    const { error } = JSON.parse(stderr) as {
      error: { code: string; message: string };
    };
    assert.equal(error.code, "session_move_refused");
    assert.match(error.message, /Node worker is paired/u);
    assert.match(error.message, /without '--no-start'/u);
    assert.deepEqual(writes(fleet.calls), []);
    assert.deepEqual(deniedCalls(fleet.calls), []);
    assert.equal(
      fleet.calls.some((call) => / (?:plan|turn\.show)$/u.test(call)),
      false,
    );
  });
  await Promise.all(refusals);
  const fromPaired = world({
    holder: "worker",
    paired: { worker: "operator" },
    turnText: finalText,
  });
  const { code, stderr } = await move(fromPaired, [
    "--json",
    "--node",
    "worker",
    "session",
    "move",
    sourceId,
    "--to-node",
    "local",
    "--project",
    projectId,
    "--no-start",
    "--yes",
  ]);
  assert.equal(code, 0, stderr);
  assert.deepEqual(deniedCalls(fromPaired.calls), []);
  assert.equal(fromPaired.notes.size, 1);
});

void test("a stop that wrote nothing never says to run the command again to finish", async () => {
  const fleet = world({ paired: { worker: "reader" }, turnText: finalText });
  const { code, stderr, stdout } = await move(fleet, [...MOVE, "--yes"]);
  assert.notEqual(code, 0);
  assert.deepEqual(deniedCalls(fleet.calls), [
    "worker role_denied session.create",
  ]);
  assert.deepEqual(writes(fleet.calls), []);
  const printed = `${stdout}${stderr}`;
  assert.match(
    printed,
    /No Session was created on worker; the source is unchanged/u,
  );
  assert.doesNotMatch(printed, /Run the same command again/u);
});
