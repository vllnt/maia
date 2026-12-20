import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import test from "node:test";

import {
  APPLY,
  DONE,
  dryRun,
  fixture,
  grantConfirmed,
  grantId,
  id,
  inside,
  NEW,
  outside,
  previewOf,
  printed,
  registered,
  resolved,
  root,
  scope,
} from "./testing/project-node.js";

test.after(() => {
  rmSync(outside, { force: true, recursive: true });
});

void test("inside a repository the dry run lists every step kind under one digest and writes nothing", async () => {
  const { code, plan, run } = await dryRun();
  assert.equal(code, 0);
  assert.deepEqual(run.methods(), [
    "connection.system.preview",
    "reference.resolve",
  ]);
  assert.deepEqual(run.requests[1]?.parameters, {
    kind: "project",
    path: root,
  });
  assert.match(plan?.digest ?? "", /^sha256:[a-f0-9]{64}$/u);
  assert.deepEqual(
    plan?.steps.map(({ executor, state, step }) => [executor, step, state]),
    [
      ["claude-code", "use", "skipped"],
      ["codex-cli", "executable", "change"],
      ["codex-cli", "account", "change"],
      [undefined, "project", "change"],
      ["codex-cli", "grant", "change"],
    ],
  );
  assert.deepEqual(
    plan?.steps.slice(3).map(({ text }) => text),
    [
      `register ${root} as Project maia-demo`,
      "grant account codex to Project maia-demo",
    ],
  );
  assert.equal(plan?.project?.path, root, "the root, not the folder inside");
  const again = await dryRun();
  assert.equal(again.plan?.digest, plan?.digest, "one command ID, one digest");
});

void test("--yes registers the Project, grants it each account and prints the receipts", async () => {
  const json = fixture(APPLY);
  assert.equal(await json.run(["--json", "setup", "--yes", ...id]), 0);
  assert.deepEqual(json.methods(), [
    "connection.system.preview",
    "reference.resolve",
    "reference.resolve",
    "connection.system.confirm",
    "project.register",
    "connection.grant.set.preview",
    "connection.grant.set.confirm",
  ]);
  const [register, grantAsked, grantSent] = json.requests.slice(4);
  assert.deepEqual(
    { ...register?.parameters, commandId: "" },
    { commandId: "", expectedRevision: "0", name: "maia-demo", rootPath: root },
  );
  assert.match(String(register?.parameters.commandId), /^setup_[a-f0-9]{40}$/u);
  assert.deepEqual(
    { ...grantAsked?.parameters, commandId: "" },
    { commandId: "", connectionId: "connection_codex", granted: true, scope },
  );
  assert.equal(
    grantSent?.parameters.commandId,
    grantAsked?.parameters.commandId,
  );
  assert.deepEqual(grantSent?.parameters.scope, scope, "this Project alone");
  const result = printed(json.out());
  assert.equal(result.ok, true);
  assert.deepEqual(result.result.result.project, {
    grants: [
      {
        connectionId: "connection_codex",
        delivery: "new",
        executor: "codex-cli",
        grantId,
        receipt: grantConfirmed(grantSent?.parameters ?? {}).receipt,
      },
    ],
    projectId: "project_demo",
    registered: { delivery: "new", receipt: registered.receipt },
  });

  const human = fixture(APPLY);
  assert.equal(await human.run(["setup", "--yes", ...id]), 0);
  assert.match(
    human.out(),
    /project: Project maia-demo \(project_demo\) registered, receipt receipt_project\ncodex-cli: account connection_codex granted to Project maia-demo \(project_demo\), receipt receipt_grant\n$/u,
  );
});

