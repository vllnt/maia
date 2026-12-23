import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  SESSION_DEFAULT_STALE_ERROR_CODE,
  type SessionCreationInput,
  type SessionCreationOutcome,
  type SessionCreationPlan,
} from "@maiaos/sdk";
import { Effect } from "effect";

import type { CliIo } from "../../../index.js";
import { makeTestCli } from "../../../testing/cli.js";
import {
  absentNodeConnector,
  scriptedDependencies,
} from "../../../testing/scripted-node.js";
import { REMEMBERED, runInRepository } from "../../testing/defaults.js";

import { defaultsHint } from "./tasks.js";

const item = (index: number, line: number, task: string) => ({
  commands: {
    create: `command_create_${String(index)}`,
    send: `command_send_${String(index)}`,
    start: `command_start_${String(index)}`,
  },
  index,
  line,
  task,
});

const planFor = (
  input: SessionCreationInput,
  refusals: SessionCreationPlan["refusals"] = [],
): SessionCreationPlan => ({
  items: input.text
    .split("\n")
    .map((text, line) => ({ line: line + 1, text: text.trim() }))
    .filter(({ text }) => text !== "")
    .map(({ line, text }, index) => item(index, line, text)),
  refusals,
  session: input.session,
  workspaceId: input.workspaceId ?? "workspace_default",
});

const receipt = (step: string, index: number, method: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: `command_${step}_${String(index)}`,
  createdAt: "2026-10-03T12:00:00.000Z",
  eventCursor: "1",
  method,
  receiptId: `receipt_${step}_${String(index)}`,
  schemaVersion: 1 as const,
  state: "succeeded" as const,
  target: { id: `session_${String(index)}`, type: "session" },
  updatedAt: "2026-10-03T12:00:00.000Z",
});

const sent = (index: number): SessionCreationOutcome => ({
  index,
  receipts: {
    create: receipt("create", index, "session.create"),
    send: receipt("send", index, "turn.send"),
    start: receipt("start", index, "session.start"),
  },
  sent: {},
  sessionId: `session_${String(index)}`,
  stage: "sent",
  turnId: `turn_${String(index)}`,
});

type Run = {
  readonly outcomes?: (plan: SessionCreationPlan) => SessionCreationOutcome[];
  readonly refusals?: SessionCreationPlan["refusals"];
  readonly stdin?: string;
};

/** The CLI with scripted SDK plan and run operations; records their input. */
const runTasks = async (argv: readonly string[], run: Run = {}) => {
  const planned: SessionCreationInput[] = [];
  const ran: SessionCreationPlan[] = [];
  const out: string[] = [];
  const errors: string[] = [];
  const dependencies = scriptedDependencies(absentNodeConnector, {
    planSessions: (input) =>
      Effect.sync(() => {
        planned.push(input);
        return { ok: true as const, value: planFor(input, run.refusals) };
      }),
    runSessions: (plan) =>
      Effect.sync(() => {
        ran.push(plan);
        return {
          ok: true as const,
          value:
            run.outcomes?.(plan) ??
            plan.items.map((entry) => sent(entry.index)),
        };
      }),
  });
  const { stdin } = run;
  const io: CliIo = {
    stderr: (text) => errors.push(text),
    ...(stdin === undefined ? {} : { stdin: () => Effect.succeed(stdin) }),
    stdout: (text) => out.push(text),
  };
  const code = await makeTestCli(dependencies)(argv, "0.0.0", io);
  return { code, err: errors.join(""), out: out.join(""), planned, ran };
};

void test("--project with a first message keeps the chosen tool groups and MCP servers", async () => {
  const result = await runTasks([
    "--json",
    "session",
    "create",
    "--project",
    "project_01",
    "--harness",
    "codex-cli",
    "--tools",
    "board,mailbox",
    "--mcp",
    "echo",
    "--text",
    "Post the plan.",
  ]);
  assert.equal(result.code, 0);
  assert.deepEqual(result.planned[0]?.session, {
    executor: "codex-cli",
    mcpServers: ["echo"],
    tools: ["board", "mailbox"],
  });
});

