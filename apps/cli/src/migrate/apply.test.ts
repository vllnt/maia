import assert from "node:assert/strict";
import test from "node:test";

import { MIGRATION } from "../testing/migration-file.js";
import type { ScriptedAnswer } from "../testing/scripted-node.js";

import {
  actorId,
  agent,
  at,
  classOf,
  commandOf,
  DIGEST,
  field,
  fileOf,
  goalRecord,
  type Held,
  item,
  liveRoutine,
  MANAGED,
  MANAGER,
  native,
  NATIVE_ID,
  nodeHolding,
  ORCHARD_COMMAND,
  OTHER_SESSION,
  plan,
  project,
  READS,
  receiptOf,
  REVIEWER,
  type Run,
  runPlan,
  SESSION_ID,
  skipped,
  useMigrationFiles,
  written,
} from "./testing/migration-node.js";

useMigrationFiles();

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
  const base = agent(text(field(change, "spec"), "instruction"));
  const record = {
    ...base,
    id: NEW_AGENT,
    projectId: text(change, "projectId"),
    spec: {
      ...base.spec,
      ...(field(change, "spec") as Partial<typeof base.spec>),
    },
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
  "sessions session-41 applied",
  "sessions session-42 skipped",
  "agents agent-reviewer applied",
  "memory agent-reviewer/note-1 skipped",
  "routines routine-digest applied",
  "skills skill-release-notes skipped",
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
    "session.adopt.preview",
    "session.adopt.confirm",
    "agents.change.preview",
    "agents.change.confirm",
    "routine.create.preview",
    "routine.create.confirm",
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
      [commandOf("sessions", "session-41"), `receipt_${SESSION_ID}`],
      [commandOf("agents", "agent-reviewer"), `receipt_${NEW_AGENT}`],
      [commandOf("routines", "routine-digest"), `receipt_${NEW_ROUTINE}`],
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
      "sessions session-41 applied",
      "agents agent-reviewer applied",
      "routines routine-digest refused",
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
    "sessions session-41 dependency_not_applied",
    "agents agent-reviewer dependency_not_applied",
    "routines routine-digest dependency_not_applied",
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
      "sessions session-41 matches",
      "agents agent-reviewer matches",
      "routines routine-digest matches",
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
      "sessions session-41 matches",
      "agents agent-reviewer drift",
      "routines routine-digest missing",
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
      "sessions session-41 skipped",
      "sessions session-42 skipped",
      "agents agent-reviewer skipped",
      "memory agent-reviewer/note-1 skipped",
      "routines routine-digest skipped",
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

/** The parameters of each request of a method a run sent. */
const sent = (run: Run, method: string): readonly unknown[] =>
  run.requests
    .filter((payload) => field(payload, "method") === method)
    .map((payload) => field(payload, "parameters"));

void test("applies an agent's effort and home Session, then sets its goal there with goal.set", async () => {
  const box: Changing = { held: EMPTY };
  const path = await fileOf(MANAGED);
  const run = await migrate(["apply", path], box, [["--yes", ...ACCOUNTABLE]]);
  assert.equal(run.code, 0, run.stdout);
  assert.deepEqual(writesOf(run).slice(0, 6), [
    "project.register",
    "session.adopt.preview",
    "session.adopt.confirm",
    "agents.change.preview",
    "agents.change.confirm",
    "goal.set",
  ]);
  const [preview] = sent(run, "agents.change.preview");
  const spec = field(field(preview, "change"), "spec");
  assert.deepEqual(
    [field(spec, "effort"), field(spec, "homeSessionId")],
    ["high", SESSION_ID],
  );
  assert.deepEqual(sent(run, "goal.set"), [
    {
      commandId: commandOf("agents.goal", "agent-reviewer"),
      sessionId: SESSION_ID,
      text: MANAGER.goal,
    },
  ]);
  const again = await migrate(["apply", path], box, [["--yes"]]);
  assert.deepEqual(writesOf(again), []);
  assert.ok(outcomes(again).includes("agents agent-reviewer exists"));
});

void test("verify names an agent whose goal, home Session or effort changed after the apply", async () => {
  const box: Changing = { held: EMPTY };
  const path = await fileOf(MANAGED);
  await migrate(["apply", path], box, [["--yes", ...ACCOUNTABLE]]);
  const complete = await migrate(["verify", path], box);
  assert.equal(complete.code, 0, complete.stdout);
  const applied = box.held;
  const changes: readonly Held[] = [
    { ...applied, goals: { [SESSION_ID]: "Ship the release." } },
    ...[{ homeSessionId: OTHER_SESSION }, { effort: "low" }].map((change) => ({
      ...applied,
      agents: (applied.agents ?? []).map((record) => ({
        ...record,
        spec: { ...record.spec, ...change },
      })),
      goals: { ...applied.goals, [OTHER_SESSION]: MANAGER.goal },
    })),
  ];
  const runs = await Promise.all(
    changes.map((held) => migrate(["verify", path], { held })),
  );
  assert.deepEqual(
    runs.map((run) => [
      run.code,
      statuses(run).find((entry) => entry.startsWith("agents ")),
    ]),
    changes.map(() => [1, "agents agent-reviewer drift"]),
  );
});

void test("a home Session named by id: a Session the Node does not hold is skipped, and a refused goal says the Agent exists", async () => {
  const byId = {
    ...MIGRATION,
    agents: [{ ...MANAGER, session: { id: OTHER_SESSION } }],
  };
  const missing = await plan(byId, { held: EMPTY });
  assert.deepEqual(field(classOf(missing, "agents"), "items"), [
    item(
      "agent-reviewer",
      skipped("The Node holds no Session of the id the agent names."),
    ),
  ]);
  const box: Changing = {
    held: { ...EMPTY, goals: { [OTHER_SESSION]: "Another goal." } },
    refuses: "goal.set",
  };
  const run = await migrate(["apply", await fileOf(byId)], box, [
    ["--yes", ...ACCOUNTABLE],
  ]);
  assert.equal(run.code, 1);
  const [preview] = sent(run, "agents.change.preview");
  assert.equal(
    field(field(field(preview, "change"), "spec"), "homeSessionId"),
    OTHER_SESSION,
  );
  const items = field(reported(run), "items");
  assert.ok(Array.isArray(items));
  const reviewer: unknown = items.find(
    (entry: unknown) => field(entry, "class") === "agents",
  );
  assert.equal(field(reviewer, "outcome"), "refused");
  assert.match(
    text(reviewer, "reason"),
    /^node_unavailable: The Agent was created and its goal was not set: .* Set it with 'maia goal set session_09'\.$/u,
  );
});

void test("refuses before any write an effort the agent's executor does not take", async () => {
  const box: Changing = { held: EMPTY };
  const run = await migrate(
    [
      "apply",
      await fileOf({
        ...MIGRATION,
        agents: [{ ...REVIEWER, effort: "high", executor: "maia-agent" }],
      }),
    ],
    box,
    [["--yes", ...ACCOUNTABLE]],
  );
  assert.equal(run.code, 64);
  assert.match(run.stderr, /agent-reviewer .*its effort/u);
  assert.deepEqual(writesOf(run), []);
});

void test("refuses a list of more than 64 items with code 64, naming the limit and the fix, before any Node call", async () => {
  const projects = Array.from({ length: 65 }, (_, index) => ({
    ...MIGRATION.projects[0],
    path: `/srv/orchard-${String(index)}`,
    sourceId: `project-${String(index)}`,
  }));
  const run = await plan({
    origin: MIGRATION.origin,
    projects,
    schema: MIGRATION.schema,
  });
  assert.deepEqual([run.code, run.stdout, run.methods], [64, "", []]);
  assert.equal(
    text(field(JSON.parse(run.stderr), "error"), "message"),
    "The file is not a maia.migration/v1 document: projects has 65 items; a list holds at most 64; split the file into several files with the same origin.",
  );
});

void test("skips an agent whose home Session the plan skips, and writes nothing for it", async () => {
  const transcriptFile = {
    project: "project-orchard",
    sourceId: "session-file",
    transcript: { location: "exports/session-file.jsonl" },
  };
  const box: Changing = { held: EMPTY };
  const path = await fileOf({
    ...MIGRATION,
    agents: [{ ...MANAGER, session: { sourceId: "session-file" } }],
    sessions: [transcriptFile],
  });
  const run = await migrate(["apply", path], box, [["--yes", ...ACCOUNTABLE]]);
  assert.equal(run.code, 0, run.stdout);
  assert.ok(outcomes(run).includes("agents agent-reviewer skipped"));
  assert.deepEqual(
    writesOf(run).filter((method) => method.startsWith("agents.")),
    [],
  );
  assert.deepEqual(sent(run, "goal.set"), []);
});

void test("applies a routine that targets a session of the file: its prompt goes into that Session, and a second apply finds it", async () => {
  const { agent: _agent, ...unrun } = DIGEST;
  const box: Changing = { held: EMPTY };
  const path = await fileOf({
    ...MIGRATION,
    routines: [{ ...unrun, session: { sourceId: "session-41" } }],
  });
  const run = await migrate(["apply", path], box, [["--yes", ...ACCOUNTABLE]]);
  assert.equal(run.code, 0, run.stdout);
  assert.ok(outcomes(run).includes("routines routine-digest applied"));
  const [preview] = sent(run, "routine.create.preview");
  assert.deepEqual(field(preview, "template"), {
    mode: "continue",
    projectId: field(field(preview, "template"), "projectId"),
    prompt: DIGEST.prompt,
    sessionId: SESSION_ID,
  });
  const again = await migrate(["apply", path], box, [["--yes"]]);
  assert.deepEqual(writesOf(again), []);
  assert.ok(outcomes(again).includes("routines routine-digest exists"));
});

void test("an agent whose home Session this run did not apply is not attempted, and sets no goal", async () => {
  const box: Changing = { held: EMPTY, refuses: "session.adopt.preview" };
  const run = await migrate(["apply", await fileOf(MANAGED)], box, [
    ["--yes", ...ACCOUNTABLE],
  ]);
  assert.equal(run.code, 1);
  assert.deepEqual(undone(run).slice(0, 2), [
    "sessions session-41 node_unavailable",
    "agents agent-reviewer dependency_not_applied",
  ]);
  assert.deepEqual(sent(run, "goal.set"), []);
});
