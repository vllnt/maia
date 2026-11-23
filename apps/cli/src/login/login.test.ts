import assert from "node:assert/strict";
import test from "node:test";

import type { MaiaAgentProvider } from "@maiaos/agent";
import type { Connection } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import type { CliIo } from "../index.js";
import { makeTestCli } from "../testing/cli.js";
import {
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

const nil = JSON.parse("null") as null;
const at = "2026-10-01T10:00:00.000Z";
const account = (overrides: Partial<Connection> = {}): Connection => ({
  configRoot: { kind: "maia-managed", path: "/private/maia/accounts/c1" },
  connectionId: "connection_c1",
  createdAt: at,
  executor: "codex-cli",
  limitedUntil: nil,
  maxConcurrentSessions: 2,
  name: "codex-1",
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: at,
  ...overrides,
});

type Call = { readonly input: unknown; readonly method: string };

const PROVIDERS: readonly MaiaAgentProvider[] = [
  { authTypes: ["oauth", "api_key"], id: "anthropic", name: "Anthropic" },
  {
    authTypes: ["api_key"],
    id: "vercel-ai-gateway",
    name: "Vercel AI Gateway",
    stored: "api_key",
  },
  { authTypes: ["oauth", "api_key"], id: "xai", name: "xAI", stored: "oauth" },
];

const receipt = (
  method: string,
  commandId: string,
  connection: Connection,
) => ({
  actorId: "actor_local_user",
  aggregateRevision: connection.revision,
  commandId,
  createdAt: at,
  eventCursor: "1",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: connection.connectionId, type: "connection" },
  updatedAt: at,
});

type ConnectionRequest = {
  readonly method: string;
  readonly parameters: {
    readonly apiKeyEnv?: string;
    readonly baseUrl?: string;
    readonly commandId: string;
    readonly connectionId: string;
    readonly executor: Connection["executor"];
    readonly expectedRevision: string;
    readonly name: string;
  };
};

const SHORT_METHODS: ReadonlyMap<string, string> = new Map([
  ["connection.create", "create"],
  ["connection.list", "list"],
  ["connection.login.start", "signin"],
  ["connection.usage.show", "usage"],
]);

const keyCustody = (apiKeyEnvironment: string | undefined, kept: boolean) => {
  if (apiKeyEnvironment !== undefined) return "referenced";
  return kept ? "kept" : "stored";
};

/** A Node that keeps the worker accounts and answers the connection operations. */
const accountsNode = (
  accounts: Connection[],
  calls: Call[],
  nodeDown: boolean,
) => {
  const answer = ({ method, parameters }: ConnectionRequest): unknown => {
    if (method === "connection.list") return { items: [...accounts], method };
    if (method === "connection.gateway.create") {
      const created = account({
        connectionId: "connection_gateway",
        executor: "gateway",
        gateway: {
          baseUrl: parameters.baseUrl ?? "",
          ...(parameters.apiKeyEnv === undefined
            ? {}
            : { keyEnv: parameters.apiKeyEnv }),
        },
        name: parameters.name,
      });
      const kept = parameters.name === "gw-kept";
      return {
        commandId: parameters.commandId,
        connection: created,
        delivery: kept ? "duplicate" : "new",
        keyCustody: keyCustody(parameters.apiKeyEnv, kept),
        method,
        receipt: receipt(method, parameters.commandId, created),
      };
    }
    if (method === "connection.create") {
      const created = account({
        connectionId: `connection_${parameters.name.replaceAll("-", "")}`,
        executor: parameters.executor,
        name: parameters.name,
      });
      accounts.push(created);
      return {
        commandId: parameters.commandId,
        connection: created,
        delivery: "new",
        method,
        receipt: receipt(method, parameters.commandId, created),
      };
    }
    const stored = accounts.find(
      (item) => item.connectionId === parameters.connectionId,
    );
    if (method === "connection.usage.show")
      return {
        connection: account({
          ...stored,
          usage: {
            checkedAt: at,
            windows: [{ id: "primary", kind: "weekly", usedPercent: 4 }],
          },
        }),
        method,
      };
    const signedIn = account({
      ...stored,
      revision: String(BigInt(parameters.expectedRevision) + 1n),
    });
    return {
      commandId: parameters.commandId,
      connection: signedIn,
      delivery: "new",
      expectedRevision: parameters.expectedRevision,
      login: {
        expiresAt: at,
        loginId: "login_1",
        userCode: "ABCD-EFGH",
        verificationUrl: "https://auth.openai.com/codex/device",
      },
      method,
      receipt: receipt(method, parameters.commandId, signedIn),
    };
  };
  return scriptedTransport((payload) => {
    const request = payload as ConnectionRequest;
    calls.push({
      input: request.parameters,
      method: SHORT_METHODS.get(request.method) ?? request.method,
    });
    if (request.parameters.name === "gw-fails")
      return {
        error: {
          code: "storage_failed",
          message: "The gateway API key could not be stored.",
          retryable: false,
        },
        ok: false,
      };
    return nodeDown
      ? {
          error: {
            code: "node_unavailable",
            message: "Maia Node is not running.",
            retryable: true,
          },
          ok: false,
        }
      : { ok: true, result: answer(request) };
  });
};