void test("--text creates one Session in the named Workspace and sends the text as its first turn", async () => {
  const result = await runTasks([
    "--json",
    "session",
    "create",
    "--workspace",
    "workspace_01",
    "--harness",
    "codex-cli",
    "--text",
    "Fix the flaky test.",
  ]);
  assert.equal(result.code, 0);
  assert.deepEqual(result.planned, [
    {
      defaults: true,
      session: { executor: "codex-cli" },
      split: "whole",
      text: "Fix the flaky test.",
      workspaceId: "workspace_01",
    },
  ]);
  assert.deepEqual(JSON.parse(result.out), {
    ok: true,
    result: {
      command: "session.create.tasks",
      result: {
        items: [
          {
            line: 1,
            receipts: sent(0).receipts,
            sessionId: "session_0",
            stage: "sent",
            turnId: "turn_0",
          },
        ],
        workspaceId: "workspace_01",
      },
    },
  });
});

void test("--executor and --message still read as the deprecated spellings of --harness and --text", async () => {
  const result = await runTasks([
    "--json",
    "session",
    "create",
    "--workspace",
    "workspace_01",
    "--executor",
    "codex-cli",
    "--message",
    "Fix the flaky test.",
  ]);
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(result.planned, [
    {
      defaults: true,
      session: { executor: "codex-cli" },
      split: "whole",
      text: "Fix the flaky test.",
      workspaceId: "workspace_01",
    },
  ]);
});

void test("--label with --text gives the Session its labels", async () => {
  const result = await runTasks([
    "--json",
    "session",
    "create",
    "--workspace",
    "workspace_01",
    "--label",
    "owner=ci-bot",
    "--label",
    "lane=e1",
    "--text",
    "Fix the flaky test.",
  ]);
  assert.equal(result.code, 0);
  assert.deepEqual(result.planned[0]?.session, {
    labels: { lane: "e1", owner: "ci-bot" },
  });
});

void test("--text sends the Agent definition and the effort to session.create", async () => {
  const agentId = `agent_${"a".repeat(32)}`;
  const fromAgent = await runTasks([
    "--json",
    "session",
    "create",
    "--workspace",
    "workspace_01",
    "--agent",
    agentId,
    "--text",
    "Say hello.",
  ]);
  assert.equal(fromAgent.code, 0);
  assert.deepEqual(
    fromAgent.planned.map(({ session }) => session),
    [{ agentId }],
  );
  const withEffort = await runTasks([
    "--json",
    "session",
    "create",
    "--workspace",
    "workspace_01",
    "--harness",
    "codex-cli",
    "--effort",
    "high",
    "--text",
    "Say hello.",
  ]);
  assert.equal(withEffort.code, 0);
  assert.deepEqual(
    withEffort.planned.map(({ session }) => session),
    [{ effort: "high", executor: "codex-cli" }],
  );
});

void test("--text, --from-file and --prompt-stdin keep --host-authority, --permission and --cwd", async () => {
  const flags = [
    "--workspace",
    "workspace_01",
    "--harness",
    "claude-code",
    "--host-authority",
    "--permission",
    "plan",
    "--cwd",
    "/work/checkout",
  ];
  const sources = [
    await runTasks(["--json", "session", "create", ...flags, "--text", "x"]),
    await runTasks(
      ["--json", "session", "create", ...flags, "--prompt-stdin"],
      { stdin: "x" },
    ),
  ];
  assert.deepEqual(
    sources.flatMap(({ planned }) => planned.map(({ session }) => session)),
    [
      {
        cwd: "/work/checkout",
        executor: "claude-code",
        hostAuthority: true,
        permission: "plan",
      },
      {
        cwd: "/work/checkout",
        executor: "claude-code",
        hostAuthority: true,
        permission: "plan",
      },
    ],
  );
});

void test("--command-id with --text names the one Session's create, start and send", async () => {
  const argv = [
    "session",
    "create",
    "--workspace",
    "workspace_01",
    "--harness",
    "codex-cli",
    "--text",
    "Fix it.",
    "--command-id",
    "create-1",
  ];
  const first = await runTasks(argv);
  const retry = await runTasks(argv);
  assert.equal(first.code, 0);
  assert.deepEqual(
    first.ran.map((plan) => plan.items.map((entry) => entry.commands)),
    [[{ create: "create-1", send: "create-1.send", start: "create-1.start" }]],
  );
  assert.deepEqual(retry.ran, first.ran);
  const long = await runTasks([
    "session",
    "create",
    "--workspace",
    "workspace_01",
    "--text",
    "Fix it.",
    "--command-id",
    "c".repeat(123),
  ]);
  assert.equal(long.code, 64);
  assert.deepEqual(long.ran, []);
});

