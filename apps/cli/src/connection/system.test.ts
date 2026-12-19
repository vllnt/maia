import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import test from "node:test";

import { Effect } from "effect";

import { type CliIo, makeCli } from "../index.js";
import { testEnvironment } from "../testing/cli.js";
import {
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

const gatewayHint =
  "maia login gateway --name <name> --base-url https://proxy.example.test --api-key-stdin";

const nil = JSON.parse("null") as null;
const at = "2026-10-02T10:00:00.000Z";
const digest = `sha256:${"b".repeat(64)}`;
const proof = "p".repeat(43);

const detected = {
  executors: [
    {
      accountKind: "api_key_helper",
      auth: "custom-endpoint",
      binary: {
        found: true,
        onNodePath: true,
        path: "/Users/example/.local/bin/claude",
        version: "2.1.287",
      },
      endpoint: {
        credential: "helper",
        hint: gatewayHint,
        host: "proxy.example.test",
      },
      executableApproved: false,
      executor: "claude-code",
    },
    {
      accountKind: "chatgpt",
      auth: "vendor-login",
      binary: {
        found: true,
        onNodePath: true,
        path: "/Users/example/.local/bin/codex",
        version: "0.160.0",
      },
      executableApproved: false,
      executor: "codex-cli",
    },
  ],
  method: "connection.detect",
} as const;

const previewOf = (codex: Record<string, unknown>) => ({
  actorId: "actor_local_user",
  commandId: "command_setup",
  expiresAt: "2026-10-02T10:01:00.000Z",
  inputDigest: digest,
  issuedAt: at,
  items: [
    {
      auth: "custom-endpoint",
      endpoint: {
        credential: "helper",
        hint: gatewayHint,
        host: "proxy.example.test",
      },
      executor: "claude-code",
      reason: "settings-endpoint",
    },
    { auth: "vendor-login", executor: "codex-cli", ...codex },
  ],
  method: "connection.system.preview",
  proof,
});
const codexExecutable = {
  action: "approve",
  path: "/Users/example/.local/bin/codex",
  version: "0.160.0",
} as const;
const toCreate = previewOf({
  connection: { action: "create", maxConcurrentSessions: 6, name: "codex" },
  executable: codexExecutable,
});
/** The Node repeats the requested cap in its preview; the confirmation sends it back. */
const toCreateCapped = { ...toCreate, maxConcurrentSessions: 6 };
const receipt = (method: string, target: { id: string; type: string }) => ({
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "setup_0123",
  createdAt: at,
  eventCursor: "4",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target,
  updatedAt: at,
});
const confirmed = {
  actorId: "actor_local_user",
  commandId: "command_setup",
  delivery: "new",
  inputDigest: digest,
  items: [
    {
      approvalReceipt: receipt("integration.apply.codex", {
        id: "codex",
        type: "integration-authorization",
      }),
      connection: {
        configRoot: { kind: "system-default" },
        connectionId: "connection_codex",
        createdAt: at,
        executor: "codex-cli",
        limitedUntil: nil,
        maxConcurrentSessions: 6,
        name: "codex",
        revision: "1",
        schemaVersion: "maia.connection/v1",
        state: "enabled",
        updatedAt: at,
      },
      connectionReceipt: receipt("connection.create", {
        id: "connection_codex",
        type: "connection",
      }),
      executor: "codex-cli",
    },
  ],
  method: "connection.system.confirm",
};

type Answers = Readonly<Record<string, unknown>>;

const fixture = (
  answers: Answers,
  terminal: {
    readonly answer?: string;
    readonly interactive?: boolean;
    readonly stdin?: string;
    readonly stdoutIsTerminal?: boolean;
  } = {},
) => {
  const out: string[] = [];
  const error: string[] = [];
  const asked: string[] = [];
  const requests: unknown[] = [];
  const { answer, interactive = false, stdin, stdoutIsTerminal } = terminal;
  const io: CliIo = {
    /** Outside a Git repository, so the plan has no Project step. */
    cwd: tmpdir(),
    interactive,
    prompt: (question) =>
      Effect.sync(() => {
        asked.push(question);
        return answer;
      }),
    stderr: (text) => {
      error.push(text);
    },
    ...(stdin === undefined ? {} : { stdin: () => Effect.succeed(stdin) }),
    stdout: (text) => {
      out.push(text);
    },
    ...(stdoutIsTerminal === undefined ? {} : { stdoutIsTerminal }),
  };
  const transport = scriptedTransport((payload) => {
    const method = (payload as { readonly method: string }).method;
    const answered: Answers = {
      // Every account `connection detect` reads its status against.
      ["connection.list"]: { items: [], method: "connection.list" },
      ...answers,
    };
    return method in answered
      ? { ok: true, result: answered[method] }
      : {
          error: {
            code: "storage_conflict",
            message: "Stale.",
            retryable: false,
          },
          ok: false,
        };
  }, requests);
  const cli = makeCli(
    scriptedDependencies(scriptedConnector(scriptedConnection(transport))),
  );
  return {
    asked,
    errors: error,
    out,
    requests,
    run: (argv: readonly string[]) => Effect.runPromise(cli(argv, "0.0.0", io)),
    /** Runs with these variables and nothing ambient, such as `NO_COLOR`. */
    runWith: (
      argv: readonly string[],
      variables: readonly (readonly [string, string])[],
    ) =>
      Effect.runPromise(
        cli(argv, "0.0.0", io).pipe(Effect.provide(testEnvironment(variables))),
      ),
  };
};

void test("connection detect prints kinds, versions and hosts, never an account", async () => {
  const text = fixture({ ["connection.detect"]: detected });
  assert.equal(await text.run(["connection", "detect"]), 0);
  assert.deepEqual(text.requests, [
    {
      method: "connection.detect",
      parameters: { includeIntegrations: true, upkeep: true },
    },
    { method: "connection.list", parameters: { limit: 100 } },
  ]);
  assert.equal(
    text.out.join(""),
    [
      "claude-code 2.1.287 /Users/example/.local/bin/claude: Found, not approved",
      "  custom endpoint proxy.example.test (credential helper); no system-default account; executable not approved",
      "  next: 'maia setup' uses it with the CLI's own config; Maia keeps no key",
      `  for worker Sessions: ${gatewayHint}`,
      "codex-cli 0.160.0 /Users/example/.local/bin/codex: Found, not approved",
      "  signed in (chatgpt); no system-default account; executable not approved",
      "",
    ].join("\n"),
  );
  const json = fixture({ ["connection.detect"]: detected });
  assert.equal(await json.run(["--json", "connection", "detect"]), 0);
  assert.deepEqual(JSON.parse(json.out.join("")), {
    ok: true,
    result: {
      command: "connection.detect",
      result: {
        ...detected,
        executors: detected.executors.map((item) => ({
          ...item,
          binary: { ...item.binary, pathScope: "node-local" },
        })),
      },
    },
  });
});

void test("connection detect colours a status word on a terminal, never with NO_COLOR, a pipe or --json", async () => {
  const yellow = "\u001B[33mFound, not approved\u001B[0m";
  const runs = await Promise.all(
    (
      [
        [true, [], ["connection", "detect"]],
        [true, [["NO_COLOR", "1"]], ["connection", "detect"]],
        [false, [], ["connection", "detect"]],
        [true, [], ["--json", "connection", "detect"]],
      ] as const
    ).map(async ([stdoutIsTerminal, variables, argv]) => {
      const run = fixture(
        { ["connection.detect"]: detected },
        { stdoutIsTerminal },
      );
      assert.equal(await run.runWith(argv, variables), 0);
      return run.out.join("").includes("\u001B[");
    }),
  );
  assert.deepEqual(runs, [true, false, false, false]);
  const coloured = fixture(
    { ["connection.detect"]: detected },
    { stdoutIsTerminal: true },
  );
  await coloured.runWith(["connection", "detect"], []);
  assert.ok(coloured.out.join("").includes(`claude: ${yellow}`));
});

/** A Codex account as `connection.list` gives it: the system default, or one `maia login` set up. */
const codexAccount = (
  configRoot:
    | { readonly kind: "maia-managed"; readonly path: string }
    | { readonly kind: "system-default" },
) => ({
  configRoot,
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
});

/** The Codex CLI approved with no sign-in of its own, beside the test's Claude Code. */
const codexSignedOut = (system: boolean) => {
  const [claude, codex] = detected.executors;
  return {
    ...detected,
    executors: [
      claude,
      {
        ...codex,
        auth: "none",
        ...(system
          ? {
              connection: {
                connectionId: "connection_codex",
                name: "codex",
                state: "enabled",
              },
            }
          : {}),
        executableApproved: true,
      },
    ],
  };
};

/** `connection detect` on a terminal over these answers: what it printed. */
const detectOn = async (answers: Answers) => {
  const run = fixture(answers, { stdoutIsTerminal: true });
  assert.equal(await run.runWith(["connection", "detect"], []), 0);
  return run.out.join("");
};

void test("connection detect reads an approved CLI with no sign-in as signed out, in red, though its system account is on", async () => {
  const out = await detectOn({
    ["connection.detect"]: codexSignedOut(true),
    ["connection.list"]: {
      items: [codexAccount({ kind: "system-default" })],
      method: "connection.list",
    },
  });
  assert.ok(out.includes("codex: \u001B[31mSigned out\u001B[0m"), out);
});

void test("connection detect reads a CLI ready on an account `maia login` set up, which keeps its own sign-in", async () => {
  const out = await detectOn({
    ["connection.detect"]: codexSignedOut(false),
    ["connection.list"]: {
      items: [
        codexAccount({
          kind: "maia-managed",
          path: "/Users/example/.maia/state/accounts/connection_codex",
        }),
      ],
      method: "connection.list",
    },
  });
  assert.ok(out.includes("codex: \u001B[32mReady\u001B[0m"), out);
});

void test("setup --yes previews, then confirms the exact preview", async () => {
  const run = fixture({
    ["connection.system.confirm"]: confirmed,
    ["connection.system.preview"]: toCreateCapped,
  });
  const argv = [
    "setup",
    "--yes",
    "--max-sessions",
    "6",
    "--command-id",
    "command_setup",
  ];
  assert.equal(await run.run(argv), 0);
  assert.deepEqual(run.requests, [
    {
      method: "connection.system.preview",
      parameters: {
        commandId: "command_setup",
        includeIntegrations: true,
        maxConcurrentSessions: 6,
      },
    },
    {
      method: "connection.system.confirm",
      parameters: {
        commandId: "command_setup",
        inputDigest: digest,
        maxConcurrentSessions: 6,
        proof,
      },
    },
  ]);
  const shown = run.out.join("");
  assert.ok(shown.includes(gatewayHint));
  assert.match(
    shown,
    /claude-code: skipped, its custom endpoint lives in ~\/\.claude\/settings\.json/u,
  );
  assert.match(
    shown,
    /codex-cli 0\.160\.0: create account codex \(system default, 6 Sessions\); approve \/Users\/example\/\.local\/bin\/codex/u,
  );
  assert.match(
    shown,
    /codex-cli: account codex \(connection_codex\), created, executable approved/u,
  );
  assert.equal(run.asked.length, 0);
});

const piPath = "/usr/local/bin/pi";

void test("setup on a Node whose usable executor is an approved pi alone is already set up", async () => {
  const done = fixture({
    ["connection.system.preview"]: {
      ...previewOf({ auth: "none", reason: "signed-out" }),
      includeIntegrations: true,
      integrations: [
        { executable: { action: "existing", path: piPath }, executor: "pi" },
      ],
    },
  });
  assert.equal(await done.run(["setup", "--command-id", "command_setup"]), 0);
  assert.equal(done.requests.length, 1);
  assert.match(done.out.join(""), /Already set up\.\n$/u);
});

void test("setup with no usable executor names why it skipped pi too", async () => {
  const none = fixture({
    ["connection.system.preview"]: {
      ...previewOf({ auth: "none", reason: "signed-out" }),
      includeIntegrations: true,
      integrations: [{ executor: "pi", reason: "not-on-node-path" }],
    },
  });
  assert.equal(
    await none.run(["--json", "setup", "--command-id", "command_setup"]),
    66,
  );
  const { error } = JSON.parse(none.errors.join("")) as {
    readonly error: { readonly message: string };
  };
  assert.match(
    error.message,
    /; pi not on the Node's PATH; start the Node from a shell that finds it\.$/u,
  );
});

void test("connection detect lists pi, and setup plans and confirms its approval", async () => {
  const detect = fixture({
    ["connection.detect"]: {
      ...detected,
      integrations: [
        {
          binary: { found: true, onNodePath: true, path: piPath },
          executableApproved: false,
          executor: "pi",
        },
      ],
    },
  });
  assert.equal(await detect.run(["connection", "detect"]), 0);
  assert.match(
    detect.out.join(""),
    /\npi \/usr\/local\/bin\/pi: executable not approved; signs in through a gateway account\n$/u,
  );

  const preview = {
    ...toCreate,
    includeIntegrations: true,
    integrations: [
      { executable: { action: "approve", path: piPath }, executor: "pi" },
    ],
  };
  const previewed = fixture({ ["connection.system.preview"]: preview });
  assert.equal(
    await previewed.run([
      "--json",
      "setup",
      "--dry-run",
      "--command-id",
      "command_setup",
    ]),
    0,
  );
  const printed = previewed.out.join("");
  const shown = JSON.parse(printed) as {
    readonly result: {
      readonly result: {
        readonly integrations: unknown;
        readonly plan: { readonly steps: readonly unknown[] };
      };
    };
  };
  assert.deepEqual(shown.result.result.integrations, [
    {
      executable: { action: "approve", path: piPath, pathScope: "node-local" },
      executor: "pi",
    },
  ]);
  assert.deepEqual(shown.result.result.plan.steps.at(-1), {
    executor: "pi",
    state: "change",
    step: "executable",
    text: "approve the installed build (version unknown)",
  });

  const withPi = {
    ...confirmed,
    integrations: [
      {
        approvalReceipt: receipt("integration.apply.pi", {
          id: "pi",
          type: "integration-authorization",
        }),
        executor: "pi",
      },
    ],
  };
  const yes = fixture({
    ["connection.system.confirm"]: withPi,
    ["connection.system.preview"]: preview,
  });
  assert.equal(
    await yes.run(["setup", "--yes", "--command-id", "command_setup"]),
    0,
  );
  assert.deepEqual(yes.requests, [
    {
      method: "connection.system.preview",
      parameters: { commandId: "command_setup", includeIntegrations: true },
    },
    {
      method: "connection.system.confirm",
      parameters: {
        commandId: "command_setup",
        includeIntegrations: true,
        inputDigest: digest,
        proof,
      },
    },
  ]);
  assert.match(yes.out.join(""), /\n {2}pi: approve \/usr\/local\/bin\/pi\n/u);
  assert.match(yes.out.join(""), /\npi: executable approved\n/u);
});

void test("setup --yes --json adopts a custom endpoint with the CLI's own config, and the account shows its host", async () => {
  const endpoint = {
    credential: "helper",
    hint: gatewayHint,
    host: "proxy.example.test",
  } as const;
  const claudeExecutable = {
    action: "approve",
    path: "/Users/example/.local/bin/claude",
    version: "2.1.287",
  } as const;
  const preview = {
    ...toCreate,
    items: [
      {
        auth: "custom-endpoint",
        connection: {
          action: "create",
          maxConcurrentSessions: 2,
          name: "claude",
        },
        endpoint,
        executable: claudeExecutable,
        executor: "claude-code",
      },
      { auth: "vendor-login", executor: "codex-cli", reason: "name-taken" },
    ],
  };
  const adopted = {
    ...confirmed,
    items: [
      {
        approvalReceipt: receipt("integration.apply.claude-code", {
          id: "claude-code",
          type: "integration-authorization",
        }),
        connection: {
          ...confirmed.items[0]?.connection,
          connectionId: "connection_claude",
          endpoint: { credential: "cli-config", host: "proxy.example.test" },
          executor: "claude-code",
          maxConcurrentSessions: 2,
          name: "claude",
        },
        connectionReceipt: receipt("connection.create", {
          id: "connection_claude",
          type: "connection",
        }),
        executor: "claude-code",
      },
    ],
  };
  const text = fixture({
    ["connection.system.confirm"]: adopted,
    ["connection.system.preview"]: preview,
  });
  assert.equal(
    await text.run(["setup", "--yes", "--command-id", "command_setup"]),
    0,
  );
  assert.match(
    text.out.join(""),
    /claude-code 2\.1\.287: create account claude \(system default, 2 Sessions\); approve \/Users\/example\/\.local\/bin\/claude, through proxy\.example\.test/u,
  );
  const json = fixture({
    ["connection.system.confirm"]: adopted,
    ["connection.system.preview"]: preview,
  });
  assert.equal(
    await json.run([
      "--json",
      "setup",
      "--yes",
      "--command-id",
      "command_setup",
    ]),
    0,
  );
  const written = json.out.join("");
  assert.match(
    written,
    /"endpoint":\{"credential":"cli-config","host":"proxy\.example\.test"\}/u,
  );
  assert.doesNotMatch(written, /apiKeyHelper|ANTHROPIC_AUTH_TOKEN/u);
  assert.deepEqual(
    (json.requests as { readonly method: string }[]).map(
      (request) => request.method,
    ),
    ["connection.system.preview", "connection.system.confirm"],
  );
});

void test("setup asks a person and changes nothing on no", async () => {
  const declined = fixture(
    { ["connection.system.preview"]: toCreate },
    { answer: "n", interactive: true },
  );
  assert.equal(
    await declined.run(["setup", "--command-id", "command_setup"]),
    1,
  );
  assert.deepEqual(declined.asked, ["Use them? [y/N] "]);
  assert.equal(declined.requests.length, 1);
  assert.match(declined.errors.join(""), /Cancelled; nothing changed/u);

  const accepted = fixture(
    {
      ["connection.system.confirm"]: confirmed,
      ["connection.system.preview"]: toCreate,
    },
    { answer: "yes", interactive: true },
  );
  assert.equal(
    await accepted.run(["setup", "--command-id", "command_setup"]),
    0,
  );
  assert.equal(accepted.requests.length, 2);
});

void test("setup without a person needs --yes and --json prints both results", async () => {
  const refused = fixture({ ["connection.system.preview"]: toCreate });
  assert.equal(
    await refused.run(["--json", "setup", "--command-id", "command_setup"]),
    64,
  );
  assert.equal(refused.requests.length, 1);
  assert.match(
    refused.out.join("") + refused.errors.join(""),
    /No person can confirm here: preview with '--dry-run', then pipe that preview to '--confirm-stdin', or confirm at once with '--yes'/u,
  );

  const json = fixture({
    ["connection.system.confirm"]: confirmed,
    ["connection.system.preview"]: toCreate,
  });
  assert.equal(
    await json.run([
      "--json",
      "setup",
      "--yes",
      "--command-id",
      "command_setup",
    ]),
    0,
  );
  const printed = JSON.parse(json.out.join("")) as {
    readonly result: {
      readonly result: { readonly preview: { readonly plan: unknown } };
    };
  };
  const { plan } = printed.result.result.preview;
  assert.deepEqual(printed, {
    ok: true,
    result: {
      command: "setup",
      result: {
        preview: {
          ...toCreate,
          items: [
            toCreate.items[0],
            {
              ...toCreate.items[1],
              executable: { ...codexExecutable, pathScope: "node-local" },
            },
          ],
          plan,
        },
        result: confirmed,
      },
    },
  });
  assert.equal(
    (plan as { readonly noProject?: string }).noProject,
    "the working directory is not inside a Git repository",
  );
});

void test("setup with nothing to do confirms nothing", async () => {
  const done = fixture({
    ["connection.system.preview"]: previewOf({
      connection: {
        action: "existing",
        connectionId: "connection_codex",
        maxConcurrentSessions: 4,
        name: "codex",
      },
      executable: {
        action: "existing",
        path: "/Users/example/.local/bin/codex",
      },
    }),
  });
  assert.equal(await done.run(["setup", "--command-id", "command_setup"]), 0);
  assert.equal(done.requests.length, 1);
  assert.match(
    done.out.join(""),
    /use account codex \(4 Sessions\); executable already approved[\s\S]*Already set up\./u,
  );

  const none = fixture({
    ["connection.system.preview"]: previewOf({
      auth: "none",
      reason: "signed-out",
    }),
  });
  assert.equal(await none.run(["setup", "--command-id", "command_setup"]), 66);
  assert.match(none.out.join(""), /codex-cli: skipped, signed out/u);
  assert.match(
    none.errors.join(""),
    /No installed CLI is usable: claude-code its custom endpoint lives in ~\/\.claude\/settings\.json, which Maia's Claude Sessions do not load; .*; codex-cli signed out; sign in with the CLI itself first; run 'codex login'\./u,
  );

  const noneJson = fixture({
    ["connection.system.preview"]: previewOf({
      auth: "none",
      reason: "signed-out",
    }),
  });
  assert.equal(
    await noneJson.run(["--json", "setup", "--command-id", "command_setup"]),
    66,
  );
  assert.equal(noneJson.out.join(""), "");
  assert.deepEqual(JSON.parse(noneJson.errors.join("")), {
    error: {
      code: "resource_not_found",
      message: `No installed CLI is usable: claude-code its custom endpoint lives in ~/.claude/settings.json, which Maia's Claude Sessions do not load; ${gatewayHint}; codex-cli signed out; sign in with the CLI itself first; run 'codex login'.`,
      retryable: false,
    },
    ok: false,
  });
});

void test("setup --dry-run prints the Node's preview, cap included, for --confirm-stdin", async () => {
  const previewed = fixture({ ["connection.system.preview"]: toCreateCapped });
  assert.equal(
    await previewed.run([
      "--json",
      "setup",
      "--dry-run",
      "--max-sessions",
      "6",
      "--command-id",
      "command_setup",
    ]),
    0,
  );
  const printed = previewed.out.join("");
  assert.equal(
    (
      JSON.parse(printed) as {
        readonly result: { readonly result: Record<string, unknown> };
      }
    ).result.result.maxConcurrentSessions,
    6,
  );
  const piping = fixture({ ["connection.system.confirm"]: confirmed });
  const written: string[] = [];
  const io: CliIo = {
    stderr: (text) => {
      written.push(text);
    },
    stdin: () => Effect.succeed(printed),
    stdout: (text) => {
      written.push(text);
    },
  };
  const cli = makeCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection(
          scriptedTransport(
            () => ({ ok: true, result: confirmed }),
            piping.requests,
          ),
        ),
      ),
    ),
  );
  assert.equal(
    await Effect.runPromise(cli(["setup", "--confirm-stdin"], "0.0.0", io)),
    0,
  );
  assert.deepEqual(piping.requests, [
    {
      method: "connection.system.confirm",
      parameters: {
        commandId: "command_setup",
        inputDigest: digest,
        maxConcurrentSessions: 6,
        proof,
      },
    },
  ]);
});

