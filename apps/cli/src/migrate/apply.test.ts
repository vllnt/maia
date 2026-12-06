import assert from "node:assert/strict";
import test from "node:test";

import { MIGRATION } from "../testing/migration-file.js";

import {
  ACCOUNTABLE,
  type Changing,
  classOf,
  commandOf,
  DIGEST,
  EMPTY,
  field,
  fileOf,
  type Held,
  item,
  MANAGED,
  MANAGER,
  migrate,
  OTHER_SESSION,
  outcomes,
  plan,
  reported,
  REVIEWER,
  type Run,
  SESSION_ID,
  skipped,
  text,
  undone,
  writesOf,
} from "./testing/node.js";

/** Each item's class, source id and verify status. */
const statuses = (run: Run): readonly string[] => {
  const items = field(reported(run), "items");
  return Array.isArray(items)
    ? items.map(
        (entry: unknown) =>
          `${text(entry, "class")} ${text(entry, "sourceId")} ${text(entry, "status")}`,
      )
    : [];
};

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

void test("refuses an effort the agent's executor does not take, and sends that agent nothing", async () => {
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
  assert.equal(run.code, 1);
  assert.ok(undone(run).includes("agents agent-reviewer invalid_argument"));
  assert.deepEqual(
    writesOf(run).filter((method) => method.startsWith("agents.")),
    [],
  );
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