void test("the session create help example runs", async () => {
  const help = await runTasks(["session", "create", "--help"]);
  const example = /^Example:\n {2}(.*)$/mu.exec(help.out)?.[1] ?? "";
  const argv = [...example.matchAll(/'([^']*)'|(\S+)/gu)]
    .map(([, quoted, word]) => quoted ?? word ?? "")
    .slice(1);
  const result = await runTasks([...argv, "--workspace", "workspace_01"]);
  assert.deepEqual(argv, [
    "--json",
    "session",
    "create",
    "--harness",
    "codex-cli",
    "--base",
    "HEAD",
    "--text",
    "Fix the build",
  ]);
  assert.equal(result.code, 0);
  assert.equal(result.planned[0]?.text, "Fix the build");
  assert.deepEqual(result.planned[0]?.session, {
    executor: "codex-cli",
    worktree: { baseRef: "HEAD" },
  });
});

void test("--from-file makes one Session per line in the Project's default Workspace, one compact line each", async () => {
  const directory = await mkdtemp(join(tmpdir(), "maia-tasks-"));
  const path = join(directory, "tasks.txt");
  await writeFile(path, "first task\n\nsecond task\n");
  const result = await runTasks([
    "session",
    "create",
    "--from-file",
    path,
    "--project",
    "project_01",
    "--connection",
    "connection_01",
    "--base",
    "main",
  ]);
  await rm(directory, { force: true, recursive: true });
  assert.equal(result.code, 0);
  assert.deepEqual(result.planned, [
    {
      defaults: true,
      projectId: "project_01",
      session: {
        connectionId: "connection_01",
        worktree: { baseRef: "main" },
      },
      split: "lines",
      text: "first task\n\nsecond task\n",
    },
  ]);
  assert.equal(
    result.out,
    [
      "LINE  STAGE  SESSION    TURN    COMMAND  ERROR\n",
      "1     sent   session_0  turn_0  -        -\n",
      "3     sent   session_1  turn_1  -        -\n",
    ].join(""),
  );
});

void test("--text with --base --branch plans the worktree's branch; --from-file refuses one", async () => {
  const named = await runTasks([
    "session",
    "create",
    "--workspace",
    "workspace_01",
    "--harness",
    "codex-cli",
    "--base",
    "main",
    "--branch",
    "maia/df-d-x",
    "--text",
    "Fix it.",
  ]);
  assert.equal(named.code, 0);
  assert.deepEqual(named.planned[0]?.session.worktree, {
    baseRef: "main",
    branch: "maia/df-d-x",
  });
  const batch = await runTasks([
    "session",
    "create",
    "--project",
    "project_01",
    "--harness",
    "codex-cli",
    "--base",
    "main",
    "--branch",
    "maia/df-d-x",
    "--from-file",
    "tasks.txt",
  ]);
  assert.equal(batch.code, 64);
  assert.deepEqual(batch.planned, []);
  assert.match(batch.err, /'--branch'.*'--from-file'/u);
});

void test("--prompt-stdin reads the task from standard input", async () => {
  const result = await runTasks(
    ["session", "create", "--workspace", "workspace_01", "--prompt-stdin"],
    { stdin: "Review the diff." },
  );
  assert.equal(result.code, 0);
  assert.equal(result.planned[0]?.text, "Review the diff.");
  assert.equal(result.planned[0]?.split, "whole");
});

void test("a refused line sends nothing and is a usage error", async () => {
  const result = await runTasks(
    ["session", "create", "--workspace", "workspace_01", "--text", "too long"],
    { refusals: [{ line: 1, reason: "too_long" }] },
  );
  assert.equal(result.code, 64);
  assert.deepEqual(result.ran, []);
  assert.match(result.err, /Task line 1 exceeds 16384 bytes/u);
});

