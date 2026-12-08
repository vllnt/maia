import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { Effect } from "effect";

import { type CliIo, makeCli } from "../index.js";
import {
  type ScriptedAnswer,
  scriptedCall,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

/** A Git repository root (a `.git` folder is all setup looks for) and a folder inside it. */
const outside = realpathSync(mkdtempSync(join(tmpdir(), "maia-setup-")));
const root = join(outside, "maia-demo");
const inside = join(root, "src");
mkdirSync(join(root, ".git"), { recursive: true });
mkdirSync(inside);
test.after(() => {
  rmSync(outside, { force: true, recursive: true });
});

const at = "2026-10-02T10:00:00.000Z";
const later = "2026-10-02T10:01:00.000Z";
const digest = `sha256:${"b".repeat(64)}`;
const proof = "p".repeat(43);
const grantId = `grant_${"a".repeat(32)}`;
const scope = { id: "project_demo", kind: "project" } as const;

const receipt = (
  method: string,
  target: { readonly id: string; readonly type: string },
  receiptId: string,
) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "setup_0123",
  createdAt: at,
  eventCursor: "4",
  method,
  receiptId,
  schemaVersion: 1,
  state: "succeeded",
  target,
  updatedAt: at,
});

const codex = (action: "create" | "existing") => ({
  auth: "vendor-login",
  connection: {
    action,
    ...(action === "existing" ? { connectionId: "connection_codex" } : {}),
    maxConcurrentSessions: 2,
    name: "codex",
  },
  executable: {
    action: action === "create" ? "approve" : "existing",
    path: "/opt/bin/codex",
    version: "0.160.0",
  },
  executor: "codex-cli",
});
const previewOf = (action: "create" | "existing") => ({
  actorId: "actor_local_user",
  commandId: "command_setup",
  expiresAt: later,
  inputDigest: digest,
  issuedAt: at,
  items: [
    { auth: "none", executor: "claude-code", reason: "missing" },
    codex(action),
  ],
  method: "connection.system.preview",
  proof,
});
const connection = {
  configRoot: { kind: "system-default" },
  connectionId: "connection_codex",
  createdAt: at,
  executor: "codex-cli",
  limitedUntil: JSON.parse("null") as null,
  maxConcurrentSessions: 2,
  name: "codex",
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: at,
};
const confirmed = {
  actorId: "actor_local_user",
  commandId: "command_setup",
  delivery: "new",
  inputDigest: digest,
  items: [
    {
      approvalReceipt: receipt(
        "integration.apply.codex",
        { id: "codex", type: "integration-authorization" },
        "receipt_approval",
      ),
      connection,
      connectionReceipt: receipt(
        "connection.create",
        { id: "connection_codex", type: "connection" },
        "receipt_account",
      ),
      executor: "codex-cli",
    },
  ],
  method: "connection.system.confirm",
};

const record = {
  createdAt: at,
  revision: "1",
  schemaVersion: 1,
  updatedAt: at,
} as const;
const registered = {
  checkoutFolder: {
    ...record,
    baseRevision: "a".repeat(40),
    branch: "main",
    dirty: false,
    headRevision: "a".repeat(40),
    id: "checkout_demo",
    locationId: "location_demo",
    mode: "canonical",
    ownership: { cleanup: "never", kind: "canonical" },
    repositoryId: "repository_demo",
    role: "primary",
    state: "ready",
    workspaceId: "workspace_demo",
  },
  delivery: "new",
  method: "project.register",
  project: { ...record, id: "project_demo", name: "maia-demo" },
  receipt: receipt(
    "project.register",
    { id: "project_demo", type: "project" },
    "receipt_project",
  ),
  repository: {
    ...record,
    id: "repository_demo",
    locationId: "location_demo",
    name: "maia-demo",
    projectId: "project_demo",
    vcs: "git",
  },
  workspace: {
    ...record,
    id: "workspace_demo",
    kind: "local-main",
    name: "main",
    projectId: "project_demo",
    state: "ready",
  },
};
const grant = {
  connectionId: "connection_codex",
  createdAt: at,
  grantId,
  revision: "1",
  schemaVersion: "maia.connection/v1",
  scope,
  state: "active",
  updatedAt: at,
} as const;
/** The grant preview echoes the request, so its command ID is the one setup derived. */
const grantPreview = (parameters: Readonly<Record<string, unknown>>) => ({
  ...parameters,
  actorId: "actor_local_user",
  expectedRevision: "0",
  expiresAt: later,
  inputDigest: digest,
  issuedAt: at,
  method: "connection.grant.set.preview",
  proof,
});
const grantConfirmed = (parameters: Readonly<Record<string, unknown>>) => ({
  actorId: "actor_local_user",
  commandId: parameters.commandId,
  delivery: "new",
  expectedRevision: "0",
  grant,
  inputDigest: digest,
  method: "connection.grant.set.confirm",
  receipt: {
    ...receipt(
      "connection.grant.set.confirm",
      { id: grantId, type: "connection_grant" },
      "receipt_grant",
    ),
    commandId: parameters.commandId,
  },
});
const resolved = {
  id: "project_demo",
  kind: "project",
  label: "maia-demo",
  match: "path",
  method: "reference.resolve",
  outcome: "resolved",
};
const NOT_FOUND: ScriptedAnswer = {
  error: {
    code: "resource_not_found",
    message: "No registered Project contains this folder.",
    retryable: false,
  },
  ok: false,
};

