import assert from "node:assert/strict";
import test from "node:test";

import { MIGRATION } from "../../testing/migration-file.js";
import {
  ACCOUNTABLE,
  type Changing,
  classOf,
  EMPTY,
  field,
  fileOf,
  type Held,
  migrate,
  outcomes,
  plan,
  REVIEWER,
  type Run,
  systemConnection,
  text,
  undone,
  writesOf,
} from "../testing/node.js";

/** The system-default Codex account the scripted Node lists, and its catalogue. */
const CODEX = "connection_codex";
const CATALOGUE = [
  { efforts: ["low", "high"], id: "model-large" },
  { id: "model-small" },
];
const SERVED: Held = {
  ...EMPTY,
  catalogues: { [CODEX]: CATALOGUE },
  connections: [systemConnection(CODEX, REVIEWER.executor)],
};

/** The synthetic file's agent with a model and an effort. */
const MODELLED = { ...REVIEWER, effort: "high", model: "model-large" };
const withAgent = (agent: object) => ({ ...MIGRATION, agents: [agent] });

/** The parameters of each request of a method a run sent. */
const sent = (run: Run, method: string): readonly unknown[] =>
  run.requests
    .filter((payload) => field(payload, "method") === method)
    .map((payload) => field(payload, "parameters"));

/** The agent item of a printed plan. */
const agentItem = (run: Run): unknown => {
  const items = field(classOf(run, "agents"), "items");
  return Array.isArray(items) ? items[0] : undefined;
};

void test("carries an agent's model: the plan binds it to the executor's system-default Connection, the check and the apply send it, and a second apply creates nothing", async () => {
  const path = await fileOf(withAgent(MODELLED));
  const forecast = await plan(withAgent(MODELLED), {
    flags: ACCOUNTABLE,
    held: SERVED,
  });
  assert.equal(forecast.code, 0, forecast.stderr);
  assert.deepEqual(
    [
      field(agentItem(forecast), "action"),
      field(agentItem(forecast), "connectionId"),
    ],
    ["create", CODEX],
  );
  const checked = sent(forecast, "migration.plan.check").flatMap((input) => {
    const items = field(input, "items");
    const list: readonly unknown[] = Array.isArray(items) ? items : [];
    return list.filter((entry) => field(entry, "class") === "agents");
  });
  assert.deepEqual(
    checked.map((entry) => [
      field(entry, "connectionId"),
      field(entry, "effort"),
      field(entry, "model"),
    ]),
    [[CODEX, "high", "model-large"]],
  );
  const box: Changing = { held: SERVED };
  const run = await migrate(["apply", path], box, [["--yes", ...ACCOUNTABLE]]);
  assert.equal(run.code, 0, run.stdout);
  const [preview] = sent(run, "agents.change.preview");
  const spec = field(field(preview, "change"), "spec");
  assert.deepEqual(
    [field(spec, "connectionId"), field(spec, "model"), field(spec, "effort")],
    [CODEX, "model-large", "high"],
  );
  const again = await migrate(["apply", path], box, [["--yes"]]);
  assert.deepEqual(writesOf(again), []);
  assert.ok(outcomes(again).includes("agents agent-reviewer exists"));
  const verified = await migrate(["verify", path], box);
  assert.equal(verified.code, 0, verified.stdout);
});

void test("verify names an agent whose model changed after the apply", async () => {
  const path = await fileOf(withAgent(MODELLED));
  const box: Changing = { held: SERVED };
  await migrate(["apply", path], box, [["--yes", ...ACCOUNTABLE]]);
  const changed: Held = {
    ...box.held,
    agents: (box.held.agents ?? []).map((record) => ({
      ...record,
      spec: { ...record.spec, model: "model-small" },
    })),
  };
  const run = await migrate(["verify", path], { held: changed });
  assert.equal(run.code, 1);
  assert.match(run.stdout, /"status":"drift"/u);
});

/** The code and `needs` of a planned agent the plan refuses, and its fix. */
const refusalOf = async (agent: object, held: Held) => {
  const run = await plan(withAgent(agent), { flags: ACCOUNTABLE, held });
  assert.equal(run.code, 0, run.stderr);
  const entry = agentItem(run);
  assert.equal(field(entry, "action"), "refuse");
  return {
    code: text(entry, "code"),
    fix: text(entry, "fix"),
    needs: field(entry, "needs"),
  };
};

void test("plan refuses a model the executor's Connection does not serve, each with its code and fix, and apply sends that agent nothing", async () => {
  const unlisted = await refusalOf(
    { ...MODELLED, model: "model-unknown" },
    SERVED,
  );
  assert.equal(unlisted.code, "model_unavailable");
  assert.match(
    unlisted.fix,
    /maia connection models list --connection connection_codex.*model-large, model-small/u,
  );
  const effort = await refusalOf({ ...MODELLED, effort: "medium" }, SERVED);
  assert.deepEqual(
    [effort.code, effort.fix],
    [
      "effort_unavailable",
      "Set 'effort' to one the model takes (low, high), or remove it.",
    ],
  );
  const unserved = await refusalOf(MODELLED, EMPTY);
  assert.deepEqual(
    [unserved.code, unserved.needs],
    ["configuration_invalid", { connection: { executor: REVIEWER.executor } }],
  );
  const disabled = await refusalOf(MODELLED, {
    ...SERVED,
    connections: [systemConnection(CODEX, REVIEWER.executor, "disabled")],
  });
  assert.equal(disabled.code, "connection_disabled");
  const modelless = await refusalOf(
    { ...MODELLED, effort: undefined, executor: "maia-agent" },
    SERVED,
  );
  assert.equal(modelless.code, "invalid_argument");
  const box: Changing = { held: SERVED };
  const run = await migrate(
    ["apply", await fileOf(withAgent({ ...MODELLED, model: "model-unknown" }))],
    box,
    [["--yes", ...ACCOUNTABLE]],
  );
  assert.equal(run.code, 1);
  assert.ok(undone(run).includes("agents agent-reviewer model_unavailable"));
  assert.ok(outcomes(run).includes("projects project-orchard applied"));
  assert.deepEqual(
    writesOf(run).filter((method) => method.startsWith("agents.")),
    [],
  );
});

void test("reads no Connection when no agent to create names a model", async () => {
  const run = await plan(MIGRATION, { flags: ACCOUNTABLE, held: SERVED });
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual(
    run.methods.filter((method) => method.startsWith("connection.")),
    [],
  );
});