const existingCapped = (cap: number, executable: Record<string, unknown>) =>
  previewOf({
    connection: {
      action: "existing",
      connectionId: "connection_codex",
      maxConcurrentSessions: cap,
      name: "codex",
    },
    executable,
  });
const approved = {
  action: "existing",
  path: "/Users/example/.local/bin/codex",
};

const runCapped = (argv: readonly string[], cap = 2) => {
  const done = fixture({
    ["connection.system.preview"]: existingCapped(cap, approved),
  });
  return done
    .run([...argv, "--command-id", "command_setup"])
    .then((code) => ({ code, out: done.out.join("") }));
};

void test("setup --max-sessions tells how an existing account keeps its cap", async () => {
  const note =
    "existing account codex keeps Sessions<=2, not 4; use 'maia connection capacity set codex --max-sessions 4 --expected-revision <revision>' to change it.";
  const text = await runCapped(["setup", "--max-sessions", "4"]);
  assert.equal(text.code, 0);
  assert.match(text.out, /use account codex \(2 Sessions\)/u);
  assert.ok(text.out.includes(`  note: ${note}\n`));
  assert.ok(text.out.includes("Already set up."));
  const same = await runCapped(["setup", "--max-sessions", "4"], 4);
  assert.equal(same.out.includes("note:"), false);
  const unasked = await runCapped(["setup"]);
  assert.equal(unasked.out.includes("note:"), false);
  const json = await runCapped(["--json", "setup", "--max-sessions", "4"]);
  assert.deepEqual(
    (
      JSON.parse(json.out) as {
        readonly result: {
          readonly result: { readonly preview: { readonly notes: unknown } };
        };
      }
    ).result.result.preview.notes,
    [note],
  );
});