type Request = {
  readonly method: string;
  readonly parameters: Readonly<Record<string, unknown>>;
};
type Answer = (parameters: Readonly<Record<string, unknown>>) => unknown;

/** A CLI on a scripted Node in `cwd`; the Node answers a method it has no reply for with not found. */
const fixture = (
  answers: Readonly<Record<string, Answer>>,
  { cwd = inside, stdin }: { cwd?: string; stdin?: string } = {},
) => {
  const out: string[] = [];
  const errors: string[] = [];
  const requests: Request[] = [];
  const answer = (payload: unknown): ScriptedAnswer => {
    const { method, parameters } = payload as Request;
    const reply = answers[method];
    return reply === undefined
      ? NOT_FOUND
      : { ok: true, result: reply(parameters) };
  };
  const io: CliIo = {
    cwd,
    interactive: false,
    stderr: (text) => errors.push(text),
    ...(stdin === undefined ? {} : { stdin: () => Effect.succeed(stdin) }),
    stdout: (text) => out.push(text),
  };
  const cli = makeCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection(scriptedTransport(answer, requests)),
      ),
      { call: scriptedCall(answer, requests) },
    ),
  );
  return {
    errors,
    methods: () => requests.map(({ method }) => method),
    out: () => out.join(""),
    requests,
    run: (argv: readonly string[]) => Effect.runPromise(cli(argv, "0.0.0", io)),
  };
};

type Step = {
  readonly executor?: string;
  readonly state: string;
  readonly step: string;
  readonly text: string;
};
type Plan = {
  readonly digest: string;
  readonly noProject?: string;
  readonly project?: { readonly path: string; readonly projectId?: string };
  readonly steps: readonly Step[];
};
type Printed = {
  readonly ok: boolean;
  readonly result: {
    readonly result: {
      readonly plan?: Plan;
      readonly preview?: { readonly plan: Plan };
      readonly project?: unknown;
    };
  };
};
const printed = (text: string): Printed => JSON.parse(text) as Printed;

const id = ["--command-id", "command_setup"];
const NEW = {
  ["connection.system.preview"]: () => previewOf("create"),
} as const;
const APPLY = {
  ...NEW,
  ["connection.grant.set.confirm"]: grantConfirmed,
  ["connection.grant.set.preview"]: grantPreview,
  ["connection.system.confirm"]: () => confirmed,
  ["project.register"]: () => registered,
} as const;
const DONE = {
  ["connection.grant.list"]: () => ({
    items: [grant],
    method: "connection.grant.list",
  }),
  ["connection.system.preview"]: () => previewOf("existing"),
  ["reference.resolve"]: () => resolved,
} as const;

const dryRun = async (
  answers: Readonly<Record<string, Answer>> = NEW,
  more: readonly string[] = [],
  cwd = inside,
) => {
  const run = fixture(answers, { cwd });
  const code = await run.run(["--json", "setup", "--dry-run", ...more, ...id]);
  return { code, plan: printed(run.out()).result.result.plan, run };
};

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
