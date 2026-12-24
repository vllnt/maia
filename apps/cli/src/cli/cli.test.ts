import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createLocalNodeClient } from "@maiaos/sdk";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";

import { makeCliDependencies } from "../cli/index.js";
import {
  parseArguments,
  readDuration,
  reportError,
} from "../command-line/index.js";
import { createHelpTree, createTreeDigest } from "../command-tree/index.js";
import { type CliIo, makeCli } from "../index.js";
import {
  makeTestCli,
  runTestCli,
  runtimeRootHome,
  testEnvironment,
} from "../testing/cli.js";
import { CLI_NODE_OPERATION_INVENTORY } from "../testing/node-operation-registry.js";
import {
  absentNodeConnector,
  exactReference,
  NO_REMOTE_NODES,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

import { startAmbientNode } from "./testing/ambient-node.js";

const CLI_BIN_PATH = fileURLToPath(
  new URL("../../dist/bin/maia.mjs", import.meta.url),
);
// The published root re-exports the composition scope; read its declaration chain.
const CLI_INDEX_DECLARATION_PATHS = [
  "../../dist/index.d.ts",
  "../../dist/cli/index.d.ts",
  "../../dist/cli/cli.d.ts",
].map((path) => fileURLToPath(new URL(path, import.meta.url)));
const CLI_INDEX_MODULE_URL = new URL("../../dist/index.js", import.meta.url);
/** Above the tree help budget of `command-tree/help.test.ts` (129 KiB). */
const PROCESS_MAX_BUFFER_BYTES = 160 * 1024;
const PROCESS_TIMEOUT_MS = 5000;

const createIo = () => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  const io: CliIo = {
    stderr(text) {
      stderr.push(text);
    },
    stdout(text) {
      stdout.push(text);
    },
  };

  return { io, stderr, stdout };
};

void test("prints truthful human help when no command is provided", async () => {
  const capture = createIo();

  assert.equal(await runTestCli([], "0.0.0", capture.io), 0);
  assert.match(
    capture.stdout.join(""),
    /status\s+Show whether the Node is ready/u,
  );
  assert.match(
    capture.stdout.join(""),
    /'maia help --json' describes every command/u,
  );
  assert.deepEqual(capture.stderr, []);
});

void test("prints stable JSON help and version results", async () => {
  const helpCapture = createIo();
  const versionCapture = createIo();

  assert.equal(
    await runTestCli(["help", "--json"], "0.0.0", helpCapture.io),
    0,
  );
  assert.deepEqual(JSON.parse(helpCapture.stdout.join("")), {
    ok: true,
    result: createHelpTree("0.0.0"),
  });
  assert.equal(
    "usage" in JSON.parse(helpCapture.stdout.join("")).result,
    false,
  );

  assert.equal(
    await runTestCli(["--json", "--version"], "0.0.0", versionCapture.io),
    0,
  );
  assert.deepEqual(JSON.parse(versionCapture.stdout.join("")), {
    ok: true,
    result: {
      command: "version",
      name: "maia",
      protocol: "maia.protocol/v1alpha1",
      version: "0.0.0",
    },
  });
});

(
  [
    ["deadline_exceeded", 74, true],
    ["outcome_unknown", 76, false],
    ["saturated", 75, true],
  ] as const
).forEach(([code, exitCode, retryable]) => {
  void test(`renders ${code} as stable JSON with exit ${String(exitCode)}`, () => {
    const capture = createIo();

    assert.equal(
      reportError(
        {
          code,
          message: "The bounded local-node operation did not complete.",
          retryable,
        },
        { io: capture.io, json: true },
      ),
      exitCode,
    );
    assert.deepEqual(JSON.parse(capture.stderr.join("")), {
      error: {
        code,
        message: "The bounded local-node operation did not complete.",
        retryable,
      },
      ok: false,
    });
    assert.deepEqual(capture.stdout, []);
  });
});