void test("an unknown item exits 76 with the command to reconcile; one refused for a full host exits 75", async () => {
  const lost: SessionCreationOutcome = {
    error: {
      _tag: "MaiaError",
      code: "outcome_unknown",
      commandId: "command_send_0",
      kind: "outcome_unknown",
      operationId: "turn.send",
      retryable: true,
    },
    index: 0,
    receipts: {
      create: receipt("create", 0, "session.create"),
      start: receipt("start", 0, "session.start"),
    },
    sent: {
      send: {
        commandId: "command_send_0",
        expectedRevision: "3",
        input: { text: "go", type: "text" },
        sessionId: "session_0",
      },
    },
    sessionId: "session_0",
    stage: "unknown",
  };
  const unknown = await runTasks(
    [
      "--json",
      "session",
      "create",
      "--workspace",
      "workspace_01",
      "--text",
      "go",
    ],
    { outcomes: () => [lost] },
  );
  assert.equal(unknown.code, 76);
  assert.deepEqual(
    (JSON.parse(unknown.out) as { error: unknown; ok: boolean }).error,
    {
      code: "outcome_unknown",
      message: "Line 1 stopped at turn.send: outcome_unknown.",
      retryable: true,
    },
  );
  assert.deepEqual(
    (
      JSON.parse(unknown.out) as {
        readonly result: { readonly result: { readonly items: unknown } };
      }
    ).result.result.items,
    [
      {
        error: {
          _tag: "MaiaError",
          code: "outcome_unknown",
          commandId: "command_send_0",
          kind: "outcome_unknown",
          operationId: "turn.send",
          retryable: true,
        },
        line: 1,
        receipts: {
          create: receipt("create", 0, "session.create"),
          start: receipt("start", 0, "session.start"),
        },
        recovery: { commandId: "command_send_0" },
        sessionId: "session_0",
        stage: "unknown",
      },
    ],
  );
  const text = await runTasks(
    ["session", "create", "--workspace", "workspace_01", "--text", "go"],
    { outcomes: () => [lost] },
  );
  assert.equal(
    text.out,
    "stage:   unknown\nsession: session_0\ncommand: command_send_0\nerror:   turn.send:outcome_unknown\n",
  );
  const refused = await runTasks(
    ["session", "create", "--workspace", "workspace_01", "--text", "go"],
    {
      outcomes: () => [
        {
          error: {
            _tag: "MaiaError",
            code: "saturated",
            kind: "refused",
            operationId: "session.create",
            retryable: true,
          },
          index: 0,
          receipts: {},
          sent: {},
          stage: "refused",
        },
      ],
    },
  );
  assert.equal(refused.code, 75);
  assert.equal(
    refused.out,
    "stage: refused\nerror: session.create:saturated\n",
  );
});

void test("a refusal prints the reason the Node gave, and --json carries it", async () => {
  const reason =
    "Host cpu headroom refused: measured 0.85 load/CPU; required <= 0.01 load/CPU.";
  const run = {
    outcomes: (): SessionCreationOutcome[] => [
      {
        error: {
          _tag: "MaiaError",
          code: "saturated",
          kind: "refused",
          message: reason,
          operationId: "session.create",
          retryable: true,
        },
        index: 0,
        receipts: {},
        sent: {},
        stage: "refused",
      },
    ],
  };
  const argv = [
    "session",
    "create",
    "--workspace",
    "workspace_01",
    "--text",
    "go",
  ];
  const plain = await runTasks(argv, run);
  assert.equal(plain.code, 75);
  assert.equal(
    plain.out,
    `stage: refused\nerror: session.create:saturated (${reason})\n`,
  );
  const raw = await runTasks(["--json", ...argv], run);
  const json = JSON.parse(raw.out) as { error: unknown };
  assert.deepEqual(json.error, {
    code: "saturated",
    message: reason,
    retryable: true,
  });
});

void test("a host-authority orchestrator without an owner label prints the rule it broke and the flags that fix it", async () => {
  const reason =
    "The Maia request failed runtime validation: Expected host authority only for an executor Session without a worktree, Agent or Agent definition, in the worker role or as an orchestrator with an owner label.";
  const hint =
    "Add '--label owner=<name>' to make it the Project's manager, or drop '--role orchestrator' to run it as a worker.";
  const run = {
    outcomes: (): SessionCreationOutcome[] => [
      {
        error: {
          _tag: "MaiaError",
          code: "invalid_request",
          commandId: "command_create_0",
          kind: "invalid",
          message: reason,
          operationId: "session.create",
          retryable: false,
        },
        index: 0,
        receipts: {},
        sent: {},
        stage: "refused",
      },
    ],
  };
  const argv = [
    "session",
    "create",
    "--workspace",
    "workspace_01",
    "--host-authority",
    "--role",
    "orchestrator",
    "--harness",
    "claude-code",
    "--text",
    "go",
  ];
  const plain = await runTasks(argv, run);
  assert.equal(plain.code, 70);
  assert.equal(
    plain.out,
    `stage: refused\nerror: session.create:invalid_request (${reason})\n`,
  );
  assert.equal(plain.err, `${hint}\n`);
  const raw = await runTasks(["--json", ...argv], run);
  const json = JSON.parse(raw.out) as { error: unknown; hint: unknown };
  assert.deepEqual(json.error, {
    code: "invalid_request",
    message: reason,
    retryable: false,
  });
  assert.equal(json.hint, hint);
  const owned = await runTasks(
    [...argv.slice(0, -2), "--label", "owner=ana", "--text", "go"],
    run,
  );
  assert.equal(owned.err, "");
});