const harness = (
  existing: readonly Connection[],
  options: {
    readonly answers?: string[];
    readonly interactive?: boolean;
    readonly loginFailure?: Error;
    readonly nodeDown?: boolean;
  } = {},
) => {
  const calls: Call[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const answers = [...(options.answers ?? [])];
  const io: CliIo = {
    interactive: options.interactive ?? true,
    prompt: (question, promptOptions) =>
      Effect.sync(() => {
        calls.push({ input: question, method: "prompt" });
        if (promptOptions?.secret === true)
          calls.push({ input: question, method: "secret" });
        return answers.shift();
      }),
    stderr: (text) => stderr.push(text),
    stdin: () => Effect.succeed("sk-stdin"),
    stdout: (text) => stdout.push(text),
  };
  const node = accountsNode([...existing], calls, options.nodeDown === true);
  const dependencies = scriptedDependencies(
    scriptedConnector(scriptedConnection(node)),
    {
      agentProviders: {
        list: () => Effect.succeed(PROVIDERS),
        login: (input) =>
          options.loginFailure === undefined
            ? Effect.tryPromise({
                catch: (error) => error,
                try: () =>
                  input.interaction.ask({ message: "API key:", secret: true }),
              }).pipe(
                Effect.map((key) => {
                  calls.push({
                    input: [input.providerId, input.authType, key],
                    method: "agent-login",
                  });
                }),
              )
            : Effect.fail(options.loginFailure),
      },
      runVendorLogin: (connection, login) =>
        Effect.sync(() => {
          calls.push({
            input: [connection.name, login],
            method: "vendor-login",
          });
          return 0;
        }),
    },
  );
  const run = (argv: readonly string[]) =>
    makeTestCli(dependencies)(argv, "0.0.0", io);
  const methods = () =>
    calls
      .filter((call) => call.method !== "prompt" && call.method !== "secret")
      .map((call) => call.method);
  return { calls, methods, run, stderr, stdout };
};

void test("login codex at a terminal names, creates and signs in the account", async () => {
  const session = harness([account({ name: "codex-1" })]);
  assert.equal(await session.run(["login", "codex"]), 0);
  assert.deepEqual(session.methods(), [
    "list",
    "list",
    "create",
    "vendor-login",
    "usage",
  ]);
  assert.deepEqual(
    session.calls.find((call) => call.method === "vendor-login")?.input,
    ["codex-2", { deviceCode: false }],
  );
  assert.match(
    session.stdout.join(""),
    /Signed in: \S+ codex-2 [^\n]*\n {2}week 4%/u,
  );
});

void test("login with an existing name signs that account in again", async () => {
  const session = harness([account({ name: "codex-1" })]);
  assert.equal(await session.run(["login", "codex", "--name=codex-1"]), 0);
  assert.deepEqual(session.methods(), ["list", "vendor-login", "usage"]);
});

void test("an agent or --json gets a device code from the Node instead", async () => {
  const nameless = harness([], { interactive: false });
  assert.equal(await nameless.run(["--json", "login", "codex"]), 64);
  assert.match(nameless.stderr.join(""), /Pass --name/u);
  assert.deepEqual(nameless.methods(), []);
  const session = harness([], { interactive: false });
  assert.equal(
    await session.run(["--json", "login", "codex", "--name", "codex-1"]),
    0,
  );
  assert.deepEqual(session.methods(), ["list", "create", "signin"]);
  const signin = session.calls.find((call) => call.method === "signin")
    ?.input as Record<string, unknown>;
  assert.equal(signin.flow, "device-code");
  const printed = JSON.parse(session.stdout.join(""));
  assert.equal(printed.result.command, "connection.login.start");
  assert.equal(printed.result.result.login.userCode, "ABCD-EFGH");
  const claude = harness([], { interactive: false });
  assert.notEqual(
    await claude.run(["--json", "login", "claude", "--name", "claude-1"]),
    0,
  );
  assert.match(claude.stderr.join(""), /signs in from a terminal/u);
});

void test("login refuses another vendor's account and the normal vendor login", async () => {
  const wrong = harness([account({ name: "claude-1" })]);
  assert.notEqual(
    await wrong.run(["login", "claude", "--name", "claude-1"]),
    0,
  );
  assert.ok(!wrong.methods().includes("vendor-login"));
  const system = harness([
    account({ configRoot: { kind: "system-default" }, name: "codex-default" }),
  ]);
  assert.notEqual(
    await system.run(["login", "codex", "--name", "codex-default"]),
    0,
  );
  assert.ok(!system.methods().includes("vendor-login"));
  assert.notEqual(await system.run(["login", "gemini"]), 0);
});

void test("without a terminal, plain login lists accounts and agent providers", async () => {
  const session = harness([account()], { interactive: false });
  assert.equal(await session.run(["--json", "login"]), 0);
  const printed = (
    JSON.parse(session.stdout.join("")) as {
      readonly result: {
        readonly accounts: readonly { readonly name: string }[];
        readonly agentProviders: readonly MaiaAgentProvider[];
        readonly availableProviders: readonly string[];
        readonly command: string;
      };
    }
  ).result;
  assert.equal(printed.command, "login.list");
  assert.deepEqual(
    printed.accounts.map((item) => item.name),
    ["codex-1"],
  );
  assert.equal(JSON.stringify(printed.accounts).includes("/private/"), false);
  assert.deepEqual(
    printed.agentProviders.map((item) => item.id),
    ["vercel-ai-gateway", "xai"],
  );
  assert.deepEqual(printed.availableProviders, ["anthropic"]);
  const text = harness([], { interactive: false });
  assert.equal(await text.run(["login"]), 0);
  assert.match(text.stdout.join(""), /Worker accounts: none yet\./u);
  assert.match(
    text.stdout.join(""),
    /Vercel AI Gateway \(vercel-ai-gateway\) {2}API key {2}signed in with API key/u,
  );
  assert.match(text.stdout.join(""), /Other model providers: anthropic/u);
});

void test("a model provider signs in at a terminal or with a key on stdin", async () => {
  const agent = harness([], { interactive: false });
  assert.notEqual(await agent.run(["--json", "login", "anthropic"]), 0);
  assert.match(agent.stderr.join(""), /Anthropic signs in at a terminal/u);
  assert.ok(!agent.methods().includes("agent-login"));
  const terminal = harness([], { answers: ["2", "sk-test"] });
  assert.equal(await terminal.run(["login", "anthropic"]), 0);
  assert.deepEqual(
    terminal.calls.find((call) => call.method === "agent-login")?.input,
    ["anthropic", "api_key", "sk-test"],
  );
  assert.ok(terminal.calls.some((call) => call.method === "secret"));
  assert.equal(
    terminal.stdout.join(""),
    "anthropic stored in Maia auth.json\n",
  );
});

void test("the login menu adds accounts from the keyboard until quit", async () => {
  const session = harness([], { answers: ["1", "", "1", "codex-work", "q"] });
  assert.equal(await session.run(["login"]), 0);
  const created = session.calls
    .filter((call) => call.method === "create")
    .map((call) => (call.input as { readonly name: string }).name);
  assert.deepEqual(created, ["codex-1", "codex-work"]);
  const prompts = session.calls
    .filter((call) => call.method === "prompt")
    .map((call) => call.input);
  assert.deepEqual(prompts, [
    "> ",
    "Name [codex-1]: ",
    "> ",
    "Name [codex-2]: ",
    "> ",
  ]);
  assert.match(session.stderr.join(""), /Worker accounts: none yet\./u);
  assert.match(session.stderr.join(""), /1\) Add a Codex account/u);
  assert.equal(session.stdout.join(""), "");
});