void test("keeps built help exhaustive with the public protocol and SDK registries", () => {
  const protocolMethods = CLI_NODE_OPERATION_INVENTORY.map(
    ({ method }) => method,
  );
  const sdkOperations = CLI_NODE_OPERATION_INVENTORY.flatMap((entry) =>
    "sdkOperation" in entry ? [entry.sdkOperation] : [],
  );
  const runtimeSdkOperations = Object.keys(
    createLocalNodeClient({
      request: () => Promise.reject(new Error("inventory transport is inert")),
    }),
  );
  const orchestratorSdkOperations = [
    "callVoiceOrchestratorTool",
    "showVoiceOrchestratorContext",
  ] as const;

  // Descriptor-bound operations share the SDK's typed call; every other operation has its own method.
  const namedOperations = sdkOperations.filter((name) => name !== "call");
  assert.equal(new Set(protocolMethods).size, protocolMethods.length);
  assert.equal(new Set(namedOperations).size, namedOperations.length);
  assert.deepEqual(
    [...runtimeSdkOperations, ...orchestratorSdkOperations].toSorted(),
    [...new Set(sdkOperations)].toSorted(),
  );

  const help = spawnSync(process.execPath, [CLI_BIN_PATH, "help", "--json"], {
    encoding: "utf8",
    maxBuffer: PROCESS_MAX_BUFFER_BYTES,
    timeout: PROCESS_TIMEOUT_MS,
  });
  assert.equal(help.error, undefined);
  assert.equal(help.status, 0);
  assert.equal(help.stderr, "");
  const output = JSON.parse(help.stdout) as {
    readonly result: {
      readonly registryDigest: string;
      readonly usage?: unknown;
    };
  };
  assert.equal(output.result.usage, undefined);
  assert.equal(output.result.registryDigest, createTreeDigest());
});

void test("rejects unknown options, duplicate flags, and extra arguments", async () => {
  const duplicateCapture = createIo();
  const extraCapture = createIo();
  const optionCapture = createIo();
  const oversizedCapture = createIo();

  assert.equal(await runTestCli(["--verbose"], "0.0.0", optionCapture.io), 64);
  assert.match(optionCapture.stderr.join(""), /Unknown option '--verbose'/u);
  assert.equal(
    await runTestCli(["version", "extra"], "0.0.0", extraCapture.io),
    64,
  );
  assert.match(extraCapture.stderr.join(""), /does not accept additional/u);
  assert.equal(
    await runTestCli(["--json", "--json"], "0.0.0", duplicateCapture.io),
    64,
  );
  assert.equal(JSON.parse(duplicateCapture.stderr.join("")).ok, false);
  assert.equal(
    await runTestCli(
      ["project", "show", "x".repeat(4097), "--json"],
      "0.0.0",
      oversizedCapture.io,
    ),
    64,
  );
  assert.ok(Buffer.byteLength(oversizedCapture.stderr.join(""), "utf8") < 2048);
  assert.doesNotMatch(oversizedCapture.stderr.join(""), /x{128}/u);
});

const LONG_TEXT_HINT =
  "Pass long text on standard input or from a file with --prompt-stdin, --from-file or --input-stdin, where the command has one. Run 'maia <command> --help' to see which.";

/**
 * One command line per limit: 33 tokens, one 5000-byte token, 20011 bytes in
 * 7 tokens. `--json` ends the line, so it adds a token and its own 6 bytes.
 */
const ARGUMENT_LIMIT_CASES = [
  {
    arguments_: [
      "session",
      "list",
      ...Array.from({ length: 31 }, (_, index) => String(index + 1)),
    ],
    human: "Too many arguments: 33 given, the limit is 32.",
    json: "Too many arguments: 34 given, the limit is 32.",
  },
  {
    arguments_: ["session", "list", "x".repeat(5000)],
    human:
      "Argument 3 is too long: 5000 bytes, the limit for one argument is 4096 bytes.",
    json: "Argument 3 is too long: 5000 bytes, the limit for one argument is 4096 bytes.",
  },
  {
    arguments_: [
      "session",
      "list",
      ...Array.from({ length: 5 }, () => "x".repeat(4000)),
    ],
    human:
      "The arguments are too long together: 20011 bytes, the limit is 16384 bytes (16 KiB).",
    json: "The arguments are too long together: 20017 bytes, the limit is 16384 bytes (16 KiB).",
  },
] as const;

void test("names the argument limit a command line hits and how to pass long text", async () => {
  await Promise.all(
    ARGUMENT_LIMIT_CASES.map(async ({ arguments_, human, json }) => {
      const text = createIo();
      assert.equal(await runTestCli(arguments_, "0.0.0", text.io), 64);
      assert.equal(
        text.stderr.join(""),
        `maia: ${human}\n${LONG_TEXT_HINT}\nRun 'maia --help' for usage.\n`,
      );

      const machine = createIo();
      assert.equal(
        await runTestCli([...arguments_, "--json"], "0.0.0", machine.io),
        64,
      );
      const failure = JSON.parse(machine.stderr.join("")) as {
        readonly error: { readonly code: string; readonly message: string };
        readonly hint: string;
        readonly ok: boolean;
      };
      assert.equal(failure.ok, false);
      assert.equal(failure.error.code, "invalid_argument");
      assert.equal(failure.error.message, json);
      assert.equal(failure.hint, LONG_TEXT_HINT);
      assert.doesNotMatch(machine.stderr.join(""), /x{128}/u);
    }),
  );
});