const refusedWithControls = (index: number): SessionCreationOutcome => ({
  error: {
    _tag: "MaiaError",
    code: "saturated",
    kind: "refused",
    message: "busy\u001B[31m\nSESSION forged",
    operationId: "session.create",
    retryable: true,
  },
  index,
  receipts: {},
  sent: {},
  stage: "refused",
});

void test("a batch prints a refusal's reason on one line, whatever control characters it holds", async () => {
  const lines = await runTasks(
    ["session", "create", "--workspace", "workspace_01", "--text", "one\ntwo"],
    { outcomes: () => [refusedWithControls(0), sent(1)] },
  );
  assert.ok(
    lines.out.includes("session.create:saturated (busy�[31m�SESSION forged)"),
  );
  assert.equal(lines.out.includes("\u001B"), false);
  assert.equal(lines.out.split("\n").length, 4);
});

void test("a Session that failed to start reports why, and the batch is not ok", async () => {
  const doomed: SessionCreationOutcome = {
    error: {
      _tag: "MaiaError",
      code: "session_failed",
      failure: {
        code: "worker_start_failed",
        message: "The Codex CLI would not start.",
      },
      kind: "refused",
      operationId: "session.show",
      retryable: false,
    },
    index: 0,
    receipts: {
      create: receipt("create", 0, "session.create"),
      start: receipt("start", 0, "session.start"),
    },
    sent: {},
    sessionId: "session_0",
    stage: "refused",
  };
  const argv = [
    "session",
    "create",
    "--workspace",
    "workspace_01",
    "--text",
    "go",
  ];
  const json = await runTasks(["--json", ...argv], {
    outcomes: () => [doomed],
  });
  assert.equal(json.code, 70);
  const parsed = JSON.parse(json.out) as {
    error: unknown;
    ok: boolean;
    result: { result: { items: { error: unknown }[] } };
  };
  assert.equal(parsed.ok, false);
  assert.deepEqual(parsed.error, {
    code: "worker_start_failed",
    message: "The Codex CLI would not start.",
    retryable: false,
  });
  assert.deepEqual(parsed.result.result.items[0]?.error, doomed.error);
  const text = await runTasks(argv, { outcomes: () => [doomed] });
  assert.equal(
    text.out,
    "stage:   refused\nsession: session_0\nerror:   session.show:session_failed (worker_start_failed: The Codex CLI would not start.)\n",
  );
  const ok = await runTasks(["--json", ...argv]);
  assert.deepEqual(Object.keys(JSON.parse(ok.out) as object).toSorted(), [
    "ok",
    "result",
  ]);
  assert.equal((JSON.parse(ok.out) as { ok: boolean }).ok, true);
});

void test("task options are exclusive and need a target before any request", async () => {
  const invalid = await Promise.all(
    [
      ["session", "create", "--text", "go"],
      ["session", "create", "--workspace", "workspace_01", "--text", "  "],
      [
        "session",
        "create",
        "--workspace",
        "workspace_01",
        "--text",
        "",
        "--from-file",
        "tasks.txt",
      ],
      [
        "session",
        "create",
        "--workspace",
        "workspace_01",
        "--text",
        "a",
        "--prompt-stdin",
      ],
      [
        "session",
        "create",
        "--workspace",
        "workspace_01",
        "--workspace",
        "w",
        "--text",
        "a",
      ],
      [
        "session",
        "create",
        "--workspace",
        "workspace_01",
        "--command-id",
        "c",
        "--from-file",
        "tasks.txt",
      ],
      [
        "session",
        "create",
        "--from-file",
        "/nonexistent/tasks.txt",
        "--project",
        "project_p",
      ],
    ].map((argv) => runTasks(argv)),
  );
  assert.deepEqual(
    invalid.map((result) => [result.code, result.planned.length]),
    invalid.map(() => [64, 0]),
  );
  assert.equal(invalid.at(-1)?.err.includes("/nonexistent"), false);
});

void test("session defaults show reads the default of the folder's Project", async () => {
  const shown = await runInRepository(["session", "defaults", "show"]);
  assert.equal(shown.code, 0, shown.stderr);
  assert.deepEqual(JSON.parse(shown.stdout).result, {
    command: "session.defaults.show",
    result: REMEMBERED,
  });
  assert.match(
    JSON.stringify(shown.seen.at(-1)),
    /"session\.defaults\.show".*"workspaceId":"workspace_app"/u,
  );
});