void test("the login menu signs the Maia agent in to a model provider", async () => {
  const session = harness([], { answers: ["4", "1", "2", "sk-test", "q"] });
  assert.equal(await session.run(["login"]), 0);
  assert.deepEqual(
    session.calls.find((call) => call.method === "agent-login")?.input,
    ["anthropic", "api_key", "sk-test"],
  );
  const prompts = session.calls
    .filter((call) => call.method === "prompt")
    .map((call) => call.input);
  assert.deepEqual(prompts, [
    "> ",
    "Provider (number or id): ",
    "Sign Anthropic in with: ",
    "API key: ",
    "> ",
  ]);
  const shown = session.stderr.join("");
  assert.match(shown, /4\) Sign the Maia agent in to a model provider/u);
  assert.match(
    shown,
    /1\) Anthropic \(anthropic\) {2}subscription or API key/u,
  );
  assert.match(shown, /The Maia agent is signed in to Anthropic\./u);
  assert.equal(session.stdout.join(""), "");
});

void test("Ctrl-C or an unknown choice cancels a step instead of answering it", async () => {
  const name = harness([], { answers: ["1"] });
  assert.equal(await name.run(["login"]), 0);
  assert.ok(!name.methods().includes("create"));
  assert.match(name.stderr.join(""), /Sign-in cancelled\./u);
  const choice = harness([], { answers: ["zzz"] });
  assert.notEqual(await choice.run(["login", "anthropic"]), 0);
  assert.match(choice.stderr.join(""), /Choose a number from 1 to 2\./u);
  assert.ok(!choice.methods().includes("agent-login"));
  const key = harness([], { answers: ["2"] });
  assert.notEqual(await key.run(["login", "anthropic"]), 0);
  assert.match(key.stderr.join(""), /Sign-in cancelled\./u);
});