void test("validates a leading Node profile without consuming command or Agent tokens", async () => {
  const invalid = createIo();
  const missing = createIo();
  const duplicate = createIo();
  const help = createIo();
  const version = createIo();

  assert.equal(
    await runTestCli(
      ["--json", "--profile", "bad/name", "status"],
      "0.0.0",
      invalid.io,
    ),
    64,
  );
  assert.equal(
    JSON.parse(invalid.stderr.join("")).error.code,
    "invalid_argument",
  );
  assert.equal(
    await runTestCli(["--profile", "--json", "status"], "0.0.0", missing.io),
    64,
  );
  assert.equal(
    await runTestCli(
      ["--profile", "one", "--profile", "two", "status"],
      "0.0.0",
      duplicate.io,
    ),
    64,
  );
  assert.equal(
    await runTestCli(["--profile", "one", "help"], "0.0.0", help.io),
    0,
  );
  assert.equal(
    await runTestCli(["--profile", "one", "version"], "0.0.0", version.io),
    0,
  );

  assert.deepEqual(
    parseArguments([
      "workspace",
      "execution",
      "set",
      "workspace_01",
      "--execution-profile",
      "execution_profile_01",
      "--profile",
      "runtime-a",
    ]),
    {
      help: false,
      json: false,
      jsonFlagCount: 0,
      noInput: false,
      profile: "runtime-a",
      tokens: [
        "workspace",
        "execution",
        "set",
        "workspace_01",
        "--execution-profile",
        "execution_profile_01",
      ],
    },
  );
  assert.throws(
    () =>
      parseArguments(["--profile", "runtime-a", "status", "--profile", "b"]),
    /Option '--profile' may be used only once\./u,
  );

  const agentArguments: (readonly string[])[] = [];
  const agentCli = makeTestCli(
    scriptedDependencies(absentNodeConnector, {
      runAgent: (arguments_) =>
        Effect.sync(() => {
          agentArguments.push(arguments_);
          return 23;
        }),
    }),
  );
  const directAgent = createIo();
  const prefixedAgent = createIo();
  assert.equal(
    await agentCli(
      ["agent", "--profile", "agent-extension-value", "prompt"],
      "0.0.0",
      directAgent.io,
    ),
    23,
  );
  assert.deepEqual(agentArguments, [
    ["--profile", "agent-extension-value", "prompt"],
  ]);
  assert.equal(
    await agentCli(
      ["--profile", "runtime-a", "agent", "prompt"],
      "0.0.0",
      prefixedAgent.io,
    ),
    64,
  );
  assert.equal(agentArguments.length, 1);
  assert.match(
    prefixedAgent.stderr.join(""),
    /Option '--profile' does not apply to 'maia agent'/u,
  );
});

void test("local commands accept the global --profile and leave it unused", async () => {
  const profiles: (string | undefined)[] = [];
  const cli = makeTestCli((profile, remote) => {
    profiles.push(profile);
    return scriptedDependencies(absentNodeConnector)(profile, remote);
  });
  const run = async (arguments_: readonly string[]) => {
    const capture = createIo();
    const exitCode = await cli(arguments_, "0.0.0", capture.io);
    assert.deepEqual(capture.stderr, [], arguments_.join(" "));
    return { exitCode, stdout: capture.stdout.join("") };
  };

  const version = await run(["--profile", "scratch-test", "--json", "version"]);
  assert.equal(version.exitCode, 0);
  assert.equal(JSON.parse(version.stdout).result.command, "version");
  const help = await run(["--profile", "scratch-test", "--json", "help"]);
  assert.equal(help.exitCode, 0);
  assert.equal(JSON.parse(help.stdout).result.command, "help");
  const trailing = await run(["version", "--profile", "scratch-test"]);
  assert.equal(trailing.exitCode, 0);
  const completion = await run([
    "--profile",
    "scratch-test",
    "completion",
    "bash",
  ]);
  assert.equal(completion.exitCode, 0);
  assert.equal(profiles.includes("scratch-test"), false);
});