void test("session defaults show outside a registered Project names 'maia project register .'", async () => {
  const outside = await runInRepository(["session", "defaults", "show"], {
    registered: false,
  });
  assert.equal(outside.code, 64);
  assert.match(outside.stderr, /maia project register \./u);
});

void test("only a stale default gets the hint that names the options picking another account", () => {
  assert.match(
    defaultsHint({
      code: SESSION_DEFAULT_STALE_ERROR_CODE,
      message: "Stale.",
      retryable: false,
    }) ?? "",
    /--harness.*--connection/u,
  );
  assert.equal(
    defaultsHint({
      code: "resource_not_found",
      message: "Gone.",
      retryable: false,
    }),
    undefined,
  );
});

const createInRepository = (
  argv: readonly string[],
  options?: Parameters<typeof runInRepository>[1],
) => runInRepository(["session", "create", ...argv], options);

void test("inside a registered Project, session create --text takes no other option and asks the Node for its default", async () => {
  const created = await createInRepository(["--text", "Fix the build"]);
  assert.deepEqual(created.inputs, [
    {
      defaults: true,
      session: {},
      split: "whole",
      text: "Fix the build",
      workspaceId: "workspace_app",
    },
  ]);
  assert.match(created.stderr, /Stop here/u);
});

void test("outside a registered Project, session create names 'maia project register .' as the next command", async () => {
  const outside = await createInRepository(["--text", "Fix the build"], {
    registered: false,
  });
  assert.equal(outside.code, 64);
  assert.match(outside.stderr, /maia project register \./u);
  assert.deepEqual(outside.inputs, []);
});

void test("an option the person names reaches the planner over the default", async () => {
  const named = await createInRepository([
    "--harness",
    "claude-code",
    "--effort",
    "low",
    "--text",
    "Fix the build",
  ]);
  const lone = await createInRepository([
    "--effort",
    "low",
    "--model",
    "gpt-5",
    "--text",
    "Fix the build",
  ]);
  assert.deepEqual(
    [...named.inputs, ...lone.inputs].map((input) => input.session),
    [
      { effort: "low", executor: "claude-code" },
      { effort: "low", model: "gpt-5" },
    ],
  );
});

void test("a lone --base with --text reaches the planner, which gives the worktree to the default; without --text it needs a harness", async () => {
  const lone = await createInRepository([
    "--base",
    "HEAD",
    "--text",
    "Add a test for the parser.",
  ]);
  assert.match(lone.stderr, /Stop here/u);
  assert.deepEqual(
    lone.inputs.map((input) => [input.defaults, input.session]),
    [[true, { worktree: { baseRef: "HEAD" } }]],
  );
  const bare = await createInRepository(["--base", "HEAD"]);
  assert.equal(bare.code, 64);
  assert.match(bare.stderr, /Option '--base' needs '--agent'/u);
  assert.deepEqual(bare.inputs, []);
});

void test("--agent with --model or --effort is refused and sends nothing: the Node's default does not apply to a named Agent", async () => {
  const refused = await Promise.all(
    [
      ["--model", "gpt-5"],
      ["--effort", "high"],
    ].map(async ([option = "", value = ""]) =>
      createInRepository([
        "--agent",
        `agent_${"a".repeat(32)}`,
        option,
        value,
        "--text",
        "Fix the build",
      ]),
    ),
  );
  assert.deepEqual(
    refused.map((result) => [result.code, result.inputs.length]),
    [
      [64, 0],
      [64, 0],
    ],
  );
  assert.match(refused[0]?.stderr ?? "", /Option '--agent' .*drop '--model'/u);
  assert.match(refused[1]?.stderr ?? "", /Option '--agent' .*drop '--effort'/u);
});

void test("a stale default is refused with its typed code and the options that pick another account", async () => {
  const stale = await createInRepository(["--text", "Fix the build"], {
    refusal: {
      code: SESSION_DEFAULT_STALE_ERROR_CODE,
      message:
        "The last-used account connection_gone of this Project is not enabled: name a harness or an account.",
      retryable: false,
    },
  });
  assert.notEqual(stale.code, 0);
  assert.match(stale.stderr, /"code":"session_default_stale"/u);
  assert.match(
    stale.stderr,
    /"hint":"Name '--harness' or '--connection' to pick the account\."/u,
  );
  assert.match(stale.stderr, /connection_gone/u);
});
