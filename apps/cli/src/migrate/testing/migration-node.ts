/**
 * A scripted Node for the `maia migrate` tests: what it holds, the reads a
 * plan sends, and the command run over it, with the plan shapes the tests
 * compare.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before } from "node:test";

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { type CliIo, makeCli } from "../../index.js";
import type { CliNodeConnector } from "../../local-node/index.js";
import { commandIdOf } from "../../routine/portable/index.js";
import { MIGRATION } from "../../testing/migration-file.js";
import { NODE_STATUS } from "../../testing/node-status.js";
import {
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../../testing/scripted-node.js";

export const at = "2026-10-01T00:00:00.000Z";
export const actorId = "actor_local_user";
export const PROJECT_ID = "project_01";
export const AGENT_ID = `agent_${"a".repeat(32)}`;
export const ROUTINE_ID = `routine_${"b".repeat(32)}`;
export const SESSION_ID = "session_01";
export const [REVIEWER] = MIGRATION.agents;
export const [DIGEST] = MIGRATION.routines;
export const [SESSION] = MIGRATION.sessions;
export const [BUILD] = MIGRATION.hosts;

/** The agent of the synthetic file at home in its session, with a goal and an effort. */
export const MANAGER = {
  ...REVIEWER,
  effort: "high",
  goal: "Keep every pull request reviewed within a day.",
  session: { sourceId: "session-41" },
};

export const MANAGED = { ...MIGRATION, agents: [MANAGER] };

/** A Session of the Node that no item of the file adopts. */
export const OTHER_SESSION = "session_09";

/** The operations a plan may call: every one is a read in the protocol registry. */
export const READS = [
  "agents.list",
  "discovery.sessions.list",
  "goal.show",
  "node.remote.list",
  "project.list",
  "receipt.get",
  "routine.list",
];

/** The command ID an apply of one item of the synthetic file uses. */
export const commandOf = (kind: string, sourceId: string): string =>
  commandIdOf({
    class: kind,
    origin: MIGRATION.origin,
    schema: "maia.migration/v1",
    sourceId,
  });

export const ORCHARD_COMMAND = commandOf("projects", "project-orchard");

export const project = (id: string, name: string) => ({
  createdAt: at,
  id,
  name,
  revision: "1",
  schemaVersion: 1,
  updatedAt: at,
});