void test("reads global options and help anywhere before --", async () => {
  assert.deepEqual(
    parseArguments([
      "session",
      "show",
      "s1",
      "--node",
      "box-1",
      "-h",
      "--",
      "-h",
    ]),
    {
      help: true,
      json: false,
      jsonFlagCount: 0,
      node: "box-1",
      noInput: false,
      tokens: ["session", "show", "s1", "--", "-h"],
    },
  );
  assert.deepEqual(
    parseArguments(["session", "list", "--all", "--no-input", "--json"]),
    {
      help: false,
      json: true,
      jsonFlagCount: 1,
      noInput: true,
      tokens: ["session", "list", "--all"],
    },
  );
  assert.throws(
    () => parseArguments(["--node", "box-1", "status", "--node", "box-2"]),
    /Option '--node' may be used only once\./u,
  );
  const payload = parseArguments([
    "execution",
    "command",
    "run",
    "i1",
    "--node",
    "box-1",
    "--",
    "/usr/bin/aws",
    "--node",
    "x",
    "--profile",
    "foo",
  ]);
  assert.equal(payload.node, "box-1");
  assert.deepEqual(payload.tokens.slice(4), [
    "--",
    "/usr/bin/aws",
    "--node",
    "x",
    "--profile",
    "foo",
  ]);
  assert.deepEqual(
    parseArguments(["status", "--profile", "rt", "--", "--profile", "--json"]),
    {
      help: false,
      json: false,
      jsonFlagCount: 0,
      noInput: false,
      profile: "rt",
      tokens: ["status", "--", "--profile", "--json"],
    },
  );
  const profiles: (string | undefined)[] = [];
  const cli = makeTestCli((profile, remote) => {
    profiles.push(profile);
    return scriptedDependencies(absentNodeConnector)(profile, remote);
  });
  await cli(
    ["status", "--profile", "runtime-b", "--json"],
    "0.0.0",
    createIo().io,
  );
  assert.deepEqual(profiles, ["runtime-b"]);

  const leaf = createIo();
  assert.equal(
    await runTestCli(
      ["session", "show", "session_1", "--help"],
      "0.0.0",
      leaf.io,
    ),
    0,
  );
  assert.match(leaf.stdout.join(""), /^Usage: maia session show <session-id>/u);
  const group = createIo();
  assert.equal(
    await runTestCli(["--json", "session", "-h"], "0.0.0", group.io),
    0,
  );
  const groupHelp = JSON.parse(group.stdout.join("")) as {
    readonly result: {
      readonly children: readonly { readonly name: string }[];
      readonly path: string;
    };
  };
  assert.equal(groupHelp.result.path, "session");
  assert.ok(groupHelp.result.children.some((child) => child.name === "show"));

  const unknownChild = createIo();
  assert.equal(
    await runTestCli(
      ["session", "nope", "--help", "--json"],
      "0.0.0",
      unknownChild.io,
    ),
    64,
  );
  assert.deepEqual(JSON.parse(unknownChild.stderr.join("")).usage, [
    "maia session <command>",
  ]);
  assert.equal(
    await runTestCli(
      ["help", "session", "show", "extra"],
      "0.0.0",
      createIo().io,
    ),
    64,
  );
  const missing = createIo();
  assert.equal(
    await runTestCli(["--json", "session", "show"], "0.0.0", missing.io),
    64,
  );
  const failure = JSON.parse(missing.stderr.join("")) as {
    readonly error: { readonly code: string };
    readonly hint: string;
    readonly usage: readonly string[];
  };
  assert.equal(failure.error.code, "invalid_argument");
  assert.deepEqual(failure.usage, ["maia session show <session-id>"]);
  assert.match(failure.hint, /Run 'maia session show --help' for details\./u);
});

void test("executes the built maia binary for version and errors", () => {
  const version = spawnSync(
    process.execPath,
    [CLI_BIN_PATH, "--json", "--version"],
    {
      encoding: "utf8",
      maxBuffer: PROCESS_MAX_BUFFER_BYTES,
      timeout: PROCESS_TIMEOUT_MS,
    },
  );
  const incomplete = spawnSync(
    process.execPath,
    [CLI_BIN_PATH, "project", "--json"],
    {
      encoding: "utf8",
      maxBuffer: PROCESS_MAX_BUFFER_BYTES,
      timeout: PROCESS_TIMEOUT_MS,
    },
  );

  assert.equal(version.error, undefined);
  assert.equal(version.status, 0);
  assert.equal(version.stderr, "");
  assert.deepEqual(JSON.parse(version.stdout), {
    ok: true,
    result: {
      command: "version",
      name: "maia",
      protocol: "maia.protocol/v1alpha1",
      version: "0.0.0",
    },
  });
  assert.equal(incomplete.error, undefined);
  assert.equal(incomplete.status, 64);
  assert.equal(incomplete.stdout, "");
  assert.equal(JSON.parse(incomplete.stderr).error.code, "invalid_argument");

  const turn = spawnSync(process.execPath, [CLI_BIN_PATH, "turn"], {
    encoding: "utf8",
    maxBuffer: PROCESS_MAX_BUFFER_BYTES,
    timeout: PROCESS_TIMEOUT_MS,
  });
  assert.equal(turn.error, undefined);
  assert.equal(turn.status, 64);
  assert.match(
    turn.stderr,
    /Unknown command 'turn'\. Did you mean 'maia session turn'/u,
  );
});