void test("the Project steps recheck the Node first, and a refused registration names the way out", async () => {
  const { run } = await dryRun();
  const registeredSince = fixture(
    { ...APPLY, ["reference.resolve"]: () => resolved },
    { stdin: run.out() },
  );
  assert.equal(await registeredSince.run(["setup", "--confirm-stdin"]), 64);
  assert.deepEqual(registeredSince.methods(), ["reference.resolve"]);
  assert.match(
    registeredSince.errors.join(""),
    /The plan no longer matches the Node; preview again with '--dry-run'\./u,
  );

  const { ["project.register"]: _register, ...refused } = APPLY;
  const conflict = fixture(refused);
  assert.equal(await conflict.run(["setup", "--yes", ...id]), 66);
  assert.deepEqual(conflict.methods().slice(-2), [
    "connection.system.confirm",
    "project.register",
  ]);
  assert.match(
    conflict.errors.join(""),
    /Steps already done stay done; run 'maia setup --non-interactive --yes' for the rest\. When the repository is a Project under another folder already, a linked worktree for example, add '--no-project'\./u,
  );
});

void test("in a repository with no usable CLI, setup registers nothing and says why", async () => {
  const unusable = {
    ...previewOf("create"),
    items: [
      { auth: "none", executor: "claude-code", reason: "missing" },
      { auth: "none", executor: "codex-cli", reason: "signed-out" },
    ],
  };
  const answers = { ["connection.system.preview"]: () => unusable };
  const { plan, run } = await dryRun(answers);
  assert.deepEqual(run.methods(), ["connection.system.preview"]);
  assert.equal(
    plan?.noProject,
    "setup uses no installed CLI, so no account would reach it",
  );
  const apply = fixture(answers);
  assert.equal(await apply.run(["setup", "--yes", ...id]), 66);
  assert.deepEqual(apply.methods(), ["connection.system.preview"]);
  assert.match(apply.errors.join(""), /No installed CLI is usable/u);
});

void test("a second run prints Already set up. and changes nothing", async () => {
  const run = fixture(DONE);
  assert.equal(await run.run(["setup", "--yes", ...id]), 0);
  assert.deepEqual(run.methods(), [
    "connection.system.preview",
    "reference.resolve",
    "connection.grant.list",
  ]);
  assert.deepEqual(run.requests[2]?.parameters, {
    limit: 100,
    scope,
    state: "active",
  });
  assert.match(
    run.out(),
    /project: done, use Project maia-demo \(project_demo\)\n {2}codex-cli: done, grant account codex to Project maia-demo\nAlready set up\.\n$/u,
  );
});

void test("outside a repository, or with --no-project, the plan has no Project step and says why", async () => {
  const cases = [
    [[], outside, "the working directory is not inside a Git repository"],
    [["--no-project"], inside, "'--no-project' asked for none"],
  ] as const;
  const runs = cases.map(async ([more, cwd, why]) => {
    const { code, plan, run } = await dryRun(NEW, more, cwd);
    assert.equal(code, 0);
    assert.deepEqual(run.methods(), ["connection.system.preview"]);
    assert.equal(plan?.noProject, why);
    assert.equal(plan?.project, undefined);
    assert.deepEqual(
      plan?.steps.filter(({ step }) => step === "project" || step === "grant"),
      [],
    );
  });
  await Promise.all(runs);
});

void test("a changed preview is refused before any request, because its digest no longer matches", async () => {
  const { run } = await dryRun();
  const text = run.out();
  const moved = printed(text);
  const plan = moved.result.result.plan;
  if (plan?.project !== undefined)
    Object.assign(plan.project, { path: outside });
  const refusals = [
    [JSON.stringify(moved), []],
    [text, ["--no-project"]],
  ] as const;
  const applies = refusals.map(async ([stdin, more]) => {
    const apply = fixture(APPLY, { stdin });
    assert.equal(await apply.run(["setup", "--confirm-stdin", ...more]), 64);
    assert.deepEqual(apply.requests, []);
    assert.match(
      apply.errors.join(""),
      /The piped plan does not match its digest or the file; preview again with '--dry-run'\./u,
    );
  });
  await Promise.all(applies);

  const apply = fixture(APPLY, { cwd: outside, stdin: text });
  assert.equal(await apply.run(["setup", "--confirm-stdin"]), 0);
  assert.deepEqual(apply.methods(), [
    "reference.resolve",
    "connection.system.confirm",
    "project.register",
    "connection.grant.set.preview",
    "connection.grant.set.confirm",
  ]);
  assert.equal(
    apply.requests[2]?.parameters.rootPath,
    root,
    "the plan's root, wherever the confirmation runs",
  );
});