export const agent = (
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

export type Definition = {
  readonly name: string;
  readonly schedule: object;
  readonly template: object;
};

/** A routine the Node holds; a time-scheduled one carries its next fire while active. */
export const liveRoutine = (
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

export const routine = (prompt: string) =>
  liveRoutine({
    name: DIGEST.name,
    schedule: DIGEST.schedule,
    template: { agentId: AGENT_ID, projectId: PROJECT_ID, prompt },
  });

export const NATIVE_ID: string = SESSION.transcript.nativeId;

/** A native session the Node lists and no Maia Session holds. */
export const native = {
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

export const adoption = { ...native, adoptedSessionId: SESSION_ID };

export const remoteNode = (
  name: string,
  host: string = BUILD.reach.address,
) => ({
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
export type Held = {
  readonly agents?: readonly ReturnType<typeof agent>[];
  readonly applied?: Readonly<Record<string, string>>;
  /** The goal text of each Session that holds one. */
  readonly goals?: Readonly<Record<string, string>>;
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
export const FULL: Held = {
  agents: [agent(REVIEWER.instructions)],
  applied: { [ORCHARD_COMMAND]: PROJECT_ID },
  natives: [adoption],
  nodes: [remoteNode(BUILD.name)],
  projects: [project(PROJECT_ID, "Orchard")],
  routines: [routine(DIGEST.prompt)],
};

export const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;

export const keysOf = (value: unknown): readonly string[] =>
  typeof value === "object" && value !== null
    ? Object.keys(value).toSorted()
    : [];

export const refusal = (code: string): ScriptedAnswer => ({
  error: { code, message: "The Node refused.", retryable: false },
  ok: false,
});

export const receiptOf = (commandId: string, id: string) => ({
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

/** A source of native sessions that did not answer. */
const SOURCE_FAILED = {
  code: "source_unavailable",
  message: "The store did not answer.",
  source: "claude",
};

/** The Node's native sessions one per page, so a listing of two takes two reads. */
export const discovered = (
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
    sourceErrors: sourceFailed ? [SOURCE_FAILED] : [],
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
export const projectPage = ({ projects = [] }: Held, parameters: unknown) => {
  const start = Number(field(parameters, "afterCursor"));
  return {
    items: projects.slice(start, start + 1),
    method: "project.list",
    ...(start + 1 < projects.length ? { nextCursor: String(start + 1) } : {}),
  };
};

/** The protocol's absent value, taken from `Option` so no `null` literal appears. */
export const NONE = Option.getOrNull(Option.none());

/** A Session's goal as the Node records it, at its first revision. */
export const goalRecord = (sessionId: string, text: string) => ({
  budget: NONE,
  digest: `sha256:${"9".repeat(64)}`,
  dod: [],
  revision: "1",
  sessionId,
  setAt: at,
  state: "active",
  text,
  version: 1,
});

/** The Sessions the Node holds: the adopted one, and each that holds a goal. */
export const knownSession = (
  { goals = {} }: Held,
  sessionId: string,
): boolean => sessionId === SESSION_ID || Object.hasOwn(goals, sessionId);

/** A Session's goal; undefined for a Session the Node does not hold. */
export const goalShown = (held: Held, parameters: unknown) => {
  const sessionId = String(field(parameters, "sessionId"));
  if (!knownSession(held, sessionId)) return;
  const goal = held.goals?.[sessionId];
  return {
    goal: goal === undefined ? NONE : goalRecord(sessionId, goal),
    method: "goal.show",
    revision: goal === undefined ? NONE : "1",
    sessionId,
  };
};

/** The result of each read a plan sends, from what the Node holds. */
export const resultsOf = (held: Held, parameters: unknown) =>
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
export const nodeHolding =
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
    const result =
      method === "goal.show"
        ? goalShown(held, parameters)
        : resultsOf(held, parameters).get(method);
    if (result !== undefined) return { ok: true, result };
    return refusal(
      method === "goal.show" ? "resource_not_found" : "permission_denied",
    );
  };

/** Every test file lives under one root that the test file removes when it ends. */
let root = "";

/** Makes the root of the test files before a test file's tests, and removes it after them; call it once per test file. */
export const useMigrationFiles = (): void => {
  before(async () => {
    root = await mkdtemp(join(tmpdir(), "maia-migrate-"));
  });
  after(async () => {
    await rm(root, { force: true, recursive: true });
  });
};

/** A migration file holding the document; a string goes in unchanged. */
export const fileOf = async (document: unknown): Promise<string> => {
  const path = join(await mkdtemp(join(root, "case-")), "migration.json");
  await writeFile(
    path,
    typeof document === "string" ? document : JSON.stringify(document),
  );
  return path;
};

export type Options = {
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

export type Run = {
  readonly asked: readonly string[];
  readonly code: number;
  readonly methods: readonly string[];
  readonly read: readonly string[];
  readonly requests: readonly unknown[];
  readonly stderr: string;
  readonly stdout: string;
};

export const say = (sink: string[]) => (line: string) => {
  sink.push(line);
};

/** What a run's terminal records: the questions asked, the reads of standard input and both outputs. */
type Sinks = Readonly<Record<"asked" | "read" | "stderr" | "stdout", string[]>>;

/** The terminal of a run: a person who answers yes, piped text, or no terminal and closed standard input. */
const ioOf = (
  sinks: Sinks,
  { person = false, piped }: Pick<Options, "person" | "piped">,
): CliIo => ({
  ...(person
    ? {
        interactive: true,
        prompt: (question: string) =>
          Effect.sync(() => {
            sinks.asked.push(question);
            return "yes";
          }),
        stdin: () =>
          Effect.sync(() => {
            sinks.read.push("stdin");
            return "{}";
          }),
      }
    : {}),
  ...(piped === undefined ? {} : { stdin: () => Effect.succeed(piped) }),
  stderr: say(sinks.stderr),
  stdout: say(sinks.stdout),
});

/** How a run reaches its Node: the connector a test names, or the scripted Node, recording each request. */
const connectorOf = (
  { answer, connector, held = {} }: Options,
  requests: unknown[],
): CliNodeConnector =>
  connector ??
  scriptedConnector(
    scriptedConnection(
      scriptedTransport(answer ?? nodeHolding(held), requests),
      { ...NODE_STATUS, instanceId: held.instanceId ?? NODE_STATUS.instanceId },
    ),
  );

/** One `migrate plan` over a scripted Node; without `person`, no terminal and closed standard input. */
export const runPlan = async (
  argv: readonly string[],
  options: Options = {},
): Promise<Run> => {
  const { command = "plan", text = false } = options;
  const sinks: Sinks = { asked: [], read: [], stderr: [], stdout: [] };
  const requests: unknown[] = [];
  const local = scriptedDependencies(connectorOf(options, requests));
  const cli = makeCli((profile) => local(profile));
  const code = await Effect.runPromise(
    cli(
      [...(text ? [] : ["--json"]), "migrate", command, ...argv],
      "0.0.0",
      ioOf(sinks, options),
    ),
  );
  return {
    asked: sinks.asked,
    code,
    methods: requests.map((payload) => String(field(payload, "method"))),
    read: sinks.read,
    requests,
    stderr: sinks.stderr.join(""),
    stdout: sinks.stdout.join(""),
  };
};

export const plan = async (
  document: unknown,
  options: Options = {},
): Promise<Run> =>
  runPlan(
    ["--from", await fileOf(document), ...(options.flags ?? [])],
    options,
  );

export const HASH = /^sha256:[0-9a-f]{64}$/u;
export const COMMAND_ID = /^command_[0-9a-f]{32}$/u;
export const HASHES = new Set(["contentHash", "digest", "fileHash"]);

/** The plan a run printed, as the command wrote it. */
export const written = (run: Run): unknown => {
  const line: unknown = JSON.parse(run.stdout);
  assert.equal(field(line, "ok"), true);
  return field(field(line, "result"), "result");
};

/**
 * The printed plan with each hash and command ID of the right shape replaced
 * by its field's name, to compare a plan's shape; the tests of the hashes
 * read `written`.
 */
export const printed = (run: Run): unknown => {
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

export type Decided = Readonly<Record<string, boolean | string>> & {
  readonly action: string;
};

export const item = (sourceId: string, decision: Decided): Decided => ({
  ...decision,
  commandId: "<commandId>",
  contentHash: "<contentHash>",
  sourceId,
});

/** A class as the plan prints it: its items and the count of each action. */
export const counted = (items: readonly Decided[], extra: object = {}) => {
  const [create, exists, skip] = ["create", "exists", "skip"].map(
    (kind) => items.filter(({ action }) => action === kind).length,
  );
  return { count: items.length, create, exists, items, skip, ...extra };
};

export const CREATE = { action: "create" };
export const held = (id: string, matchedBy: string) => ({
  action: "exists",
  id,
  matchedBy,
});
export const skipped = (reason: string) => ({ action: "skip", reason });
/** A skip that comes from what the Node holds. */
export const unmatchedSkip = (reason: string) => ({
  ...skipped(reason),
  unmatched: true,
});

export const LANTERN = item(
  "project-lantern",
  skipped(
    "A Project registers from a folder on the Node's machine: give 'path'.",
  ),
);
export const SESSION_FILE = item(
  "session-42",
  skipped("No importer reads a transcript file yet."),
);
export const DEPENDENCY = skipped("The plan skips an item it refers to.");
export const GONE = skipped(
  "An earlier import made this item and the Node no longer lists it.",
);
export const UNLISTED = unmatchedSkip(
  "The Node does not list this native session among those of the last 365 days.",
);
export const INCOMPLETE = unmatchedSkip(
  "The Node did not list every native session, so the plan cannot place this one: plan again.",
);
export const SAME_NAME = unmatchedSkip(
  "A Project of this name exists; the plan cannot tell whether it is the same repository.",
);

export const MEMORY_REASON = "Maia has no Agent memory store yet.";
export const SKILLS_REASON =
  "A Node takes its skills as one set pinned by digest; no operation adds one referenced skill yet.";

/** The two classes no operation imports yet: their items and the reason, with no roadmap row. */
export const NOT_IMPORTABLE = {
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
export const classOf = (run: Run, name: string): unknown =>
  field(field(field(printed(run), "result"), "classes"), name);

export const LOCAL = {
  instanceId: NODE_STATUS.instanceId,
  name: "local",
  profile: NODE_STATUS.profile,
};

export const planOf = (classes: object, node: object = LOCAL) => ({
  command: "migrate.plan",
  result: {
    classes: { ...NOT_IMPORTABLE, ...classes },
    digest: "<digest>",
    fileHash: "<fileHash>",
    node,
    schema: "maia.migration/v1",
  },
});