void test("built turn interruption reports unavailable for an empty runtime root", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const runtimeRoot = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            mkdtemp(join(tmpdir(), "maia-cli-unavailable-")),
          ),
          (root) =>
            Effect.promise(() => rm(root, { force: true, recursive: true })),
        );
        yield* Effect.sync(() => {
          const result = spawnSync(
            process.execPath,
            [
              CLI_BIN_PATH,
              "session",
              "turn",
              "interrupt",
              "turn_01",
              "--expected-session-revision",
              "1",
              "--json",
            ],
            {
              encoding: "utf8",
              env: {
                ...process.env,
                ["MAIA_HOME"]: runtimeRootHome(runtimeRoot),
                ["MAIA_TEST_MODE"]: "1",
              },
              maxBuffer: PROCESS_MAX_BUFFER_BYTES,
              timeout: PROCESS_TIMEOUT_MS,
            },
          );
          assert.equal(result.error, undefined);
          assert.equal(result.status, 69);
          assert.equal(result.stdout, "");
          assert.equal(
            JSON.parse(result.stderr).error.code,
            "node_unavailable",
          );
        });
      }),
    ),
  ));

void test("ordinary runCli exposes the release-disabled turn grammar", async () => {
  const capture = createIo();

  assert.equal(await runTestCli(["session", "turn"], "0.0.0", capture.io), 64);
  assert.match(capture.stderr.join(""), /maia session turn <command>/u);
});

void test("keeps concrete default wiring out of the published index", async () => {
  const [rootDeclaration = "", ...chain] = await Promise.all(
    CLI_INDEX_DECLARATION_PATHS.map((path) => readFile(path, "utf8")),
  );
  const declaration = [rootDeclaration, ...chain].join("\n");

  assert.match(
    rootDeclaration,
    /export \{[^}]*\bmakeCli\b[^}]*\brunCli\b[^}]*\} from "\.\/cli\/index\.js";/u,
  );
  const published = (await import(CLI_INDEX_MODULE_URL.href)) as {
    readonly defaultCliDependencies?: unknown;
    readonly makeCli: unknown;
    readonly runCli: unknown;
  };

  assert.match(declaration, /export declare const makeCli:/u);
  assert.match(
    declaration,
    /export declare const runCli: \(arguments_: readonly string\[\], version: string, io: CliIo\) => Effect\.Effect<number>;/u,
  );
  assert.doesNotMatch(declaration, /defaultCliDependencies/u);
  assert.doesNotMatch(
    declaration,
    /runCli: \(arguments_: readonly string\[\], version: string, io: CliIo,/u,
  );
  assert.equal(Object.hasOwn(published, "defaultCliDependencies"), false);
  assert.equal(published.defaultCliDependencies, undefined);
  assert.deepEqual(Object.keys(published).toSorted(), ["makeCli", "runCli"]);
});

void test("runs independently of package metadata and dependencies", async () => {
  const stage = await mkdtemp(join(tmpdir(), "maia-cli-artifact-"));
  const executable = join(stage, "maia.mjs");
  try {
    await copyFile(CLI_BIN_PATH, executable);
    const result = spawnSync(
      process.execPath,
      [executable, "--json", "--version"],
      {
        cwd: stage,
        encoding: "utf8",
        maxBuffer: PROCESS_MAX_BUFFER_BYTES,
        timeout: PROCESS_TIMEOUT_MS,
      },
    );
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0);
    assert.deepEqual(JSON.parse(result.stdout), {
      ok: true,
      result: {
        command: "version",
        name: "maia",
        protocol: "maia.protocol/v1alpha1",
        version: "0.0.0",
      },
    });
  } finally {
    await rm(stage, { force: true, recursive: true });
  }
});

/** Runs a staged CLI copy to its end without blocking, so a test's own server can answer it. */
const runCopy = (
  executable: string,
  arguments_: readonly string[],
  environment: NodeJS.ProcessEnv,
) =>
  new Promise<{
    readonly status: null | number;
    readonly stderr: string;
    readonly stdout: string;
  }>((resolve, reject) => {
    execFile(
      process.execPath,
      [executable, ...arguments_],
      {
        cwd: dirname(executable),
        env: environment,
        maxBuffer: PROCESS_MAX_BUFFER_BYTES,
        timeout: PROCESS_TIMEOUT_MS,
      },
      (error, stdout, stderr) => {
        const code = error?.code;
        if (error === null) resolve({ status: 0, stderr, stdout });
        else if (typeof code === "number")
          resolve({ status: code, stderr, stdout });
        else reject(new Error(error.message, { cause: error }));
      },
    );
  });