void test("a dry-run preview with notes still confirms through --confirm-stdin", async () => {
  const previewed = fixture({
    ["connection.system.preview"]: existingCapped(2, codexExecutable),
  });
  assert.equal(
    await previewed.run([
      "--json",
      "setup",
      "--dry-run",
      "--max-sessions",
      "4",
      "--command-id",
      "command_setup",
    ]),
    0,
  );
  const printed = previewed.out.join("");
  assert.match(printed, /"notes":\["existing account codex keeps Sessions<=2/u);
  const piping = fixture({ ["connection.system.confirm"]: confirmed });
  const written: string[] = [];
  const io: CliIo = {
    stderr: (text) => {
      written.push(text);
    },
    stdin: () => Effect.succeed(printed),
    stdout: (text) => {
      written.push(text);
    },
  };
  const cli = makeCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection(
          scriptedTransport(
            () => ({ ok: true, result: confirmed }),
            piping.requests,
          ),
        ),
      ),
    ),
  );
  assert.equal(
    await Effect.runPromise(cli(["setup", "--confirm-stdin"], "0.0.0", io)),
    0,
  );
  assert.deepEqual(piping.requests, [
    {
      method: "connection.system.confirm",
      parameters: { commandId: "command_setup", inputDigest: digest, proof },
    },
  ]);
});

