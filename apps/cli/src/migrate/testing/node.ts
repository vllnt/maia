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
  scriptedCall,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../../testing/scripted-node.js";

/**
 * A scripted Node for the `maia migrate` tests: what it holds, how a plan
 * reads it and an apply changes it, and one run of a `migrate` command
 * against it. Every file a test writes lives under one root that the
 * fixture removes when the test file ends.
 */

const at = "2026-10-01T00:00:00.000Z";

const actorId = "actor_local_user";

export const ACCOUNTABLE = ["--accountable", actorId];

export const PROJECT_ID = "project_01";

export const AGENT_ID = `agent_${"a".repeat(32)}`;

export const ROUTINE_ID = `routine_${"b".repeat(32)}`;

export const SESSION_ID = "session_01";

export const [REVIEWER] = MIGRATION.agents;

export const [DIGEST] = MIGRATION.routines;

const [SESSION] = MIGRATION.sessions;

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
  "connection.list",
  "connection.models.list",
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

type Definition = {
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

const NATIVE_ID: string = SESSION.transcript.nativeId;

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

/** The system-default vendor account of an executor, as `connection.list` lists it. */
export const systemConnection = (
  connectionId: string,
  executor: string,
  state = "enabled",
) => ({
  configRoot: { kind: "system-default" },
  connectionId,
  createdAt: at,
  executor,
  limitedUntil: Option.getOrNull(Option.none()),
  maxConcurrentSessions: 2,
  name: connectionId.replaceAll("_", "-"),
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state,
  updatedAt: at,
});

/** What a scripted Node holds; `applied` maps a command ID to what its receipt made. */
export type Held = {
  readonly agents?: readonly ReturnType<typeof agent>[];
  readonly applied?: Readonly<Record<string, string>>;
  /** The models each Connection lists, by Connection id; a Connection with none refuses the read. */
  readonly catalogues?: Readonly<Record<string, readonly object[]>>;
  readonly connections?: readonly ReturnType<typeof systemConnection>[];
  /** What `migration.plan.check` answers for one item; `create` when absent. */
  readonly forecast?: (item: unknown) => object | undefined;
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

const SOURCE_FAILED = {
  code: "source_unavailable",
  message: "The store did not answer.",
  source: "claude",
};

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
const projectPage = ({ projects = [] }: Held, parameters: unknown) => {
  const start = Number(field(parameters, "afterCursor"));
  return {
    items: projects.slice(start, start + 1),
    method: "project.list",
    ...(start + 1 < projects.length ? { nextCursor: String(start + 1) } : {}),
  };
};

/** The refusal the Node's Agent check gives with no accountable actor. */
export const UNACCOUNTABLE = {
  code: "accountable_required",
  fix: `Name who answers for the Agent: add '--accountable ${actorId}' to the plan and the apply.`,
  forecast: "refuse",
  needs: { accountableActorId: actorId },
  reason: "An Agent to create needs an accountable actor.",
};

/**
 * The Node's create checks: one forecast per item, in order. As the Node
 * does, it refuses an Agent when the request names no accountable actor.
 */
const checked = (held: Held, parameters: unknown) => {
  const items = field(parameters, "items");
  const unnamed = field(parameters, "accountableActorId") === undefined;
  return {
    items: (Array.isArray(items) ? items : []).map(
      (item: unknown) =>
        held.forecast?.(item) ??
        (unnamed && field(item, "class") === "agents"
          ? UNACCOUNTABLE
          : { forecast: "create" }),
    ),
    method: "migration.plan.check",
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
const knownSession = ({ goals = {} }: Held, sessionId: string): boolean =>
  sessionId === SESSION_ID || Object.hasOwn(goals, sessionId);

/** A Session's goal; undefined for a Session the Node does not hold. */
const goalShown = (held: Held, parameters: unknown) => {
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

/** A Connection's model catalogue; undefined for a Connection that lists none. */
const catalogueOf = ({ catalogues = {} }: Held, parameters: unknown) => {
  const connectionId = text(parameters, "connectionId");
  const models = catalogues[connectionId];
  return models === undefined
    ? undefined
    : {
        connectionId,
        format: "executor",
        method: "connection.models.list",
        models,
        omitted: 0,
        truncated: false,
      };
};

/** The routines of one state the Node holds. */
const routinesListed = ({ routines = [] }: Held, parameters: unknown) => ({
  items: routines.filter(({ state }) => state === field(parameters, "state")),
  method: "routine.list",
});

/** The Connection reads of a plan with a model: the Connections, and one's catalogue. */
const connectionReads = (
  held: Held,
  parameters: unknown,
): readonly (readonly [string, object | undefined])[] => [
  [
    "connection.list",
    { items: held.connections ?? [], method: "connection.list" },
  ],
  ["connection.models.list", catalogueOf(held, parameters)],
];

/** The result of each read a plan sends, from what the Node holds. */
const resultsOf = (held: Held, parameters: unknown) =>
  new Map<string, object | undefined>([
    ["agents.list", { items: held.agents ?? [], method: "agents.list" }],
    ...connectionReads(held, parameters),
    ["discovery.sessions.list", discovered(held, parameters)],
    ["migration.plan.check", checked(held, parameters)],
    [
      "node.remote.list",
      { method: "node.remote.list", nodes: held.nodes ?? [] },
    ],
    ["project.list", projectPage(held, parameters)],
    ["routine.list", routinesListed(held, parameters)],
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
      method === "goal.show" || method === "connection.models.list"
        ? "resource_not_found"
        : "permission_denied",
    );
  };

/** Every test file lives under one root that this file removes when it ends. */
export let root = "";

before(async () => {
  root = await mkdtemp(join(tmpdir(), "maia-migrate-plan-"));
});

after(async () => {
  await rm(root, { force: true, recursive: true });
});

/** A migration file holding the document; a string goes in unchanged. */
export const fileOf = async (document: unknown): Promise<string> => {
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

export type Run = {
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

type Sinks = {
  readonly asked: string[];
  readonly read: string[];
  readonly stderr: string[];
  readonly stdout: string[];
};

/** A person at the terminal answers yes and pipes `{}`; without one, standard input holds `piped`, if anything. */
const ioOf = (
  { asked, read, stderr, stdout }: Sinks,
  person: boolean,
  piped: string | undefined,
): CliIo => ({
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
});

/** The CLI's dependencies over the scripted Node, whose typed call reaches the same Node and records in `requests`. */
const dependenciesOf = (
  {
    answer,
    connector,
    held = {},
  }: Pick<Options, "answer" | "connector" | "held">,
  requests: unknown[],
) => {
  const node = answer ?? nodeHolding(held);
  return scriptedDependencies(
    connector ??
      scriptedConnector(
        scriptedConnection(scriptedTransport(node, requests), {
          ...NODE_STATUS,
          instanceId: held.instanceId ?? NODE_STATUS.instanceId,
        }),
      ),
    connector === undefined ? { call: scriptedCall(node, requests) } : {},
  );
};

/** One `migrate plan` over a scripted Node; without `person`, no terminal and closed standard input. */
export const runPlan = async (
  argv: readonly string[],
  options: Options = {},
): Promise<Run> => {
  const { command = "plan", person = false, piped, text = false } = options;
  const sinks: Sinks = { asked: [], read: [], stderr: [], stdout: [] };
  const requests: unknown[] = [];
  const local = dependenciesOf(options, requests);
  const cli = makeCli((profile) => local(profile));
  const code = await Effect.runPromise(
    cli(
      [...(text ? [] : ["--json"]), "migrate", command, ...argv],
      "0.0.0",
      ioOf(sinks, person, piped),
    ),
  );
  return {
    ...sinks,
    code,
    methods: requests.map((payload) => String(field(payload, "method"))),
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

const COMMAND_ID = /^command_[0-9a-f]{32}$/u;

const HASHES = new Set(["contentHash", "digest", "fileHash"]);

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

type Decided = Readonly<Record<string, boolean | string>> & {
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
  const [create, exists, refuse, skip] = [
    "create",
    "exists",
    "refuse",
    "skip",
  ].map((kind) => items.filter(({ action }) => action === kind).length);
  return { count: items.length, create, exists, items, refuse, skip, ...extra };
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

export const MEMORY_REASON =
  "Importing Agent memory entries into a Project Page is not supported yet.";

export const SKILLS_REASON =
  "A Node takes its skills as one set pinned by digest; no operation adds one referenced skill yet.";

/** The two classes no operation imports yet: their items and the reason. */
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
export const classOf = (run: Run, name: string): unknown =>
  field(field(field(printed(run), "result"), "classes"), name);

const LOCAL = {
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

/** The operations an apply may send beyond a plan's reads: each class's own create, and the Workspace read of an adoption. */
const WRITES = new Set([
  "agents.change.confirm",
  "agents.change.preview",
  "goal.set",
  "node.remote.register.confirm",
  "node.remote.register.preview",
  "project.register",
  "routine.create.confirm",
  "routine.create.preview",
  "session.adopt.confirm",
  "session.adopt.preview",
]);

export const writesOf = (run: Run): readonly string[] =>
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

export const NEW_AGENT = `agent_${"d".repeat(32)}`;

export const NEW_ROUTINE = `routine_${"f".repeat(32)}`;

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
export type Changing = {
  /** The command an adoption's preview carried, which its confirmation does not repeat. */
  adopting?: string;
  held: Held;
  refuses?: string;
};

export const text = (value: unknown, name: string): string =>
  String(field(value, name));

/** The main Workspace, the repository and the checkout of the Project an apply registers. */
const WORKSPACE = {
  createdAt: at,
  id: "workspace_02",
  kind: "local-main",
  name: "main",
  projectId: "project_02",
  revision: "1",
  schemaVersion: 1,
  state: "ready",
  updatedAt: at,
};
const REPOSITORY = {
  createdAt: at,
  id: "repository_02",
  locationId: "location_02",
  projectId: "project_02",
  revision: "1",
  schemaVersion: 1,
  updatedAt: at,
  vcs: "git",
};
const CHECKOUT = {
  baseRevision: "a".repeat(40),
  branch: "main",
  createdAt: at,
  dirty: false,
  headRevision: "a".repeat(40),
  id: "checkout_02",
  locationId: REPOSITORY.locationId,
  mode: "canonical",
  ownership: { cleanup: "never", kind: "canonical" },
  repositoryId: REPOSITORY.id,
  revision: "1",
  role: "primary",
  schemaVersion: 1,
  state: "ready",
  updatedAt: at,
  workspaceId: WORKSPACE.id,
};

/** The Project, its main Workspace and the receipt `project.register` gives. */
const registered = (box: Changing, parameters: unknown) => {
  const commandId = text(parameters, "commandId");
  const id = "project_02";
  const record = project(id, text(parameters, "name"));
  const workspace = WORKSPACE;
  const repository = { ...REPOSITORY, name: record.name };
  box.held = {
    ...box.held,
    applied: { ...box.held.applied, [commandId]: id },
    projects: [...(box.held.projects ?? []), record],
    workspaces: [...(box.held.workspaces ?? []), workspace],
  };
  return {
    checkout: CHECKOUT,
    delivery: "new",
    method: "project.register",
    project: record,
    receipt: receiptFor("project.register", commandId, [id, "project"]),
    repository,
    workspace,
  };
};

/** The Agent a create change makes, with every field of its spec. */
const agentOf = (change: unknown) => {
  const base = agent(text(field(change, "spec"), "instruction"));
  return {
    ...base,
    id: NEW_AGENT,
    projectId: text(change, "projectId"),
    spec: {
      ...base.spec,
      ...(field(change, "spec") as Partial<typeof base.spec>),
    },
  };
};

const agentConfirmed = (box: Changing, parameters: unknown) => {
  const commandId = text(parameters, "commandId");
  const record = agentOf(field(parameters, "change"));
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

/** The state a routine create asks for: paused, or active. */
const pausedOr = (parameters: unknown) =>
  field(parameters, "paused") === true ? "paused" : "active";

const routineConfirmed = (box: Changing, parameters: unknown) => {
  const commandId = text(parameters, "commandId");
  const record = liveRoutine(
    {
      name: text(parameters, "name"),
      schedule: new Object(field(parameters, "schedule")),
      template: new Object(field(parameters, "template")),
    },
    { id: NEW_ROUTINE, state: pausedOr(parameters) },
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

const ADOPTED_SESSION = {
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
    session: ADOPTED_SESSION,
  };
};

/** A remote Node a host registration makes, before its name and address. */
const REMOTE = {
  createdAt: at,
  executors: [],
  launcherPath: "/home/u/.maia/profiles/default/bridge",
  maiaVersion: "0.0.0",
  origin: "registered",
  profile: "default",
  revision: "1",
  schemaVersion: "maia.remote-node/v1",
  state: "ready",
  updatedAt: at,
};

const hostConfirmed = (box: Changing, parameters: unknown) => {
  const commandId = text(parameters, "commandId");
  const name = text(parameters, "name");
  const record = { ...REMOTE, host: text(parameters, "host"), name };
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

/** A goal the Node sets on a Session, with its receipt. */
const goalSet = (box: Changing, parameters: unknown) => {
  const commandId = text(parameters, "commandId");
  const sessionId = text(parameters, "sessionId");
  const goal = goalRecord(sessionId, text(parameters, "text"));
  box.held = {
    ...box.held,
    goals: { ...box.held.goals, [sessionId]: goal.text },
  };
  return {
    commandId,
    delivery: "new",
    goal,
    method: "goal.set",
    receipt: receiptFor("goal.set", commandId, [sessionId, "session-goal"]),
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
    ["goal.set", goalSet],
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
export const changing =
  (box: Changing) =>
  (payload: unknown): ScriptedAnswer => {
    const method = String(field(payload, "method"));
    const change = CHANGES.get(method);
    if (change === undefined || method === box.refuses)
      return nodeHolding({ ...box.held, refuses: box.refuses })(payload);
    return { ok: true, result: change(box, field(payload, "parameters")) };
  };

/** A Node with one native session to adopt and nothing else of the file. */
export const EMPTY: Held = { natives: [native] };

export const migrate = async (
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
export const reported = (run: Run): unknown =>
  field(field(JSON.parse(run.stdout), "result"), "result");

export const outcomes = (run: Run): readonly string[] => {
  const items = field(reported(run), "items");
  return Array.isArray(items)
    ? items.map(
        (item: unknown) =>
          `${text(item, "class")} ${text(item, "sourceId")} ${text(item, "outcome")}`,
      )
    : [];
};

export const APPLY_OUTCOMES = [
  "projects project-orchard applied",
  "projects project-lantern skipped",
  "sessions session-41 applied",
  "sessions session-42 skipped",
  "agents agent-reviewer applied",
  "memory agent-reviewer/note-1 skipped",
  "routines routine-digest applied",
  "skills skill-release-notes skipped",
  "hosts host-build applied",
];

export const undone = (run: Run): readonly string[] => {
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