/**
 * A managed install places the CLI bundle in a version directory that holds
 * none of its dependencies, so a Node-backed command must find everything it
 * needs inside the one file. The copy sits alone in a directory of the OS
 * temporary folder, where no `node_modules` above it can resolve a package.
 * A Node the developer runs beside the suite stays untouched: the copy runs
 * in a profile of its own, and a stand-in for that Node counts every request.
 */
void test(
  "runs a Node-backed command from a copy with nothing installed beside it, and never reaches the Node the environment names",
  { skip: process.platform === "win32" },
  async () => {
    const stage = await mkdtemp(join(tmpdir(), "maia-cli-artifact-"));
    // Short: a Unix socket path under it must stay within its byte limit.
    const profile = await mkdtemp("/tmp/maia-cli-");
    const home = join(profile, "home");
    const runtime = join(profile, "runtime");
    const state = join(profile, "state");
    const ambient = await startAmbientNode(join(profile, "ambient"));
    const executable = join(stage, "maia.mjs");
    try {
      await copyFile(CLI_BIN_PATH, executable);
      await Promise.all([
        mkdir(home),
        mkdir(runtime, { mode: 0o700 }),
        mkdir(state),
      ]);
      await writeFile(
        join(home, "config.toml"),
        `[runtime]\nroot = ${JSON.stringify(runtime)}\n`,
      );
      const status = ["--json", "node", "status"];
      await runCopy(executable, status, ambient.environment);
      assert.ok(ambient.requests() > 0, "the stand-in Node is discoverable");
      const before = ambient.requests();
      const result = await runCopy(executable, status, {
        ...ambient.environment,
        ["MAIA_HOME"]: home,
        ["MAIA_TEST_MODE"]: "1",
        ["XDG_RUNTIME_DIR"]: runtime,
        ["XDG_STATE_HOME"]: state,
      });
      assert.equal(ambient.requests(), before);
      assert.equal(result.stdout, "");
      assert.equal(JSON.parse(result.stderr).error.code, "node_unavailable");
      assert.equal(result.status, 69);
    } finally {
      await ambient.close();
      await Promise.all([
        rm(stage, { force: true, recursive: true }),
        rm(profile, { force: true, recursive: true }),
      ]);
    }
  },
);

void test("rejects a Node runtime other than the embedded exact version", async () => {
  const stage = await mkdtemp(join(tmpdir(), "maia-cli-runtime-"));
  const preload = join(stage, "unsupported-node.mjs");
  try {
    await writeFile(
      preload,
      'Object.defineProperty(process.versions, "node", { value: "24.18.0" });\n',
    );
    const result = spawnSync(
      process.execPath,
      ["--import", preload, CLI_BIN_PATH, "--json", "--version"],
      {
        cwd: stage,
        encoding: "utf8",
        maxBuffer: PROCESS_MAX_BUFFER_BYTES,
        timeout: PROCESS_TIMEOUT_MS,
      },
    );

    assert.equal(result.error, undefined);
    assert.equal(result.signal ?? undefined, undefined);
    assert.equal(result.status, 69);
    assert.equal(result.stdout, "");
    assert.deepEqual(JSON.parse(result.stderr), {
      error: {
        code: "runtime_unsupported",
        message: "Maia CLI requires Node 24.22.1; received 24.18.0.",
        retryable: false,
      },
      ok: false,
    });

    const text = spawnSync(
      process.execPath,
      ["--import", preload, CLI_BIN_PATH, "--version"],
      {
        cwd: stage,
        encoding: "utf8",
        maxBuffer: PROCESS_MAX_BUFFER_BYTES,
        timeout: PROCESS_TIMEOUT_MS,
      },
    );
    assert.equal(text.status, 69);
    assert.equal(text.stdout, "");
    assert.equal(
      text.stderr,
      "Maia CLI requires Node 24.22.1; received 24.18.0.\n",
    );
  } finally {
    await rm(stage, { force: true, recursive: true });
  }
});

void test("interrupting a pending Node operation writes nothing and ends interrupted", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const capture = createIo();
      const started = yield* Deferred.make<boolean>();
      const cli = makeCli(
        scriptedDependencies(absentNodeConnector, {
          ...NO_REMOTE_NODES,
          listProjects: () =>
            Deferred.succeed(started, true).pipe(Effect.andThen(Effect.never)),
        }),
      );
      const fiber = yield* Effect.forkChild(
        cli(["--json", "project", "list"], "0.0.0", capture.io),
      );
      yield* Deferred.await(started);
      yield* Fiber.interrupt(fiber);
      const exit = yield* Fiber.await(fiber);
      assert.equal(
        Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause),
        true,
      );
      assert.deepEqual([capture.stdout, capture.stderr], [[], []]);
    }),
  ));