void test("setup reports a stale confirmation and bad input", async () => {
  const stale = fixture({ ["connection.system.preview"]: toCreate });
  assert.notEqual(
    await stale.run(["setup", "--yes", "--command-id", "command_setup"]),
    0,
  );
  assert.match(stale.errors.join(""), /Stale\./u);
  const bad = fixture({});
  assert.equal(await bad.run(["setup", "--max-sessions", "65"]), 64);
  assert.equal(bad.requests.length, 0);
});

const newest = {
  checkedAt: at,
  source: "npm-registry",
  version: "0.164.0",
} as const;
const withUpkeep = {
  ...detected,
  executors: [
    { ...detected.executors[0], upkeep: { policy: "notify" } },
    {
      ...detected.executors[1],
      executableApproved: true,
      upkeep: {
        approved: { launchable: "yes", version: "0.160.0" },
        available: newest,
        policy: "notify",
        proposal: { command: "codex update", kind: "update-available" },
      },
    },
  ],
};
const refreshed = {
  executors: [
    { available: newest, executor: "claude-code", refreshed: true },
    { available: newest, executor: "codex-cli", refreshed: true },
  ],
  method: "connection.upkeep.refresh",
};

void test("connection detect --refresh asks the registry first and shows the next step", async () => {
  const run = fixture({
    ["connection.detect"]: withUpkeep,
    ["connection.upkeep.refresh"]: refreshed,
  });
  assert.equal(await run.run(["connection", "detect", "--refresh"]), 0);
  assert.equal(run.errors.join(""), "");
  assert.deepEqual(run.requests, [
    { method: "connection.upkeep.refresh", parameters: {} },
    {
      method: "connection.detect",
      parameters: { includeIntegrations: true, upkeep: true },
    },
    { method: "connection.list", parameters: { limit: 100 } },
  ]);
  const shown = run.out.join("");
  assert.match(
    shown,
    /newest version: 0\.164\.0 on the npm registry, a proxy for the vendor's own channel \(checked 2026-10-02T10:00:00\.000Z\); update policy: notify/u,
  );
  assert.match(shown, /approved build: 0\.160\.0 launches/u);
  assert.match(
    shown,
    /next: a newer version is out; update with 'codex update' \(Maia never runs the vendor's updater\)/u,
  );
  assert.match(
    shown,
    /newest version: not checked; run 'maia connection detect --refresh'; update policy: notify/u,
  );
  const plain = fixture({ ["connection.detect"]: withUpkeep });
  assert.equal(await plain.run(["connection", "detect"]), 0);
  assert.deepEqual(plain.requests, [
    {
      method: "connection.detect",
      parameters: { includeIntegrations: true, upkeep: true },
    },
    { method: "connection.list", parameters: { limit: 100 } },
  ]);
});

void test("connection detect --refresh names a CLI the registry did not answer for", async () => {
  const run = fixture({
    ["connection.detect"]: withUpkeep,
    ["connection.upkeep.refresh"]: {
      ...refreshed,
      executors: [
        { available: newest, executor: "claude-code", refreshed: false },
        refreshed.executors[1],
      ],
    },
  });
  assert.equal(await run.run(["connection", "detect", "--refresh"]), 0);
  assert.equal(
    run.errors.join(""),
    "Could not check for a newer claude-code version; showing the last answer.\n",
  );
  assert.match(run.out.join(""), /codex-cli 0\.160\.0/u);
});

void test("connection detect --refresh still detects when the registry check fails", async () => {
  const run = fixture({ ["connection.detect"]: withUpkeep });
  assert.equal(await run.run(["connection", "detect", "--refresh"]), 0);
  assert.match(
    run.errors.join(""),
    /Could not check for newer versions; showing the last answer\./u,
  );
  assert.match(run.out.join(""), /codex-cli 0\.160\.0/u);
});

const policyPreview = (
  current: "notify" | "off",
  policy: "notify" | "off",
) => ({
  actorId: "actor_local_user",
  authorizationRevision: 3,
  commandId: "command_policy",
  current,
  executor: "codex-cli",
  expiresAt: "2026-10-02T10:01:00.000Z",
  inputDigest: digest,
  issuedAt: at,
  method: "connection.upkeep.preview",
  policy,
  policyRevision: 0,
  proof,
});
const policySet = {
  actorId: "actor_local_user",
  commandId: "command_policy",
  delivery: "new",
  executor: "codex-cli",
  inputDigest: digest,
  method: "connection.upkeep.confirm",
  policy: "off",
  policyRevision: 1,
  receipt: receipt("connection.upkeep.confirm", {
    id: "codex",
    type: "integration-authorization",
  }),
};
const setOff = [
  "connection",
  "update-policy",
  "set",
  "codex-cli",
  "off",
  "--command-id",
  "command_policy",
];

void test("update-policy set --yes previews, then confirms the exact preview", async () => {
  const run = fixture({
    ["connection.upkeep.confirm"]: policySet,
    ["connection.upkeep.preview"]: policyPreview("notify", "off"),
  });
  assert.equal(await run.run([...setOff, "--yes"]), 0);
  assert.deepEqual(run.requests, [
    {
      method: "connection.upkeep.preview",
      parameters: {
        commandId: "command_policy",
        executor: "codex-cli",
        policy: "off",
      },
    },
    {
      method: "connection.upkeep.confirm",
      parameters: {
        commandId: "command_policy",
        executor: "codex-cli",
        inputDigest: digest,
        policy: "off",
        proof,
      },
    },
  ]);
  const shown = run.out.join("");
  assert.match(
    shown,
    /codex-cli: update policy notify -> off\. Maia stops proposing updates/u,
  );
  assert.match(shown, /codex-cli: update policy off \(receipt receipt_01\)/u);
});

void test("update-policy set --confirm-stdin confirms a piped --dry-run preview once, without previewing again", async () => {
  const dry = fixture({
    ["connection.upkeep.preview"]: policyPreview("notify", "off"),
  });
  assert.equal(await dry.run(["--json", ...setOff, "--dry-run"]), 0);
  const piping = fixture(
    {
      ["connection.upkeep.confirm"]: policySet,
      ["connection.upkeep.preview"]: policyPreview("notify", "off"),
    },
    { stdin: dry.out.join("") },
  );
  assert.equal(
    await piping.run([
      "--json",
      "connection",
      "update-policy",
      "set",
      "--confirm-stdin",
    ]),
    0,
  );
  assert.deepEqual(piping.requests, [
    {
      method: "connection.upkeep.confirm",
      parameters: {
        commandId: "command_policy",
        executor: "codex-cli",
        inputDigest: digest,
        policy: "off",
        proof,
      },
    },
  ]);
  assert.equal(
    JSON.parse(piping.out.join("")).result.command,
    "connection.update-policy.set",
  );
});

void test("update-policy set asks a person, and a policy already held changes nothing", async () => {
  const declined = fixture(
    { ["connection.upkeep.preview"]: policyPreview("notify", "off") },
    { answer: "n", interactive: true },
  );
  assert.equal(await declined.run(setOff), 1);
  assert.deepEqual(declined.asked, ["Change it? [y/N] "]);
  assert.equal(declined.requests.length, 1);
  const nobody = fixture({
    ["connection.upkeep.preview"]: policyPreview("notify", "off"),
  });
  assert.equal(await nobody.run(setOff), 64);
  assert.deepEqual(nobody.requests, [
    {
      method: "connection.upkeep.preview",
      parameters: {
        commandId: "command_policy",
        executor: "codex-cli",
        policy: "off",
      },
    },
  ]);
  assert.match(
    nobody.errors.join(""),
    /preview with '--dry-run', then pipe that preview to '--confirm-stdin', or confirm at once with '--yes'/u,
  );
  const held = fixture({
    ["connection.upkeep.preview"]: policyPreview("off", "off"),
  });
  assert.equal(await held.run([...setOff, "--yes"]), 0);
  assert.equal(held.requests.length, 1);
  assert.match(
    held.out.join(""),
    /update policy is already off; nothing changed\./u,
  );
});

void test("update-policy set --dry-run only previews, and bad input sends nothing", async () => {
  const dry = fixture({
    ["connection.upkeep.preview"]: policyPreview("notify", "off"),
  });
  assert.equal(await dry.run([...setOff, "--dry-run"]), 0);
  assert.equal(dry.requests.length, 1);
  assert.match(
    dry.out.join(""),
    /Confirm with: maia --json connection update-policy set/u,
  );
  const refused = await Promise.all(
    [
      ["connection", "update-policy", "set", "codex-cli", "always", "--yes"],
      ["connection", "update-policy", "set", "codex", "off", "--yes"],
      ["connection", "update-policy", "set", "codex-cli", "--yes"],
    ].map(async (argv) => {
      const bad = fixture({});
      return [await bad.run(argv), bad.requests.length];
    }),
  );
  assert.deepEqual(refused, [
    [64, 0],
    [64, 0],
    [64, 0],
  ]);
});

const installPlan = {
  command:
    "npm install --global --prefix /Users/example/.local --registry https://registry.npmjs.org --no-audit --no-fund @openai/codex@0.160.0",
  package: "@openai/codex",
  prefix: "/Users/example/.local",
  publishedAt: "2026-09-20T10:00:00.000Z",
  version: "0.160.0",
};
const installPreview = {
  actorId: "actor_local_user",
  commandId: "command_install",
  executor: "codex-cli",
  expiresAt: "2026-10-02T10:01:00.000Z",
  inputDigest: digest,
  issuedAt: at,
  method: "harness.install.preview",
  plan: installPlan,
  proof,
  state: "ready",
};
const installed = {
  actorId: "actor_local_user",
  approval: receipt("integration.apply.codex", {
    id: "codex",
    type: "integration-authorization",
  }),
  commandId: "command_install",
  delivery: "new",
  executor: "codex-cli",
  inputDigest: digest,
  installed: { binary: "/Users/example/.local/bin/codex", version: "0.160.0" },
  method: "harness.install.confirm",
  receipt: receipt("harness.install.confirm", {
    id: "codex-cli",
    type: "harness",
  }),
};
const install = [
  "connection",
  "install",
  "codex-cli",
  "--command-id",
  "command_install",
];
const installConfirm = {
  method: "harness.install.confirm",
  parameters: {
    commandId: "command_install",
    executor: "codex-cli",
    inputDigest: digest,
    proof,
  },
};

void test("connection install --yes shows the npm plan, then confirms the exact preview", async () => {
  const run = fixture({
    ["harness.install.confirm"]: installed,
    ["harness.install.preview"]: installPreview,
  });
  assert.equal(await run.run([...install, "--yes"]), 0);
  assert.deepEqual(run.requests, [
    {
      method: "harness.install.preview",
      parameters: { commandId: "command_install", executor: "codex-cli" },
    },
    installConfirm,
  ]);
  const shown = run.out.join("");
  assert.match(
    shown,
    /codex-cli: install 0\.160\.0, released 2026-09-20, into \/Users\/example\/\.local\n {2}npm install --global/u,
  );
  assert.match(
    shown,
    /codex-cli: 0\.160\.0 at \/Users\/example\/\.local\/bin\/codex, approved \(receipt receipt_01\)/u,
  );
});

void test("connection install --confirm-stdin confirms a piped --dry-run plan without planning again", async () => {
  const dry = fixture({ ["harness.install.preview"]: installPreview });
  assert.equal(await dry.run(["--json", ...install, "--dry-run"]), 0);
  const piping = fixture(
    { ["harness.install.confirm"]: installed },
    { stdin: dry.out.join("") },
  );
  assert.equal(
    await piping.run(["--json", "connection", "install", "--confirm-stdin"]),
    0,
  );
  assert.deepEqual(piping.requests, [installConfirm]);
  const declined = fixture(
    { ["harness.install.preview"]: installPreview },
    { answer: "n", interactive: true },
  );
  assert.equal(await declined.run(install), 1);
  assert.deepEqual(declined.asked, ["Go ahead? [y/N] "]);
  assert.equal(declined.requests.length, 1);
});

void test("connection update confirms the exact preview as an update, with --yes or piped", async () => {
  const update = ["connection", "update", "codex-cli"];
  const answers = {
    ["harness.update.confirm"]: {
      ...installed,
      commandId: "command_update",
      method: "harness.update.confirm",
      receipt: receipt("harness.update.confirm", {
        id: "codex-cli",
        type: "harness",
      }),
    },
    ["harness.update.preview"]: {
      ...installPreview,
      commandId: "command_update",
      method: "harness.update.preview",
    },
  };
  const confirm = {
    method: "harness.update.confirm",
    parameters: { ...installConfirm.parameters, commandId: "command_update" },
  };
  const yes = fixture(answers);
  assert.equal(
    await yes.run([...update, "--command-id", "command_update", "--yes"]),
    0,
  );
  assert.deepEqual(yes.requests, [
    {
      method: "harness.update.preview",
      parameters: { commandId: "command_update", executor: "codex-cli" },
    },
    confirm,
  ]);
  const dry = fixture(answers);
  assert.equal(
    await dry.run([
      "--json",
      ...update,
      "--command-id",
      "command_update",
      "--dry-run",
    ]),
    0,
  );
  const piped = fixture(answers, { stdin: dry.out.join("") });
  assert.equal(
    await piped.run(["--json", "connection", "update", "--confirm-stdin"]),
    0,
  );
  assert.deepEqual(piped.requests, [confirm]);
});

const blockedUpdate = (reason: string, hint?: string) =>
  fixture({
    ["harness.update.preview"]: {
      actorId: "actor_local_user",
      commandId: "command_update",
      executor: "claude-code",
      ...(hint === undefined ? {} : { hint }),
      method: "harness.update.preview",
      reason,
      state: "blocked",
    },
  });

void test("connection update says why nothing changed, and bad input sends nothing", async () => {
  const update = [
    "connection",
    "update",
    "claude-code",
    "--command-id",
    "command_update",
    "--yes",
  ];
  const current = blockedUpdate("no-eligible-version");
  assert.equal(await current.run(update), 0);
  assert.match(current.out.join(""), /at least 7 days old; nothing changed/u);
  const elsewhere = blockedUpdate("installed-another-way", "claude update");
  assert.equal(await elsewhere.run(update), 1);
  assert.equal(elsewhere.requests.length, 1);
  assert.match(
    elsewhere.out.join(""),
    /claude-code was installed another way; update it the same way\.\n {2}claude update\n/u,
  );
  const refused = await Promise.all(
    [
      ["connection", "install", "codex", "--yes"],
      ["connection", "install", "--yes"],
      ["connection", "update", "codex-cli", "--yes", "--dry-run"],
    ].map(async (argv) => {
      const bad = fixture({});
      return [await bad.run(argv), bad.requests.length];
    }),
  );
  assert.deepEqual(refused, [
    [64, 0],
    [64, 0],
    [64, 0],
  ]);
});