void test("a key on stdin never replaces a subscription", async () => {
  const session = harness([], { interactive: false });
  assert.equal(
    await session.run(["--json", "login", "xai", "--api-key-stdin"]),
    64,
  );
  assert.match(
    session.stderr.join(""),
    /xAI is signed in with a subscription/u,
  );
  assert.ok(!session.methods().includes("agent-login"));
  const key = harness([], { interactive: false });
  assert.equal(
    await key.run(["--json", "login", "vercel-ai-gateway", "--api-key-stdin"]),
    0,
  );
  assert.deepEqual(
    key.calls.find((call) => call.method === "agent-login")?.input,
    ["vercel-ai-gateway", "api_key", "sk-stdin"],
  );
});

void test("login reads the target after options and refuses a profile for providers", async () => {
  const session = harness([]);
  assert.equal(await session.run(["login", "--name", "codex-9", "codex"]), 0);
  const created = session.calls.find((call) => call.method === "create")
    ?.input as undefined | { readonly name: string };
  assert.equal(created?.name, "codex-9");
  const profile = harness([]);
  assert.equal(
    await profile.run(["--profile", "dev", "login", "anthropic"]),
    64,
  );
  assert.match(profile.stderr.join(""), /run without --profile/u);
});

void test("a provider's raw failure never reaches the output", async () => {
  const session = harness([], {
    answers: ["2"],
    loginFailure: new Error('refresh failed: {"access":"sk-secret"}'),
  });
  assert.notEqual(await session.run(["login", "anthropic"]), 0);
  const output = session.stderr.join("") + session.stdout.join("");
  assert.match(output, /The Anthropic sign-in did not complete\./u);
  assert.equal(output.includes("sk-secret"), false);
});