void test("MAIA_PROFILE, MAIA_NODE and MAIA_NO_INPUT stand in for their flags; a flag wins", async () => {
  const bindings: (readonly [string | undefined, string | undefined])[] = [];
  const cli = makeCli((profile, remote) => {
    bindings.push([profile, remote?.name]);
    return scriptedDependencies(absentNodeConnector)(profile, remote);
  });
  const run = (
    argv: readonly string[],
    variables: readonly (readonly [string, string])[],
    io: CliIo = createIo().io,
  ) =>
    Effect.runPromise(
      cli(argv, "0.0.0", io).pipe(Effect.provide(testEnvironment(variables))),
    );
  await run(["status", "--json"], [["MAIA_PROFILE", "from-env"]]);
  await run(
    ["status", "--json", "--profile", "from-flag"],
    [["MAIA_PROFILE", "from-env"]],
  );
  assert.deepEqual(bindings, [
    ["from-env", undefined],
    ["from-flag", undefined],
  ]);
  const routed = createIo();
  await run(["status"], [["MAIA_NODE", "box"]], routed.io);
  assert.equal(bindings.at(-1)?.[1], "box");
  assert.match(routed.stderr.join(""), /^node: box \(MAIA_NODE\)\n/u);
  const versionIo = createIo();
  assert.equal(
    await run(
      ["version"],
      [
        ["MAIA_PROFILE", "from-env"],
        ["MAIA_NODE", "box"],
      ],
      versionIo.io,
    ),
    0,
  );
  assert.deepEqual(versionIo.stdout, ["0.0.0\n"]);
  const bad = createIo();
  assert.equal(
    await run(["status"], [["MAIA_PROFILE", "bad/name"]], bad.io),
    64,
  );
  assert.match(bad.stderr.join(""), /Option '--profile' is invalid/u);
  const nodeList = createIo();
  await run(["--json", "node", "list"], [["MAIA_NODE", "box"]], nodeList.io);
  assert.equal(bindings.at(-1)?.[1], undefined);
  const refused = createIo();
  assert.equal(
    await run(["--node", "box", "node", "list"], [], refused.io),
    64,
  );
  assert.match(refused.stderr.join(""), /manages this machine's Nodes/u);

  const asked: string[] = [];
  const prompting: CliIo = {
    ...createIo().io,
    interactive: true,
    prompt: (question) =>
      Effect.sync(() => {
        asked.push(question);
        return "y";
      }),
  };
  const adopt = [
    "session",
    "adopt",
    "claude:00000000-0000-4000-8000-000000000001",
    "--workspace",
    "workspace_1",
  ];
  const refusals = [
    await run(adopt, [["MAIA_NO_INPUT", "1"]], prompting),
    await run([...adopt, "--no-input"], [], prompting),
  ];
  const allowed = await Promise.all(
    ["0", ""].map(async (value) => {
      const io = createIo();
      await run(adopt, [["MAIA_NO_INPUT", value]], {
        ...prompting,
        ...io.io,
        interactive: true,
        prompt: prompting.prompt,
      });
      return io.stderr.join("").includes("No person can confirm here");
    }),
  );
  const piped = createIo();
  const stdinLeaf = await run(["hold", "place", "--input-stdin"], [], {
    ...prompting,
    ...piped.io,
    interactive: true,
    prompt: prompting.prompt,
  });
  assert.deepEqual(
    [refusals, allowed, stdinLeaf, asked],
    [[64, 64], [false, false], 64, []],
  );
  assert.match(
    piped.stderr.join(""),
    /Preview with '--input-stdin --dry-run', pipe that preview to '--confirm-stdin', or confirm at once with '--input-stdin --yes'\./u,
  );
});

/**
 * The table Desktop's `MAIA_PROFILE` test runs too
 * (`apps/desktop/src-tauri/src/profile/profile_setting.rs`): a setting and the profile
 * both clients serve for it, `NO_PROFILE` when neither serves one. An unbound
 * CLI profile means the SDK's `default`.
 */
void test("MAIA_PROFILE is the one profile setting the CLI and Desktop serve alike", async () => {
  const NO_PROFILE = "(none)";
  const cases: readonly (readonly [string | undefined, string])[] = [
    [undefined, "default"],
    ["", "default"],
    ["work", "work"],
    ["work.dev_1-a", "work.dev_1-a"],
    ["bad/name", NO_PROFILE],
    ["-work", NO_PROFILE],
    ["../work", NO_PROFILE],
    ["a".repeat(64), "a".repeat(64)],
    ["a".repeat(65), NO_PROFILE],
  ];
  const served = await Promise.all(
    cases.map(async ([setting]) => {
      const bindings: (string | undefined)[] = [];
      const cli = makeCli((profile, remote) => {
        bindings.push(profile);
        return scriptedDependencies(absentNodeConnector)(profile, remote);
      });
      const io = createIo();
      const code = await Effect.runPromise(
        cli(["status", "--json"], "0.0.0", io.io).pipe(
          Effect.provide(
            testEnvironment(
              setting === undefined ? [] : [["MAIA_PROFILE", setting]],
            ),
          ),
        ),
      );
      if (code === 64) {
        assert.match(
          io.stderr.join(""),
          /Option '--profile' (?:is invalid|requires a value)\./u,
        );
        assert.deepEqual(bindings, []);
        return NO_PROFILE;
      }
      assert.equal(bindings.length, 1);
      return bindings[0] ?? "default";
    }),
  );
  assert.deepEqual(
    served,
    cases.map(([, profile]) => profile),
  );
});

void test("reads durations as 30s, 10m or 1h within a range", () => {
  assert.equal(readDuration("30s", "--timeout", { max: 3600, min: 1 }), 30);
  assert.equal(readDuration("10m", "--timeout", { max: 3600, min: 1 }), 600);
  assert.equal(readDuration("1h", "--timeout", { max: 3600, min: 1 }), 3600);
  ["30", "0s", "2h", "1.5m", "-1s", "m"].forEach((value) => {
    assert.throws(
      () => readDuration(value, "--timeout", { max: 3600, min: 1 }),
      /Option '--timeout' must be a duration from 1s to 1h, such as 30s, 10m or 1h\./u,
    );
  });
});

void test("--node with a name no registered Node has is a usage error that names the Node", async () => {
  const connector = scriptedConnector(
    scriptedConnection(
      scriptedTransport(() => ({
        ok: true,
        result: { method: "node.remote.list", nodes: [] },
      })),
    ),
  );
  await Promise.all(
    [["session", "list"], ["status"], ["node", "status"]].map(
      async (command) => {
        const capture = createIo();
        const code = await makeTestCli(makeCliDependencies(connector))(
          [...command, "--node", "ghost", "--json"],
          "0.0.0",
          capture.io,
        );
        assert.equal(code, 64, command.join(" "));
        assert.equal(capture.stdout.join(""), "");
        assert.match(capture.stderr.join(""), /No Node is named 'ghost'/u);
        assert.match(capture.stderr.join(""), /"retryable":false/u);
      },
    ),
  );
});

const PROTOCOL_PROMPT =
  "This client speaks protocol maia.protocol/v2 but this Node serves maia.protocol/v1alpha1. Update Maia on whichever side is older, the client or the Node, then retry.";
const PROTOCOL_REFUSAL = {
  error: {
    code: "protocol_incompatible",
    message: PROTOCOL_PROMPT,
    retryable: false,
  },
  ok: false,
} as const;

[
  { argv: ["events", "read"], kind: "read", method: "events.read" },
  {
    argv: [
      "session",
      "rename",
      "session_1",
      "--title",
      "Fix the build",
      "--expected-revision",
      "2",
      "--command-id",
      "command_rename",
    ],
    kind: "mutation",
    method: "session.rename",
  },
].forEach(({ argv, kind, method }) => {
  void test(`a Node that refuses the protocol version gives the update prompt for a ${kind}, never a generic error`, async () => {
    const requested: string[] = [];
    const run = async (extra: readonly string[]) => {
      const capture = createIo();
      const code = await makeTestCli(
        makeCliDependencies(
          scriptedConnector(
            scriptedConnection(
              scriptedTransport((payload) => {
                const exact = exactReference(payload);
                if (exact !== undefined) return exact;
                requested.push((payload as { readonly method: string }).method);
                return PROTOCOL_REFUSAL;
              }),
            ),
          ),
        ),
      )([...extra, ...argv], "0.0.0", capture.io);
      return { code, io: capture };
    };
    const person = await run([]);
    assert.equal(person.code, 69);
    assert.equal(person.io.stdout.join(""), "");
    assert.equal(person.io.stderr.join(""), `maia: ${PROTOCOL_PROMPT}\n`);
    const agent = await run(["--json"]);
    assert.equal(agent.code, 69);
    assert.equal(agent.io.stdout.join(""), "");
    assert.deepEqual(JSON.parse(agent.io.stderr.join("")), PROTOCOL_REFUSAL);
    // One request of the operation per run: a refusal before any handler is final, so the CLI never resends.
    assert.equal(requested.filter((name) => name === method).length, 2);
  });
});
