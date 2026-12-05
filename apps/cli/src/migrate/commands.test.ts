import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";

import * as Effect from "effect/Effect";

import { type CliIo, makeCli } from "../index.js";
import type { CliNodeConnector } from "../local-node/index.js";
import { commandIdOf } from "../routine/portable/index.js";
import { MIGRATION } from "../testing/migration-file.js";
import { NODE_STATUS } from "../testing/node-status.js";
import {
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

const at = "2026-10-01T00:00:00.000Z";
const actorId = "actor_local_user";
const PROJECT_ID = "project_01";
const AGENT_ID = `agent_${"a".repeat(32)}`;
const ROUTINE_ID = `routine_${"b".repeat(32)}`;
const SESSION_ID = "session_01";
const [REVIEWER] = MIGRATION.agents;
const [DIGEST] = MIGRATION.routines;
const [SESSION] = MIGRATION.sessions;
const [BUILD] = MIGRATION.hosts;

/** The operations a plan may call: every one is a read in the protocol registry. */
const READS = [
  "agents.list",
  "discovery.sessions.list",
  "node.remote.list",
  "project.list",
  "receipt.get",
  "routine.list",
];

/** The command ID an apply of one item of the synthetic file uses. */
const commandOf = (kind: string, sourceId: string): string =>
  commandIdOf({
    class: kind,
    origin: MIGRATION.origin,
    schema: "maia.migration/v1",
    sourceId,
  });

const ORCHARD_COMMAND = commandOf("projects", "project-orchard");

const project = (id: string, name: string) => ({
  createdAt: at,
  id,
  name,
  revision: "1",
  schemaVersion: 1,
  updatedAt: at,
});

const agent = (
  instruction: string,
  {
    harness = REVIEWER.executor,
    state = "active",
  }: Partial<Record<"harness" | "state", string>> = {},
) => ({
  contentDigest: `sha256:${"c".repeat(64)}`,
  createdAt: at,
  id: AGENT_ID,
  projectId: PROJECT_ID,
  revision: state === "active" ? "1" : "2",
  schemaVersion: "maia.agent/v1",
  spec: {
    accountableActorId: actorId,
    harness,
    instruction,
    name: REVIEWER.name,
    placement: "local",
  },
  state,
  updatedAt: at,
});

type Definition = {
  readonly name: string;
  readonly schedule: object;
  readonly template: object;
};

/** A routine the Node holds; a time-scheduled one carries its next fire while active. */
const liveRoutine = (
  { name, schedule, template }: Definition,
  { id = ROUTINE_ID, state = "active" } = {},
) => ({
  confirmedBy: actorId,
  createdAt: at,
  id,
  name,
  ...(state === "active" && !("event" in schedule)
    ? { nextFireAt: "2026-10-02T05:30:00.000Z" }
    : {}),
  revision: "1",
  schedule,
  schemaVersion: "maia.routine/v1",
  state,
  template,
  updatedAt: at,
});

const routine = (prompt: string) =>
  liveRoutine({
    name: DIGEST.name,
    schedule: DIGEST.schedule,
    template: { agentId: AGENT_ID, projectId: PROJECT_ID, prompt },
  });

const NATIVE_ID: string = SESSION.transcript.nativeId;

/** A native session the Node lists and no Maia Session holds. */
const native = {
  cwd: "/srv/orchard",
  executor: SESSION.transcript.executor,
  lastActivityAt: at,
  liveness: "ended",
  livenessEvidence: "no-pid-record",
  nativeId: NATIVE_ID,
  observed: "not-running",
  orphaned: false,
  sources: ["codex"],
};

const adoption = { ...native, adoptedSessionId: SESSION_ID };

const remoteNode = (name: string, host: string = BUILD.reach.address) => ({
  createdAt: at,
  executors: [],
  host,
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

/** What a scripted Node holds; `applied` maps a command ID to what its receipt made. */
type Held = {
  readonly agents?: readonly ReturnType<typeof agent>[];
  readonly applied?: Readonly<Record<string, string>>;
  /** The running instance of the Node; another one after a restart. */
  readonly instanceId?: string;
  readonly natives?: readonly Partial<typeof adoption>[];
  readonly nodes?: readonly object[];
  readonly projects?: readonly ReturnType<typeof project>[];
  readonly refuses?: string;
  readonly routines?: readonly ReturnType<typeof liveRoutine>[];
  /** The session listing names a source that failed. */
  readonly sourceFailed?: boolean;
  /** The session listing names a source that left sessions out. */
  readonly truncated?: boolean;
  readonly workspaces?: readonly object[];
};

/** A Node that holds every item of the synthetic file a plan can meet: the Project by the receipt of an earlier apply. */
const FULL: Held = {
  agents: [agent(REVIEWER.instructions)],
  applied: { [ORCHARD_COMMAND]: PROJECT_ID },
  natives: [adoption],
  nodes: [remoteNode(BUILD.name)],
  projects: [project(PROJECT_ID, "Orchard")],
  routines: [routine(DIGEST.prompt)],
};

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;

const keysOf = (value: unknown): readonly string[] =>
  typeof value === "object" && value !== null
    ? Object.keys(value).toSorted()
    : [];

const refusal = (code: string): ScriptedAnswer => ({
  error: { code, message: "The Node refused.", retryable: false },
  ok: false,
});

const receiptOf = (commandId: string, id: string) => ({
  method: "receipt.get",
  receipt: {
    actorId,
    aggregateRevision: "1",
    commandId,
    createdAt: at,
    eventCursor: "4",
    method: "project.register",
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id, type: "project" },
    updatedAt: at,
  },
  result: {},
});

/** The Node's native sessions one per page, so a listing of two takes two reads. */
const discovered = (
  { natives = [], sourceFailed = false, truncated = false }: Held,
  parameters: unknown,
) => {
  const start = Number(field(parameters, "cursor") ?? 0);
  const items = natives.slice(start, start + 1);
  return {
    groups: [],
    groupsTruncated: false,
    includesContentFields: false,
    items,
    method: "discovery.sessions.list",
    ...(start + 1 < natives.length ? { nextCursor: String(start + 1) } : {}),
    since: at,
    sourceErrors: sourceFailed
      ? [
          {
            code: "source_unavailable",
            message: "The store did not answer.",
            source: "claude",
          },
        ]
      : [],
    sources: ["claude", "codex"],
    summary: {
      bySource: { claude: 0, codex: items.length },
      excluded: { maiaOwned: 0, outsideRoots: 0, subagent: 0 },
      orphaned: 0,
      total: items.length,
    },
    ...(truncated ? { truncatedSources: ["codex"] } : {}),
  };
};

/** The Node's Projects one per page, so a list of two takes two reads. */
const projectPage = ({ projects = [] }: Held, parameters: unknown) => {
  const start = Number(field(parameters, "afterCursor"));
  return {
    items: projects.slice(start, start + 1),
    method: "project.list",
    ...(start + 1 < projects.length ? { nextCursor: String(start + 1) } : {}),
  };
};

/** The result of each read a plan sends, from what the Node holds. */
const resultsOf = (held: Held, parameters: unknown) =>
  new Map<string, object>([
    ["agents.list", { items: held.agents ?? [], method: "agents.list" }],
    ["discovery.sessions.list", discovered(held, parameters)],
    [
      "node.remote.list",
      { method: "node.remote.list", nodes: held.nodes ?? [] },
    ],
    ["project.list", projectPage(held, parameters)],
    [
      "routine.list",
      {
        items: (held.routines ?? []).filter(
          ({ state }) => state === field(parameters, "state"),
        ),
        method: "routine.list",
      },
    ],
    [
      "workspace.list",
      {
        items: (held.workspaces ?? []).filter(
          (workspace) =>
            field(workspace, "projectId") === field(parameters, "projectId"),
        ),
        method: "workspace.list",
      },
    ],
  ]);

/** A Node that answers the reads of a plan and refuses everything else. */
const nodeHolding =
  (held: Held) =>
  (payload: unknown): ScriptedAnswer => {
    const method = String(field(payload, "method"));
    const parameters = field(payload, "parameters");
    if (method === held.refuses) return refusal("node_unavailable");
    if (method === "receipt.get") {
      const commandId = String(field(parameters, "commandId"));
      const id = held.applied?.[commandId];
      return id === undefined
        ? refusal("resource_not_found")
        : { ok: true, result: receiptOf(commandId, id) };
    }
    const result = resultsOf(held, parameters).get(method);
    return result === undefined
      ? refusal("permission_denied")
      : { ok: true, result };
  };

/** Every test file lives under one root that this file removes when it ends. */
let root = "";

before(async () => {
  root = await mkdtemp(join(tmpdir(), "maia-migrate-plan-"));
});

after(async () => {
  await rm(root, { force: true, recursive: true });
});

/** A migration file holding the document; a string goes in unchanged. */
const fileOf = async (document: unknown): Promise<string> => {
  const path = join(await mkdtemp(join(root, "case-")), "migration.json");
  await writeFile(
    path,
    typeof document === "string" ? document : JSON.stringify(document),
  );
  return path;
};

type Options = {
  /** How the scripted Node answers, in place of one that holds `held`. */
  readonly answer?: (payload: unknown) => ScriptedAnswer;
  /** The `migrate` leaf to run; `plan` by default. */
  readonly command?: "apply" | "plan" | "verify";
  /** How the command reaches its Node, in place of the scripted Node. */
  readonly connector?: CliNodeConnector;
  readonly flags?: readonly string[];
  readonly held?: Held;
  /** A person sits at the terminal and standard input holds text. */
  readonly person?: boolean;
  /** What standard input holds, with no person at the terminal. */
  readonly piped?: string;
  readonly text?: boolean;
};

type Run = {
  readonly asked: readonly string[];
  readonly code: number;
  readonly methods: readonly string[];
  readonly read: readonly string[];
  readonly requests: readonly unknown[];
  readonly stderr: string;
  readonly stdout: string;
};

const say = (sink: string[]) => (line: string) => {
  sink.push(line);
};

/** One `migrate plan` over a scripted Node; without `person`, no terminal and closed standard input. */
const runPlan = async (
  argv: readonly string[],
  {
    answer,
    command = "plan",
    connector,
    held = {},
    person = false,
    piped,
    text = false,
  }: Options = {},
): Promise<Run> => {
  const asked: string[] = [];
  const read: string[] = [];
  const stderr: string[] = [];
  const stdout: string[] = [];
  const requests: unknown[] = [];
  const io: CliIo = {
    ...(person
      ? {
          interactive: true,
          prompt: (question: string) =>
            Effect.sync(() => {
              asked.push(question);
              return "yes";
            }),
          stdin: () =>
            Effect.sync(() => {
              read.push("stdin");
              return "{}";
            }),
        }
      : {}),
    ...(piped === undefined ? {} : { stdin: () => Effect.succeed(piped) }),
    stderr: say(stderr),
    stdout: say(stdout),
  };
  const local = scriptedDependencies(
    connector ??
      scriptedConnector(
        scriptedConnection(
          scriptedTransport(answer ?? nodeHolding(held), requests),
          {
            ...NODE_STATUS,
            instanceId: held.instanceId ?? NODE_STATUS.instanceId,
          },
        ),
      ),
  );
  const cli = makeCli((profile) => local(profile));
  const code = await Effect.runPromise(
    cli(
      [...(text ? [] : ["--json"]), "migrate", command, ...argv],
      "0.0.0",
      io,
    ),
  );
  return {
    asked,
    code,
    methods: requests.map((payload) => String(field(payload, "method"))),
    read,
    requests,
    stderr: stderr.join(""),
    stdout: stdout.join(""),
  };
};

const plan = async (document: unknown, options: Options = {}): Promise<Run> =>
  runPlan(
    ["--from", await fileOf(document), ...(options.flags ?? [])],
    options,
  );

const HASH = /^sha256:[0-9a-f]{64}$/u;
const COMMAND_ID = /^command_[0-9a-f]{32}$/u;
const HASHES = new Set(["contentHash", "digest", "fileHash"]);

/** The plan a run printed, as the command wrote it. */
const written = (run: Run): unknown => {
  const line: unknown = JSON.parse(run.stdout);
  assert.equal(field(line, "ok"), true);
  return field(field(line, "result"), "result");
};

/**
 * The printed plan with each hash and command ID of the right shape replaced
 * by its field's name, to compare a plan's shape; the tests of the hashes
 * read `written`.
 */
const printed = (run: Run): unknown => {
  const line: unknown = JSON.parse(
    run.stdout,
    (key: string, value: unknown): unknown => {
      if (typeof value !== "string") return value;
      if (key === "commandId" && COMMAND_ID.test(value)) return "<commandId>";
      return HASHES.has(key) && HASH.test(value) ? `<${key}>` : value;
    },
  );
  assert.equal(field(line, "ok"), true);
  return field(line, "result");
};

type Decided = Readonly<Record<string, boolean | string>> & {
  readonly action: string;
};

const item = (sourceId: string, decision: Decided): Decided => ({
  ...decision,
  commandId: "<commandId>",
  contentHash: "<contentHash>",
  sourceId,
});

/** A class as the plan prints it: its items and the count of each action. */
const counted = (items: readonly Decided[], extra: object = {}) => {
  const [create, exists, skip] = ["create", "exists", "skip"].map(
    (kind) => items.filter(({ action }) => action === kind).length,
  );
  return { count: items.length, create, exists, items, skip, ...extra };
};

const CREATE = { action: "create" };
const held = (id: string, matchedBy: string) => ({
  action: "exists",
  id,
  matchedBy,
});
const skipped = (reason: string) => ({ action: "skip", reason });
/** A skip that comes from what the Node holds. */
const unmatchedSkip = (reason: string) => ({
  ...skipped(reason),
  unmatched: true,
});

const LANTERN = item(
  "project-lantern",
  skipped(
    "A Project registers from a folder on the Node's machine: give 'path'.",
  ),
);
const SESSION_FILE = item(
  "session-42",
  skipped("No importer reads a transcript file yet."),
);
const DEPENDENCY = skipped("The plan skips an item it refers to.");
const GONE = skipped(
  "An earlier import made this item and the Node no longer lists it.",
);
const UNLISTED = unmatchedSkip(
  "The Node does not list this native session among those of the last 365 days.",
);
const INCOMPLETE = unmatchedSkip(
  "The Node did not list every native session, so the plan cannot place this one: plan again.",
);
const SAME_NAME = unmatchedSkip(
  "A Project of this name exists; the plan cannot tell whether it is the same repository.",
);

const MEMORY_REASON = "Maia has no Agent memory store yet.";
const SKILLS_REASON =
  "A Node takes its skills as one set pinned by digest; no operation adds one referenced skill yet.";

/** The two classes no operation imports yet: their items and the reason, with no roadmap row. */
const NOT_IMPORTABLE = {
  memory: counted(
    [
      {
        action: "skip",
        contentHash: "<contentHash>",
        reason: MEMORY_REASON,
        sourceId: "agent-reviewer/note-1",
      },
    ],
    { notImportable: { reason: MEMORY_REASON } },
  ),
  skills: counted(
    [
      {
        action: "skip",
        contentHash: "<contentHash>",
        reason: SKILLS_REASON,
        sourceId: "skill-release-notes",
      },
    ],
    { notImportable: { reason: SKILLS_REASON } },
  ),
};

/** One class of a printed plan. */
const classOf = (run: Run, name: string): unknown =>
  field(field(field(printed(run), "result"), "classes"), name);

const LOCAL = {
  instanceId: NODE_STATUS.instanceId,
  name: "local",
  profile: NODE_STATUS.profile,
};

const planOf = (classes: object, node: object = LOCAL) => ({
  command: "migrate.plan",
  result: {
    classes: { ...NOT_IMPORTABLE, ...classes },
    digest: "<digest>",
    fileHash: "<fileHash>",
    node,
    schema: "maia.migration/v1",
  },
});

void test("plans the synthetic set-up on a Node that holds nothing: counts, hashes, the Node and one digest", async () => {
  const run = await plan(MIGRATION);
  assert.equal(run.code, 0);
  assert.equal(run.stderr, "");
  assert.equal(run.stdout.trimEnd().split("\n").length, 1);
  assert.deepEqual(
    printed(run),
    planOf({
      agents: counted([item("agent-reviewer", CREATE)]),
      hosts: counted([item("host-build", CREATE)]),
      projects: counted([item("project-orchard", CREATE), LANTERN]),
      routines: counted([item("routine-digest", CREATE)]),
      sessions: counted([item("session-41", UNLISTED), SESSION_FILE]),
    }),
  );
});

void test("forecasts an adoption for a native session the Node lists, and skips one the Node does not list", async () => {
  const [listed, other, absent] = await Promise.all([
    plan(MIGRATION, { held: { natives: [native] } }),
    plan(MIGRATION, {
      held: { natives: [{ ...native, nativeId: "thread-9" }] },
    }),
    plan(MIGRATION),
  ]);
  assert.deepEqual(
    [listed, other, absent].map((run) => classOf(run, "sessions")),
    [
      counted([item("session-41", CREATE), SESSION_FILE]),
      counted([item("session-41", UNLISTED), SESSION_FILE]),
      counted([item("session-41", UNLISTED), SESSION_FILE]),
    ],
  );
  assert.deepEqual(
    listed.requests
      .filter(
        (payload) => field(payload, "method") === "discovery.sessions.list",
      )
      .map((payload) => field(field(payload, "parameters"), "adopted")),
    [undefined],
  );
});

void test("reads every page of the Node's native sessions", async () => {
  const run = await plan(MIGRATION, {
    held: { natives: [{ ...native, nativeId: "thread-9" }, adoption] },
  });
  assert.deepEqual(
    run.requests
      .filter(
        (payload) => field(payload, "method") === "discovery.sessions.list",
      )
      .map((payload) => field(field(payload, "parameters"), "cursor")),
    [undefined, "1"],
  );
  assert.deepEqual(
    classOf(run, "sessions"),
    counted([item("session-41", held(SESSION_ID, "native-id")), SESSION_FILE]),
  );
});

void test("meets what the Node holds: a Project by its receipt, the rest by name, definition and native id", async () => {
  const run = await plan(MIGRATION, { held: FULL });
  assert.equal(run.code, 0);
  assert.deepEqual(
    printed(run),
    planOf({
      agents: counted([item("agent-reviewer", held(AGENT_ID, "name"))]),
      hosts: counted([item("host-build", held(BUILD.name, "name"))]),
      projects: counted([
        item("project-orchard", held(PROJECT_ID, "source-id")),
        LANTERN,
      ]),
      routines: counted([item("routine-digest", held(ROUTINE_ID, "name"))]),
      sessions: counted([
        item("session-41", held(SESSION_ID, "native-id")),
        SESSION_FILE,
      ]),
    }),
  );
});

void test("skips a Project of the same name, and binds nothing to it", async () => {
  const run = await plan(MIGRATION, { held: { ...FULL, applied: {} } });
  assert.equal(run.code, 0);
  assert.deepEqual(
    printed(run),
    planOf({
      agents: counted([item("agent-reviewer", DEPENDENCY)]),
      hosts: counted([item("host-build", held(BUILD.name, "name"))]),
      projects: counted([item("project-orchard", SAME_NAME), LANTERN]),
      routines: counted([item("routine-digest", DEPENDENCY)]),
      sessions: counted([item("session-41", DEPENDENCY), SESSION_FILE]),
    }),
  );
  assert.deepEqual(
    run.methods.filter(
      (method) => method === "agents.list" || method === "routine.list",
    ),
    [],
  );
});

void test("meets an item an earlier apply made by its source id, whatever its name is now, and marks the drift", async () => {
  const run = await plan(MIGRATION, {
    held: {
      applied: { [ORCHARD_COMMAND]: "project_07" },
      projects: [project("project_01", "Other"), project("project_07", "New")],
    },
  });
  assert.deepEqual(
    run.methods.filter((method) => method === "project.list"),
    ["project.list", "project.list"],
  );
  assert.deepEqual(
    classOf(run, "projects"),
    counted([
      item("project-orchard", {
        ...held("project_07", "source-id"),
        drift: true,
      }),
      LANTERN,
    ]),
  );
});

void test("keeps the source ids of another origin apart", async () => {
  const run = await plan(
    { ...MIGRATION, origin: "studio-server" },
    {
      held: {
        applied: { [ORCHARD_COMMAND]: "project_07" },
        projects: [project("project_07", "Renamed")],
      },
    },
  );
  assert.deepEqual(
    classOf(run, "projects"),
    counted([item("project-orchard", CREATE), LANTERN]),
  );
});

void test("skips an item an earlier apply made that the Node lists no more, and what refers to it, whatever its own receipt says", async () => {
  const run = await plan(MIGRATION, {
    held: {
      applied: {
        [commandOf("agents", "agent-reviewer")]: AGENT_ID,
        [ORCHARD_COMMAND]: "project_07",
      },
    },
  });
  assert.equal(run.code, 0);
  assert.deepEqual(
    classOf(run, "projects"),
    counted([item("project-orchard", GONE), LANTERN]),
  );
  assert.deepEqual(
    ["agents", "routines"].map((name) => classOf(run, name)),
    [
      counted([item("agent-reviewer", DEPENDENCY)]),
      counted([item("routine-digest", DEPENDENCY)]),
    ],
  );
});

/** A Node on which an earlier apply made every importable item of the synthetic file. */
const APPLIED: Held = {
  ...FULL,
  applied: {
    [commandOf("agents", "agent-reviewer")]: AGENT_ID,
    [commandOf("hosts", "host-build")]: BUILD.name,
    [commandOf("routines", "routine-digest")]: ROUTINE_ID,
    [commandOf("sessions", "session-41")]: SESSION_ID,
    [ORCHARD_COMMAND]: PROJECT_ID,
  },
};

const CLASSES = ["agents", "routines", "sessions", "hosts"];
const SOURCE_IDS = [
  "agent-reviewer",
  "routine-digest",
  "session-41",
  "host-build",
];

/** The decision of the first item of each class a receipt can match, besides Projects. */
const firstOf = (run: Run): readonly unknown[] =>
  CLASSES.map((name) => field(field(classOf(run, name), "items"), "0"));

void test("a receipt counts while the Node lists its record: a disabled Agent, a routine no longer live, a released adoption and a removed host are skipped", async () => {
  const [listed, removed, fired, unknown] = await Promise.all([
    plan(MIGRATION, { held: APPLIED }),
    plan(MIGRATION, {
      held: {
        ...APPLIED,
        agents: [agent(REVIEWER.instructions, { state: "disabled" })],
        natives: [native],
        nodes: [],
      },
    }),
    plan(MIGRATION, {
      held: {
        ...APPLIED,
        routines: [
          {
            ...routine(DIGEST.prompt),
            nextFireAt: undefined,
            state: "disabled",
          },
        ],
      },
    }),
    plan(MIGRATION, { held: { ...APPLIED, natives: [], truncated: true } }),
  ]);
  const ids = [AGENT_ID, ROUTINE_ID, SESSION_ID, BUILD.name];
  assert.deepEqual(
    firstOf(listed),
    SOURCE_IDS.map((sourceId, index) =>
      item(sourceId, held(ids[index] ?? "", "source-id")),
    ),
  );
  assert.deepEqual(firstOf(removed), [
    item("agent-reviewer", GONE),
    item("routine-digest", DEPENDENCY),
    item("session-41", GONE),
    item("host-build", GONE),
  ]);
  assert.deepEqual(firstOf(fired)[1], item("routine-digest", GONE));
  assert.deepEqual(firstOf(unknown)[2], item("session-41", INCOMPLETE));
});

void test("skips a routine of an agent still to create when a live routine has its name", async () => {
  const run = await plan(MIGRATION, { held: { ...FULL, agents: [] } });
  assert.deepEqual(
    classOf(run, "agents"),
    counted([item("agent-reviewer", CREATE)]),
  );
  assert.deepEqual(
    classOf(run, "routines"),
    counted([
      item(
        "routine-digest",
        unmatchedSkip(
          "A live routine has this name, and its Agent is still to create.",
        ),
      ),
    ]),
  );
});

void test("skips a session it cannot place when the Node's listing is incomplete, and keeps one the listing shows", async () => {
  const runs = await Promise.all([
    plan(MIGRATION, { held: { truncated: true } }),
    plan(MIGRATION, { held: { sourceFailed: true } }),
    plan(MIGRATION, { held: { ...FULL, truncated: true } }),
    plan(MIGRATION, { held: { natives: [native], sourceFailed: true } }),
  ]);
  assert.deepEqual(
    runs.map((run) => classOf(run, "sessions")),
    [
      counted([item("session-41", INCOMPLETE), SESSION_FILE]),
      counted([item("session-41", INCOMPLETE), SESSION_FILE]),
      counted([
        item("session-41", held(SESSION_ID, "native-id")),
        SESSION_FILE,
      ]),
      counted([item("session-41", CREATE), SESSION_FILE]),
    ],
  );
});

void test("skips an agent whose namesake is disabled or runs on another executor", async () => {
  const runs = await Promise.all(
    [{ state: "disabled" }, { harness: "claude-code" }].map((other) =>
      plan(MIGRATION, {
        held: { ...FULL, agents: [agent(REVIEWER.instructions, other)] },
      }),
    ),
  );
  assert.deepEqual(
    runs.map((run) => classOf(run, "agents")),
    runs.map(() =>
      counted([
        item(
          "agent-reviewer",
          unmatchedSkip(
            "An Agent of this name is disabled, or holds another instruction or executor.",
          ),
        ),
      ]),
    ),
  );
});

void test("skips a host over another transport, and one registered at another address", async () => {
  const [tunnel, moved] = await Promise.all([
    plan(
      {
        ...MIGRATION,
        hosts: [{ ...BUILD, reach: { ...BUILD.reach, transport: "tunnel" } }],
      },
      { held: FULL },
    ),
    plan(MIGRATION, {
      held: { nodes: [remoteNode(BUILD.name, "ops@build-9.example.com")] },
    }),
  ]);
  assert.deepEqual(
    [tunnel, moved].map((run) => classOf(run, "hosts")),
    [
      counted([
        item("host-build", skipped("A Node reaches another machine over ssh.")),
      ]),
      counted([
        item(
          "host-build",
          unmatchedSkip(
            "A remote Node of this name is registered at another address.",
          ),
        ),
      ]),
    ],
  );
});

void test("a host counts while the registry lists it as ready, by its name or by its receipt", async () => {
  const [failed, leaving] = await Promise.all([
    plan(MIGRATION, {
      held: {
        nodes: [{ ...remoteNode(BUILD.name), state: "install_failed" }],
      },
    }),
    plan(MIGRATION, {
      held: {
        ...APPLIED,
        nodes: [{ ...remoteNode(BUILD.name), state: "remove_failed" }],
      },
    }),
  ]);
  assert.deepEqual(
    [failed, leaving].map((run) => classOf(run, "hosts")),
    [
      counted([
        item(
          "host-build",
          unmatchedSkip(
            "The registry holds a remote Node of this name that is not ready.",
          ),
        ),
      ]),
      counted([item("host-build", GONE)]),
    ],
  );
});

void test("skips an agent of the same name and another instruction, and a routine it cannot place", async () => {
  const run = await plan(
    {
      ...MIGRATION,
      routines: [
        DIGEST,
        {
          ...DIGEST,
          agent: undefined,
          executor: "Some Runner",
          name: "weekly",
          sourceId: "routine-weekly",
        },
        {
          ...DIGEST,
          agent: undefined,
          name: "nobody",
          sourceId: "routine-nobody",
        },
      ],
    },
    { held: { ...FULL, agents: [agent("Write the release notes.")] } },
  );
  assert.deepEqual(
    classOf(run, "agents"),
    counted([
      item(
        "agent-reviewer",
        unmatchedSkip(
          "An Agent of this name is disabled, or holds another instruction or executor.",
        ),
      ),
    ]),
  );
  assert.deepEqual(
    classOf(run, "routines"),
    counted([
      item("routine-digest", DEPENDENCY),
      item(
        "routine-weekly",
        skipped(
          "The routine does not fit a Node routine: check its name, executor and prompt.",
        ),
      ),
      item(
        "routine-nobody",
        skipped("A routine names who runs it: give 'agent' or 'executor'."),
      ),
    ]),
  );
});

/** Routines of every schedule kind: two an executor runs, one of them paused, and one an agent runs. */
const SCHEDULED = [
  {
    executor: "codex-cli",
    name: "every-half-hour",
    project: "project-orchard",
    prompt: "Check the build queue.",
    schedule: { everyMinutes: 30, startsAt: "2026-10-01T09:00:00.000Z" },
    sourceId: "routine-interval",
  },
  {
    agent: "agent-reviewer",
    name: "release-day",
    project: "project-orchard",
    prompt: "Draft the release notes.",
    schedule: { at: "2027-01-04T09:00:00.000Z" },
    sourceId: "routine-once",
  },
  {
    enabled: false,
    executor: "codex-cli",
    name: "after-each-session",
    project: "project-orchard",
    prompt: "File what the session left open.",
    schedule: { event: "session.completed" },
    sourceId: "routine-event",
  },
] as const;

/** The routine the Node holds once an apply made one of `SCHEDULED`. */
const scheduledLive = (index: number, change: object = {}) => {
  const { name, prompt, schedule, ...rest } = SCHEDULED[index] ?? SCHEDULED[0];
  return liveRoutine(
    {
      name,
      schedule,
      template: {
        ...("agent" in rest
          ? { agentId: AGENT_ID }
          : { executor: rest.executor }),
        projectId: PROJECT_ID,
        prompt,
        ...change,
      },
    },
    {
      id: `routine_${String(index).repeat(32)}`,
      state: "enabled" in rest ? "paused" : "active",
    },
  );
};

void test("plans an interval, a one-time and an event routine, run by an executor or an agent, paused or not", async () => {
  const file = { ...MIGRATION, routines: SCHEDULED };
  const [fresh, same, other] = await Promise.all([
    plan(file, { held: FULL }),
    plan(file, {
      held: {
        ...FULL,
        routines: [0, 1, 2].map((index) => scheduledLive(index)),
      },
    }),
    plan(file, {
      held: {
        ...FULL,
        routines: [scheduledLive(0, { prompt: "Another prompt." })],
      },
    }),
  ]);
  const sourceIds = SCHEDULED.map(({ sourceId }) => sourceId);
  assert.deepEqual(
    classOf(fresh, "routines"),
    counted(sourceIds.map((sourceId) => item(sourceId, CREATE))),
  );
  assert.deepEqual(
    classOf(same, "routines"),
    counted(
      sourceIds.map((sourceId, index) =>
        item(sourceId, held(`routine_${String(index).repeat(32)}`, "name")),
      ),
    ),
  );
  assert.deepEqual(
    field(field(classOf(other, "routines"), "items"), "0"),
    item(
      "routine-interval",
      unmatchedSkip(
        "A live routine has this name and another definition: disable it, then import again.",
      ),
    ),
  );
});

void test("skips hosts under '--node': a host registers on this machine's Node", async () => {
  const run = await plan(MIGRATION, {
    flags: ["--node", BUILD.name],
    held: { nodes: [remoteNode(BUILD.name)] },
  });
  assert.equal(run.code, 0);
  assert.equal(
    field(field(field(printed(run), "result"), "node"), "name"),
    BUILD.name,
  );
  assert.deepEqual(
    classOf(run, "hosts"),
    counted([
      item(
        "host-build",
        skipped(
          "A host registers on this machine's Node: plan it without '--node'.",
        ),
      ),
    ]),
  );
});

void test("sends the Node reads and nothing else, whatever it holds", async () => {
  const runs = await Promise.all([
    plan(MIGRATION),
    plan(MIGRATION, { held: FULL }),
    plan(MIGRATION, { flags: ["--node", BUILD.name], held: FULL }),
    plan({ origin: MIGRATION.origin, schema: "maia.migration/v1" }),
  ]);
  assert.deepEqual(
    runs.map(({ code }) => code),
    [0, 0, 0, 0],
  );
  assert.deepEqual(
    runs.map(({ methods }) => [...new Set(methods)].toSorted()),
    [
      [
        "discovery.sessions.list",
        "node.remote.list",
        "project.list",
        "receipt.get",
      ],
      READS,
      READS.filter((method) => method !== "node.remote.list"),
      [],
    ],
  );
});

const digestOf = (run: Run): unknown => field(written(run), "digest");

void test("gives the same digest for the same file and Node, and another when the file, what the Node holds or the Node changes", async () => {
  const [first, second, edited, fuller, remote, restarted] = await Promise.all([
    plan(MIGRATION),
    plan(MIGRATION),
    plan({
      ...MIGRATION,
      routines: [{ ...DIGEST, prompt: "Summarise the open pull requests." }],
    }),
    plan(MIGRATION, { held: FULL }),
    plan(MIGRATION, {
      flags: ["--node", BUILD.name],
      held: { nodes: [remoteNode(BUILD.name)] },
    }),
    plan(MIGRATION, { held: { instanceId: "instance_cli_status_02" } }),
  ]);
  assert.match(String(digestOf(first)), HASH);
  assert.equal(second.stdout, first.stdout);
  assert.equal(
    new Set([first, edited, fuller, remote, restarted].map(digestOf)).size,
    5,
  );
});

const sha256 = (text: string): string =>
  `sha256:${createHash("sha256").update(text).digest("hex")}`;

/** A value as JSON with its keys sorted at every depth, written apart from the command's own code. */
const sortedJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(sortedJson).join(",")}]`;
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  return `{${Object.keys(value)
    .toSorted()
    .map((key) => `${JSON.stringify(key)}:${sortedJson(field(value, key))}`)
    .join(",")}}`;
};

/** The same value with the keys of every object in the opposite order. */
const reversed = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(reversed);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .toReversed()
      .map(([key, nested]) => [key, reversed(nested)]),
  );
};

/** The content hash the plan printed for one item of a class. */
const hashIn = (run: Run, kind: string, sourceId: string): unknown => {
  const items = field(field(field(written(run), "classes"), kind), "items");
  return Array.isArray(items)
    ? field(
        items.find((entry: unknown) => field(entry, "sourceId") === sourceId),
        "contentHash",
      )
    : undefined;
};

void test("hashes an item as its JSON with sorted keys, so any key order of the file gives the same plan", async () => {
  const [run, reordered] = await Promise.all([
    plan(MIGRATION),
    plan(reversed(MIGRATION)),
  ]);
  assert.notEqual(
    JSON.stringify(reversed(MIGRATION)),
    JSON.stringify(MIGRATION),
  );
  assert.equal(reordered.stdout, run.stdout);
  assert.equal(
    hashIn(run, "projects", "project-lantern"),
    sha256(
      '{"name":"Lantern","remote":"https://git.example.com/studio/lantern.git","sourceId":"project-lantern"}',
    ),
  );
});

void test("an agent's hash leaves its memory out, and each memory entry has its own", async () => {
  const remembered = {
    ...MIGRATION,
    agents: [
      {
        ...REVIEWER,
        memory: [
          { ...REVIEWER.memory[0], text: "The team merges on Fridays." },
        ],
      },
    ],
  };
  const [run, edited] = await Promise.all([plan(MIGRATION), plan(remembered)]);
  const persona = sha256(
    '{"executor":"codex-cli","instructions":"Review each pull request for correctness.","name":"Reviewer","project":"project-orchard","sourceId":"agent-reviewer"}',
  );
  assert.deepEqual(
    [run, edited].map((plan_) => hashIn(plan_, "agents", "agent-reviewer")),
    [persona, persona],
  );
  assert.deepEqual(
    [run, edited].map((plan_) =>
      hashIn(plan_, "memory", "agent-reviewer/note-1"),
    ),
    [
      sha256(
        '{"createdAt":"2026-10-01T09:00:00Z","sourceId":"note-1","text":"The team merges on green checks."}',
      ),
      sha256(
        '{"createdAt":"2026-10-01T09:00:00Z","sourceId":"note-1","text":"The team merges on Fridays."}',
      ),
    ],
  );
  assert.notEqual(digestOf(edited), digestOf(run));
});

void test("the digest covers a hash of the whole file, the Node's identity and the forecast", async () => {
  const run = await plan(MIGRATION, { held: FULL });
  const result = written(run);
  const body = {
    classes: field(result, "classes"),
    fileHash: field(result, "fileHash"),
    node: field(result, "node"),
    schema: field(result, "schema"),
  };
  assert.equal(body.fileHash, sha256(sortedJson(MIGRATION)));
  assert.deepEqual(keysOf(result), [...Object.keys(body), "digest"].toSorted());
  assert.equal(field(result, "digest"), sha256(sortedJson(body)));
  assert.equal(/[A-Z]{2,4}-\d+[a-z]?\b/u.test(run.stdout), false);
});

void test("prints a plan for a person: a line per class and item, then the digest and the Node", async () => {
  const run = await plan(MIGRATION, { held: FULL, text: true });
  const lines = run.stdout.trimEnd().split("\n");
  assert.equal(run.code, 0);
  assert.deepEqual(
    lines
      .filter((line) => !line.startsWith("\t"))
      .map((line) => line.split("\t")),
    [
      ["projects", "2", "create 0, exists 1, skip 1"],
      ["agents", "1", "create 0, exists 1, skip 0"],
      ["memory", "1", `not importable yet: ${MEMORY_REASON}`],
      ["routines", "1", "create 0, exists 1, skip 0"],
      ["skills", "1", `not importable yet: ${SKILLS_REASON}`],
      ["sessions", "2", "create 0, exists 1, skip 1"],
      ["hosts", "1", "create 0, exists 1, skip 0"],
      [
        "digest",
        String(digestOf(await plan(MIGRATION, { held: FULL }))),
        "Node local",
        NODE_STATUS.instanceId,
      ],
    ],
  );
  assert.match(
    lines[1] ?? "",
    /^\texists\tproject-orchard\tsha256:[0-9a-f]{64}\tproject_01 by source-id$/u,
  );
  const empty = await plan(MIGRATION, { text: true });
  assert.match(
    empty.stdout.split("\n")[1] ?? "",
    /^\tcreate\tproject-orchard\tsha256:[0-9a-f]{64}\tno match found; the Node may still refuse$/u,
  );
});

void test("never asks a person and never reads standard input", async () => {
  const [closed, person] = await Promise.all([
    plan(MIGRATION),
    plan(MIGRATION, { person: true }),
  ]);
  assert.equal(person.code, 0);
  assert.equal(person.stdout, closed.stdout);
  assert.deepEqual([person.asked, person.read], [[], []]);
});

/** A made-up value with the shape of a key; no output may hold it. */
const KEY = "k9".repeat(20);

void test("refuses an invalid file with code 64, naming the item and field, before any Node call", async () => {
  const run = await plan({
    ...MIGRATION,
    projects: [
      MIGRATION.projects[0],
      { ...MIGRATION.projects[1], credential: { secret: KEY } },
    ],
  });
  assert.equal(run.code, 64);
  assert.equal(run.stdout, "");
  assert.deepEqual(run.methods, []);
  assert.equal(run.stderr.includes(KEY), false);
  assert.equal(run.stderr.trimEnd().split("\n").length, 1);
  assert.deepEqual(field(JSON.parse(run.stderr), "error"), {
    code: "invalid_argument",
    message:
      "The file is not a maia.migration/v1 document: projects 1 credential secret invalid value.",
    retryable: false,
  });
});

void test("refuses a file of another version with code 64, naming the version this CLI reads", async () => {
  const run = await plan({ ...MIGRATION, schema: "maia.migration/v2" });
  assert.deepEqual([run.code, run.stdout, run.methods], [64, "", []]);
  assert.deepEqual(field(JSON.parse(run.stderr), "error"), {
    code: "invalid_argument",
    message:
      "The file is of another version of the format: this CLI reads maia.migration/v1.",
    retryable: false,
  });
});

void test("refuses a missing option, a missing file, text that is not JSON and a file over 1 MiB with code 64", async () => {
  const runs = await Promise.all([
    runPlan([]),
    runPlan(["--from", join(root, "absent.json")]),
    plan(`{"token": "${KEY}"`),
    runPlan(["--from", join(root, "absent.json"), "extra"]),
    plan(`${JSON.stringify(MIGRATION)}${" ".repeat(1024 * 1024)}`),
  ]);
  assert.deepEqual(
    runs.map(({ code, methods, stdout }) => [code, methods, stdout]),
    runs.map(() => [64, [], ""]),
  );
  assert.equal(
    runs.some(({ stderr }) => stderr.includes(KEY)),
    false,
  );
  assert.match(runs[0]?.stderr ?? "", /Option '--from' is required\./u);
  assert.match(runs[1]?.stderr ?? "", /must name a readable JSON file/u);
  assert.match(
    runs[2]?.stderr ?? "",
    /The migration file is not valid JSON\./u,
  );
  assert.match(runs[4]?.stderr ?? "", /must be at most 1048576 bytes\./u);
});

void test("ends with the Node's refusal and its exit code, and prints no plan", async () => {
  const runs = await Promise.all(
    ["project.list", "receipt.get", "discovery.sessions.list"].map((refuses) =>
      plan(MIGRATION, { held: { refuses } }),
    ),
  );
  assert.deepEqual(
    runs.map(({ code, stderr, stdout }) => [
      code,
      stdout,
      field(field(JSON.parse(stderr), "error"), "code"),
    ]),
    runs.map(() => [69, "", "node_unavailable"]),
  );
});

void test("a file with nothing to read still ends with the Node's own answer to the connection", async () => {
  const refused = Object.assign(new Error("Refused."), {
    remoteError: {
      code: "authentication_failed",
      message: "The Node refused this command's identity.",
      retryable: false,
    },
  });
  const connectors: readonly CliNodeConnector[] = [
    () => Effect.fail(refused),
    () => Effect.fail(new Error("No Node in this test.")),
  ];
  const runs = await Promise.all(
    connectors.map((connector) =>
      plan(
        { origin: MIGRATION.origin, schema: MIGRATION.schema },
        { connector },
      ),
    ),
  );
  assert.deepEqual(
    runs.map(({ code, stderr, stdout }) => [
      code,
      stdout,
      field(field(JSON.parse(stderr), "error"), "code"),
    ]),
    [
      [77, "", "authentication_failed"],
      [69, "", "node_unavailable"],
    ],
  );
});

/** The operations an apply may send beyond a plan's reads: each class's own create, and the Workspace read of an adoption. */
const WRITES = new Set([
  "agents.change.confirm",
  "agents.change.preview",
  "node.remote.register.confirm",
  "node.remote.register.preview",
  "project.register",
  "routine.create.confirm",
  "routine.create.preview",
  "session.adopt.confirm",
  "session.adopt.preview",
]);

const writesOf = (run: Run): readonly string[] =>
  run.methods.filter((method) => WRITES.has(method));

const INPUT_DIGEST = `sha256:${"e".repeat(64)}`;
const LATER = "2026-10-01T00:05:00.000Z";
const issued = {
  actorId,
  expiresAt: LATER,
  inputDigest: INPUT_DIGEST,
  issuedAt: at,
  proof: "p".repeat(43),
};
const NEW_AGENT = `agent_${"d".repeat(32)}`;
const NEW_ROUTINE = `routine_${"f".repeat(32)}`;
const PREVIEW_ID = `adopt_${"A".repeat(43)}`;

const receiptFor = (
  method: string,
  commandId: string,
  [id, type]: readonly [string, string],
) => ({
  ...receiptOf(commandId, id).receipt,
  method,
  receiptId: `receipt_${id}`,
  target: { id, type },
});

/** A scripted Node that an apply changes: each confirmation adds its record and its receipt. */
type Changing = {
  /** The command an adoption's preview carried, which its confirmation does not repeat. */
  adopting?: string;
  held: Held;
  refuses?: string;
};

const text = (value: unknown, name: string): string =>
  String(field(value, name));

/** The Project, its main Workspace and the receipt `project.register` gives. */
const registered = (box: Changing, parameters: unknown) => {
  const commandId = text(parameters, "commandId");
  const id = "project_02";
  const record = project(id, text(parameters, "name"));
  const workspace = {
    createdAt: at,
    id: "workspace_02",
    kind: "local-main",
    name: "main",
    projectId: id,
    revision: "1",
    schemaVersion: 1,
    state: "ready",
    updatedAt: at,
  };
  const repository = {
    createdAt: at,
    id: "repository_02",
    locationId: "location_02",
    name: record.name,
    projectId: id,
    revision: "1",
    schemaVersion: 1,
    updatedAt: at,
    vcs: "git",
  };
  box.held = {
    ...box.held,
    applied: { ...box.held.applied, [commandId]: id },
    projects: [...(box.held.projects ?? []), record],
    workspaces: [...(box.held.workspaces ?? []), workspace],
  };
  return {
    checkout: {
      baseRevision: "a".repeat(40),
      branch: "main",
      createdAt: at,
      dirty: false,
      headRevision: "a".repeat(40),
      id: "checkout_02",
      locationId: repository.locationId,
      mode: "canonical",
      ownership: { cleanup: "never", kind: "canonical" },
      repositoryId: repository.id,
      revision: "1",
      role: "primary",
      schemaVersion: 1,
      state: "ready",
      updatedAt: at,
      workspaceId: workspace.id,
    },
    delivery: "new",
    method: "project.register",
    project: record,
    receipt: receiptFor("project.register", commandId, [id, "project"]),
    repository,
    workspace,
  };
};

const agentConfirmed = (box: Changing, parameters: unknown) => {
  const commandId = text(parameters, "commandId");
  const change = field(parameters, "change");
  const record = {
    ...agent(text(field(change, "spec"), "instruction")),
    id: NEW_AGENT,
    projectId: text(change, "projectId"),
  };
  box.held = {
    ...box.held,
    agents: [...(box.held.agents ?? []), record],
    applied: { ...box.held.applied, [commandId]: NEW_AGENT },
  };
  return {
    actorId,
    agent: record,
    commandId,
    delivery: "new",
    inputDigest: field(parameters, "inputDigest"),
    kind: "create",
    method: "agents.change.confirm",
    receipt: receiptFor("agents.change.confirm", commandId, [
      NEW_AGENT,
      "agent",
    ]),
  };
};

const routineConfirmed = (box: Changing, parameters: unknown) => {
  const commandId = text(parameters, "commandId");
  const record = liveRoutine(
    {
      name: text(parameters, "name"),
      schedule: new Object(field(parameters, "schedule")),
      template: new Object(field(parameters, "template")),
    },
    { id: NEW_ROUTINE },
  );
  box.held = {
    ...box.held,
    applied: { ...box.held.applied, [commandId]: NEW_ROUTINE },
    routines: [...(box.held.routines ?? []), record],
  };
  return {
    actorId,
    commandId,
    delivery: "new",
    inputDigest: field(parameters, "inputDigest"),
    method: "routine.create.confirm",
    receipt: receiptFor("routine.create.confirm", commandId, [
      NEW_ROUTINE,
      "routine",
    ]),
    routine: record,
  };
};

const ADOPTION = {
  connectionId: "connection_01",
  executor: native.executor,
  nativeId: NATIVE_ID,
  workingDirectory: "/srv/orchard",
  workingDirectoryOrigin: "original",
};

const adoptPreviewed = (box: Changing, parameters: unknown) => {
  box.adopting = text(parameters, "commandId");
  const { proof: _proof, ...previewed } = issued;
  return {
    ...previewed,
    ...ADOPTION,
    attestEnded: false,
    commandId: box.adopting,
    lastActivityAt: at,
    liveness: "ended",
    livenessEvidence: "no-pid-record",
    method: "session.adopt.preview",
    previewId: PREVIEW_ID,
    projectId: "project_02",
    workspaceId: text(parameters, "workspaceId"),
  };
};

const adopted = (box: Changing, parameters: unknown) => {
  const adopting = box.adopting ?? "";
  box.held = {
    ...box.held,
    applied: { ...box.held.applied, [adopting]: SESSION_ID },
    natives: (box.held.natives ?? []).map((item) => ({
      ...item,
      adoptedSessionId: SESSION_ID,
    })),
  };
  return {
    actorId,
    adoption: ADOPTION,
    commandId: adopting,
    delivery: "new",
    inputDigest: field(parameters, "inputDigest"),
    method: "session.adopt.confirm",
    receipt: receiptFor("session.adopt.confirm", adopting, [
      SESSION_ID,
      "session",
    ]),
    session: {
      createdAt: at,
      executor: { connectionId: ADOPTION.connectionId, kind: native.executor },
      id: SESSION_ID,
      projectId: "project_02",
      revision: "1",
      schemaVersion: 4,
      state: "stopped",
      updatedAt: at,
      workspaceId: "workspace_02",
      workspaceRevision: "1",
    },
  };
};

const hostConfirmed = (box: Changing, parameters: unknown) => {
  const commandId = text(parameters, "commandId");
  const name = text(parameters, "name");
  const record = {
    createdAt: at,
    executors: [],
    host: text(parameters, "host"),
    launcherPath: "/home/u/.maia/profiles/default/bridge",
    maiaVersion: "0.0.0",
    name,
    origin: "registered",
    profile: "default",
    revision: "1",
    schemaVersion: "maia.remote-node/v1",
    state: "ready",
    updatedAt: at,
  };
  box.held = {
    ...box.held,
    applied: { ...box.held.applied, [commandId]: name },
    nodes: [...(box.held.nodes ?? []), record],
  };
  return {
    actorId,
    commandId,
    delivery: "new",
    inputDigest: field(parameters, "inputDigest"),
    method: "node.remote.register.confirm",
    node: record,
    receipt: receiptFor("node.remote.register.confirm", commandId, [
      name,
      "remote_node",
    ]),
  };
};

/** Each create a scripted Node takes, and what it answers. */
const CHANGES = new Map<string, (box: Changing, parameters: unknown) => object>(
  [
    ["agents.change.confirm", agentConfirmed],
    [
      "agents.change.preview",
      (_box, parameters) => ({
        ...issued,
        agentId: NEW_AGENT,
        change: field(parameters, "change"),
        commandId: field(parameters, "commandId"),
        method: "agents.change.preview",
      }),
    ],
    ["node.remote.register.confirm", hostConfirmed],
    [
      "node.remote.register.preview",
      (_box, parameters) => ({
        ...issued,
        commandId: field(parameters, "commandId"),
        method: "node.remote.register.preview",
        name: field(parameters, "name"),
        plan: {
          host: field(parameters, "host"),
          instanceId: "instance_build_1",
          launcherPath: "/home/u/.maia/profiles/default/bridge",
          maiaVersion: "0.0.0",
          profile: "default",
        },
        planDigest: INPUT_DIGEST,
      }),
    ],
    ["project.register", registered],
    ["routine.create.confirm", routineConfirmed],
    [
      "routine.create.preview",
      (_box, parameters) => ({
        ...(new Object(parameters) as object),
        ...issued,
        method: "routine.create.preview",
        nextFires: ["2026-10-02T05:30:00.000Z"],
        routineId: NEW_ROUTINE,
      }),
    ],
    ["session.adopt.confirm", adopted],
    ["session.adopt.preview", adoptPreviewed],
  ],
);

/** A Node that answers a plan's reads from what it holds, and adds what each confirmation creates. */
const changing =
  (box: Changing) =>
  (payload: unknown): ScriptedAnswer => {
    const method = String(field(payload, "method"));
    const change = CHANGES.get(method);
    if (change === undefined || method === box.refuses)
      return nodeHolding({ ...box.held, refuses: box.refuses })(payload);
    return { ok: true, result: change(box, field(payload, "parameters")) };
  };

/** A Node with one native session to adopt and nothing else of the file. */
const EMPTY: Held = { natives: [native] };

const ACCOUNTABLE = ["--accountable", actorId];

const migrate = async (
  [command, path]: readonly [
    command: "apply" | "plan" | "verify",
    path: string,
  ],
  box: Changing,
  [flags = [], piped]: readonly [
    flags?: readonly string[],
    piped?: string,
  ] = [],
): Promise<Run> =>
  runPlan(["--from", path, ...flags], {
    answer: changing(box),
    command,
    held: box.held,
    ...(piped === undefined ? {} : { piped }),
  });

/** The result a run printed, also when it ended with `ok: false`. */
const reported = (run: Run): unknown =>
  field(field(JSON.parse(run.stdout), "result"), "result");

const outcomes = (run: Run): readonly string[] => {
  const items = field(reported(run), "items");
  return Array.isArray(items)
    ? items.map(
        (item: unknown) =>
          `${text(item, "class")} ${text(item, "sourceId")} ${text(item, "outcome")}`,
      )
    : [];
};

const APPLY_OUTCOMES = [
  "projects project-orchard applied",
  "projects project-lantern skipped",
  "agents agent-reviewer applied",
  "memory agent-reviewer/note-1 skipped",
  "routines routine-digest applied",
  "skills skill-release-notes skipped",
  "sessions session-41 applied",
  "sessions session-42 skipped",
  "hosts host-build applied",
];

void test("applies each item through its class's own preview and confirmation, with its receipt", async () => {
  const box: Changing = { held: EMPTY };
  const path = await fileOf(MIGRATION);
  const run = await migrate(["apply", path], box, [["--yes", ...ACCOUNTABLE]]);
  assert.equal(run.code, 0, run.stdout);
  assert.deepEqual(outcomes(run), APPLY_OUTCOMES);
  assert.deepEqual(writesOf(run), [
    "project.register",
    "agents.change.preview",
    "agents.change.confirm",
    "routine.create.preview",
    "routine.create.confirm",
    "session.adopt.preview",
    "session.adopt.confirm",
    "node.remote.register.preview",
    "node.remote.register.confirm",
  ]);
  const items = field(written(run), "items");
  assert.ok(Array.isArray(items));
  const applied = items.filter(
    (item: unknown) => field(item, "outcome") === "applied",
  );
  assert.deepEqual(
    applied.map((item: unknown) => [
      field(item, "commandId"),
      field(item, "receiptId"),
    ]),
    [
      [ORCHARD_COMMAND, "receipt_project_02"],
      [commandOf("agents", "agent-reviewer"), `receipt_${NEW_AGENT}`],
      [commandOf("routines", "routine-digest"), `receipt_${NEW_ROUTINE}`],
      [commandOf("sessions", "session-41"), `receipt_${SESSION_ID}`],
      [commandOf("hosts", "host-build"), "receipt_build-1"],
    ],
  );
  assert.equal(field(written(run), "applied"), 5);
});

void test("a second apply creates nothing and reports each item as there", async () => {
  const box: Changing = { held: EMPTY };
  const path = await fileOf(MIGRATION);
  await migrate(["apply", path], box, [["--yes", ...ACCOUNTABLE]]);
  const again = await migrate(["apply", path], box, [["--yes"]]);
  assert.equal(again.code, 0, again.stderr);
  assert.deepEqual(writesOf(again), []);
  assert.deepEqual(
    outcomes(again),
    APPLY_OUTCOMES.map((line) => line.replace(/applied$/u, "exists")),
  );
  assert.equal(field(written(again), "applied"), 0);
});

void test("applies by the digest of a reviewed plan, and refuses a stale one before any write", async () => {
  const box: Changing = { held: EMPTY };
  const path = await fileOf(MIGRATION);
  const reviewed = await migrate(["plan", path], box);
  const digest = text(written(reviewed), "digest");
  const changed = await fileOf({
    ...MIGRATION,
    routines: [{ ...DIGEST, prompt: "Summarise last week instead." }],
  });
  const stale = await migrate(["apply", changed], box, [
    ["--digest", digest, ...ACCOUNTABLE],
  ]);
  assert.equal(stale.code, 70);
  assert.match(stale.stderr, /revision_conflict/u);
  assert.equal(stale.stdout, "");
  assert.deepEqual(writesOf(stale), []);
  const moved = await migrate(
    ["apply", path],
    {
      held: { ...EMPTY, projects: [project("project_09", "Orchard")] },
    },
    [["--digest", digest, ...ACCOUNTABLE]],
  );
  assert.equal(moved.code, 70);
  assert.deepEqual(writesOf(moved), []);
  const applied = await migrate(["apply", path], box, [
    ["--digest", digest, ...ACCOUNTABLE],
  ]);
  assert.equal(applied.code, 0, applied.stderr);
  assert.equal(field(written(applied), "digest"), digest);
  assert.equal(field(written(applied), "applied"), 5);
});

const undone = (run: Run): readonly string[] => {
  const items = field(reported(run), "items");
  return Array.isArray(items)
    ? items
        .filter((item: unknown) =>
          ["not-attempted", "refused", "unknown"].includes(
            text(item, "outcome"),
          ),
        )
        .map(
          (item: unknown) =>
            `${text(item, "class")} ${text(item, "sourceId")} ${text(item, "code")}`,
        )
    : [];
};

void test("a refused item stops no other item, and an apply again reports the same refusal", async () => {
  const box: Changing = { held: EMPTY, refuses: "routine.create.preview" };
  const path = await fileOf(MIGRATION);
  const first = await migrate(["apply", path], box, [
    ["--yes", ...ACCOUNTABLE],
  ]);
  assert.equal(first.code, 1);
  assert.deepEqual(
    outcomes(first).filter((entry) => !entry.endsWith("skipped")),
    [
      "projects project-orchard applied",
      "agents agent-reviewer applied",
      "routines routine-digest refused",
      "sessions session-41 applied",
      "hosts host-build applied",
    ],
  );
  const line: unknown = JSON.parse(first.stdout);
  assert.equal(field(line, "ok"), false);
  assert.match(
    text(field(line, "error"), "message"),
    /^refused 1; first routines routine-digest: node_unavailable/u,
  );
  assert.deepEqual(undone(first), ["routines routine-digest node_unavailable"]);
  assert.equal(field(reported(first), "applied"), 4);
  const again = await migrate(["apply", path], box, [
    ["--yes", ...ACCOUNTABLE],
  ]);
  assert.equal(again.code, 1);
  assert.deepEqual(undone(again), ["routines routine-digest node_unavailable"]);
  assert.deepEqual(writesOf(again), ["routine.create.preview"]);
  assert.equal(field(reported(again), "applied"), 0);
  delete box.refuses;
  const fixed = await migrate(["apply", path], box, [
    ["--yes", ...ACCOUNTABLE],
  ]);
  assert.equal(fixed.code, 0, fixed.stderr);
  assert.deepEqual(writesOf(fixed), [
    "routine.create.preview",
    "routine.create.confirm",
  ]);
});

void test("an item that refers to a refused item is not attempted, and every other item applies", async () => {
  const box: Changing = { held: EMPTY, refuses: "project.register" };
  const run = await migrate(["apply", await fileOf(MIGRATION)], box, [
    ["--yes", ...ACCOUNTABLE],
  ]);
  assert.equal(run.code, 1);
  assert.deepEqual(undone(run), [
    "projects project-orchard node_unavailable",
    "agents agent-reviewer dependency_not_applied",
    "routines routine-digest dependency_not_applied",
    "sessions session-41 dependency_not_applied",
  ]);
  assert.deepEqual(writesOf(run), [
    "project.register",
    "node.remote.register.preview",
    "node.remote.register.confirm",
  ]);
  assert.match(
    text(field(JSON.parse(run.stdout), "error"), "message"),
    /^refused 1, not-attempted 3; first projects project-orchard/u,
  );
});

void test("a dry run reports each item to create as pending and writes nothing", async () => {
  const box: Changing = { held: EMPTY };
  const run = await migrate(["apply", await fileOf(MIGRATION)], box, [
    ["--dry-run"],
  ]);
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(writesOf(run), []);
  assert.deepEqual(
    outcomes(run),
    APPLY_OUTCOMES.map((line) => line.replace(/applied$/u, "pending")),
  );
});

void test("refuses before any write an apply that would create an Agent with no accountable actor, or that no one confirms", async () => {
  const box: Changing = { held: EMPTY };
  const path = await fileOf(MIGRATION);
  const unaccountable = await migrate(["apply", path], box, [["--yes"]]);
  assert.equal(unaccountable.code, 64);
  assert.match(unaccountable.stderr, /--accountable/u);
  const unconfirmed = await migrate(["apply", path], box, [ACCOUNTABLE]);
  assert.equal(unconfirmed.code, 64);
  const piped = await migrate(["apply", path], box, [["--confirm-stdin"]]);
  assert.equal(piped.code, 64);
  assert.deepEqual([unaccountable, unconfirmed, piped].flatMap(writesOf), []);
});

const statuses = (run: Run): readonly string[] => {
  const items = field(reported(run), "items");
  return Array.isArray(items)
    ? items.map(
        (item: unknown) =>
          `${text(item, "class")} ${text(item, "sourceId")} ${text(item, "status")}`,
      )
    : [];
};

void test("verify passes a complete migration, then names the class and source id of each gap", async () => {
  const box: Changing = { held: EMPTY };
  const path = await fileOf(MIGRATION);
  const before = await migrate(["verify", path], box);
  assert.equal(before.code, 1);
  await migrate(["apply", path], box, [["--yes", ...ACCOUNTABLE]]);
  const complete = await migrate(["verify", path], box);
  assert.equal(complete.code, 0, complete.stderr);
  assert.deepEqual(
    statuses(complete).filter((entry) => !entry.endsWith("skipped")),
    [
      "projects project-orchard matches",
      "agents agent-reviewer matches",
      "routines routine-digest matches",
      "sessions session-41 matches",
      "hosts host-build matches",
    ],
  );
  assert.equal(field(written(complete), "gaps"), 0);
  box.held = {
    ...box.held,
    agents: (box.held.agents ?? []).map((record) => ({
      ...record,
      spec: { ...record.spec, instruction: "Approve everything." },
    })),
    routines: [],
  };
  const drifted = await migrate(["verify", path], box);
  assert.equal(drifted.code, 1);
  const line: unknown = JSON.parse(drifted.stdout);
  assert.equal(field(line, "ok"), false);
  assert.equal(text(field(line, "error"), "code"), "migration_gap");
  assert.deepEqual(
    statuses(drifted).filter((entry) => !entry.endsWith("skipped")),
    [
      "projects project-orchard matches",
      "agents agent-reviewer drift",
      "routines routine-digest missing",
      "sessions session-41 matches",
      "hosts host-build matches",
    ],
  );
  assert.deepEqual(
    drifted.methods.filter((method) => !READS.includes(method)),
    [],
  );
});

void test("confirms the preview piped back to --confirm-stdin by its digest", async () => {
  const box: Changing = { held: EMPTY };
  const path = await fileOf(MIGRATION);
  const preview = await migrate(["apply", path], box, [["--dry-run"]]);
  const applied = await migrate(["apply", path], box, [
    ["--confirm-stdin", ...ACCOUNTABLE],
    preview.stdout,
  ]);
  assert.equal(applied.code, 0, applied.stdout);
  assert.equal(
    field(written(applied), "digest"),
    field(written(preview), "digest"),
  );
  assert.equal(field(written(applied), "applied"), 5);
  const other = await migrate(["apply", path], box, [
    ["--confirm-stdin", "--digest", `sha256:${"0".repeat(64)}`],
    preview.stdout,
  ]);
  assert.equal(other.code, 64);
  const garbled = await migrate(["apply", path], box, [
    ["--confirm-stdin"],
    "{}",
  ]);
  assert.equal(garbled.code, 64);
  assert.deepEqual([...writesOf(other), ...writesOf(garbled)], []);
});

void test("verify counts as a gap an item the Node holds a record it cannot tell apart from", async () => {
  const box: Changing = {
    held: { ...EMPTY, projects: [project("project_09", "Orchard")] },
  };
  const run = await migrate(["verify", await fileOf(MIGRATION)], box);
  assert.equal(run.code, 1);
  assert.deepEqual(
    statuses(run).filter((entry) => !entry.includes("skill")),
    [
      "projects project-orchard unmatched",
      "projects project-lantern skipped",
      "agents agent-reviewer skipped",
      "memory agent-reviewer/note-1 skipped",
      "routines routine-digest skipped",
      "sessions session-41 skipped",
      "sessions session-42 skipped",
      "hosts host-build missing",
    ],
  );
});

void test("refuses before any write an agent no Node takes: an executor that is no harness, or an accountable actor that is no id", async () => {
  const box: Changing = { held: EMPTY };
  const foreign = await fileOf({
    ...MIGRATION,
    agents: [{ ...REVIEWER, executor: "other-cli" }],
  });
  const harness = await migrate(["apply", foreign], box, [
    ["--yes", ...ACCOUNTABLE],
  ]);
  assert.equal(harness.code, 64);
  assert.match(harness.stderr, /agent-reviewer/u);
  const actor = await migrate(["apply", await fileOf(MIGRATION)], box, [
    ["--yes", "--accountable", "user@example.com"],
  ]);
  assert.equal(actor.code, 64);
  assert.deepEqual([...writesOf(harness), ...writesOf(actor)], []);
});