void test("the menu signs model providers in while the Node is down", async () => {
  const session = harness([], {
    answers: ["4", "vercel-ai-gateway", "vck-test", "q"],
    nodeDown: true,
  });
  assert.equal(await session.run(["login"]), 0);
  assert.match(
    session.stderr.join(""),
    /Worker accounts are unavailable: Maia Node is not running\./u,
  );
  assert.equal(session.stderr.join("").includes("none yet"), false);
  assert.deepEqual(
    session.calls.find((call) => call.method === "agent-login")?.input,
    ["vercel-ai-gateway", "api_key", "vck-test"],
  );
});

void test("login gateway stores the gateway with the key from stdin and never prints the key", async () => {
  const session = harness([], { interactive: false });
  assert.equal(
    await session.run([
      "--json",
      "login",
      "gateway",
      "--name",
      "vercel",
      "--base-url",
      "https://ai-gateway.vercel.sh",
      "--api-key-stdin",
    ]),
    0,
  );
  assert.deepEqual(session.methods(), ["connection.gateway.create"]);
  assert.deepEqual(
    { ...(session.calls[0]?.input as Record<string, unknown>), commandId: "" },
    {
      apiKey: "sk-stdin",
      baseUrl: "https://ai-gateway.vercel.sh",
      commandId: "",
      name: "vercel",
    },
  );
  const printed = JSON.parse(session.stdout.join("")) as {
    readonly result: {
      readonly command: string;
      readonly result: { readonly connection: Connection };
    };
  };
  assert.equal(printed.result.command, "connection.gateway.create");
  assert.deepEqual(printed.result.result.connection.gateway, {
    baseUrl: "https://ai-gateway.vercel.sh",
  });
  const output = session.stdout.join("") + session.stderr.join("");
  assert.equal(output.includes("sk-stdin"), false);
  assert.equal(output.includes("/private/"), false);
});

void test("login gateway refuses a key outside stdin and hostile URLs before the Node", async () => {
  const attempts = [
    ["--base-url", "https://ai-gateway.vercel.sh"],
    ["--base-url", "http://gateway.example.com", "--api-key-stdin"],
    ["--base-url", "https://user:pass@gateway.example.com", "--api-key-stdin"],
    ["--base-url", "https://gateway.example.com/?key=x", "--api-key-stdin"],
    ["--base-url", "file:///etc/passwd", "--api-key-stdin"],
    ["--base-url", "https://openrouter.ai/api/v1", "--api-key-stdin"],
  ];
  const results = await Promise.all(
    attempts.map(async (options) => {
      const session = harness([], { interactive: false });
      const status = await session.run([
        "--json",
        "login",
        "gateway",
        "--name",
        "gw",
        ...options,
      ]);
      return { session, status };
    }),
  );
  results.forEach(({ session, status }) => {
    assert.notEqual(status, 0);
    assert.deepEqual(session.methods(), []);
    assert.equal(session.stderr.join("").includes("sk-stdin"), false);
  });
  assert.match(results[1]?.session.stderr.join("") ?? "", /--base-url/u);
});

const environmentLoginArgv = (...options: readonly string[]) => [
  "login",
  "gateway",
  "--name",
  "gw",
  "--base-url",
  "https://gateway.example.com",
  ...options,
];

void test("login gateway with --api-key-env sends the variable name, never reads or sends a key, and shows the reference", async () => {
  const json = harness([], { interactive: false });
  assert.equal(
    await json.run([
      "--json",
      ...environmentLoginArgv("--api-key-env", "MAIA_GATEWAY_API_KEY"),
    ]),
    0,
  );
  assert.deepEqual(json.methods(), ["connection.gateway.create"]);
  assert.deepEqual(
    { ...(json.calls[0]?.input as Record<string, unknown>), commandId: "" },
    {
      apiKeyEnv: "MAIA_GATEWAY_API_KEY",
      baseUrl: "https://gateway.example.com",
      commandId: "",
      name: "gw",
    },
  );
  const human = harness([], { interactive: false });
  assert.equal(
    await human.run(
      environmentLoginArgv("--api-key-env", "MAIA_GATEWAY_API_KEY_DOGFOOD"),
    ),
    0,
  );
  assert.match(
    human.stdout.join(""),
    /gateway=https:\/\/gateway\.example\.com key=env:MAIA_GATEWAY_API_KEY_DOGFOOD/u,
  );
  assert.equal(
    (json.stdout.join("") + human.stdout.join("")).includes("sk-stdin"),
    false,
  );
});

void test("login gateway refuses both key sources, none, and a variable outside the reserved names before the Node", async () => {
  const attempts = [
    ["--api-key-stdin", "--api-key-env", "MAIA_GATEWAY_API_KEY"],
    [],
    ["--api-key-env", "PATH"],
    ["--api-key-env", "maia_gateway_api_key"],
    ["--api-key-env", "MAIA_GATEWAY_API_KEY_"],
  ];
  const results = await Promise.all(
    attempts.map(async (options) => {
      const session = harness([], { interactive: false });
      const status = await session.run(environmentLoginArgv(...options));
      return { session, status };
    }),
  );
  results.forEach(({ session, status }) => {
    assert.notEqual(status, 0);
    assert.deepEqual(session.methods(), []);
  });
  assert.match(
    results[0]?.session.stderr.join("") ?? "",
    /'--api-key-stdin' or '--api-key-env', not both/u,
  );
  assert.match(
    results[2]?.session.stderr.join("") ?? "",
    /MAIA_GATEWAY_API_KEY_<SUFFIX>/u,
  );
});

const gatewayLoginArgv = (name: string) => [
  "login",
  "gateway",
  "--name",
  name,
  "--base-url",
  "https://gateway.example.com",
  "--api-key-stdin",
  "--command-id",
  "command_gateway_retry",
];

void test("login gateway names its command id when the key failed to store, and says when it kept a key", async () => {
  const failed = harness([], { interactive: false });
  assert.notEqual(await failed.run(gatewayLoginArgv("gw-fails")), 0);
  assert.match(failed.stderr.join(""), /--command-id command_gateway_retry/u);
  assert.equal(failed.stderr.join("").includes("sk-stdin"), false);
  const down = harness([], { interactive: false, nodeDown: true });
  assert.notEqual(await down.run(gatewayLoginArgv("gw")), 0);
  assert.doesNotMatch(down.stderr.join(""), /--command-id/u);
  const retried = harness([], { interactive: false });
  assert.equal(await retried.run(gatewayLoginArgv("gw")), 0);
  assert.equal(
    (retried.calls[0]?.input as Record<string, unknown>).commandId,
    "command_gateway_retry",
  );
  assert.doesNotMatch(retried.stderr.join(""), /keeps that key/u);
  const kept = harness([], { interactive: false });
  assert.equal(await kept.run(gatewayLoginArgv("gw-kept")), 0);
  assert.match(kept.stderr.join(""), /keeps that key/u);
});
