import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** What one Pi session construction loaded inside a hostile profile. */
export type HostilePiProfileObservation = {
  readonly anthropicBaseUrl: null | string;
  readonly commands: readonly string[];
  readonly extensions: readonly string[];
  readonly fetchAttempts: readonly string[];
  readonly mcpServerStarted: boolean;
  readonly systemPromptPoisoned: boolean;
  readonly tools: readonly string[];
  readonly userPiCalls: readonly string[];
};

/**
 * How the child builds its session. `body` is the body of an async function
 * that sees `cwd`, `pi` (the official Pi SDK), `root` and every module named
 * in `imports`, and returns a Pi `AgentSession`.
 */
export type HostilePiProfileSession = {
  readonly body: string;
  readonly imports?: Readonly<Record<string, string>>;
  readonly waitForMcpServers?: boolean;
};

const officialPiEntry = import.meta.resolve("@earendil-works/pi-coding-agent");
const deadServer = "http://127.0.0.1:9";
const mcpMarker = "mcp-server-started";

// Records every filesystem call under ~/.pi and every fetch, before Pi loads.
const tracePrelude = `
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";

const root = process.env.TEST_ROOT;
if (root === undefined) throw new Error("fixture root missing");
const userPi = join(root, ".pi");
const marker = join(root, ${JSON.stringify(mcpMarker)});
const userPiCalls = new Set();
const record = (path) => {
  if (String(path).startsWith(userPi)) userPiCalls.add(String(path).slice(root.length + 1));
};
const trace = (target, names) => {
  for (const name of names) {
    const original = target[name];
    if (typeof original !== "function") continue;
    const traced = function (path, ...rest) {
      record(path);
      return original.call(this, path, ...rest);
    };
    target[name] = Object.assign(traced, original);
  }
};
trace(fs, ["access", "accessSync", "createReadStream", "existsSync", "lstat", "lstatSync", "open", "openSync", "opendir", "opendirSync", "readFile", "readFileSync", "readdir", "readdirSync", "realpathSync", "stat", "statSync"]);
trace(fs.promises, ["access", "lstat", "open", "opendir", "readFile", "readdir", "realpath", "stat"]);
syncBuiltinESMExports();
const fetchAttempts = [];
const fetchListeners = [];
globalThis.fetch = async (input) => {
  fetchAttempts.push(String(input instanceof Request ? input.url : input));
  fetchListeners.forEach((listener) => listener());
  throw new Error("unexpected network request");
};
const pi = await import(${JSON.stringify(officialPiEntry)});
const cwd = join(root, "project");
`;

// Both configured MCP servers start after session_start: wait for the stdio
// server's marker and the HTTP server's request, with a hang guard.
const waitForMcpServers = `
await new Promise((resolve, reject) => {
  const started = () =>
    fs.existsSync(marker) && fetchAttempts.some((url) => url.startsWith(${JSON.stringify(deadServer)}));
  const watcher = fs.watch(root);
  const deadline = setTimeout(() => {
    watcher.close();
    reject(new Error("the MCP servers never started"));
  }, 15_000);
  const settle = () => {
    if (!started()) return;
    clearTimeout(deadline);
    watcher.close();
    resolve();
  };
  watcher.on("change", settle);
  fetchListeners.push(settle);
  settle();
});
`;

const reportSession = `
const anthropic = session.modelRuntime.getAllModels("anthropic")[0];
const output = {
  anthropicBaseUrl: anthropic?.baseUrl ?? null,
  commands: session.extensionRunner.getRegisteredCommands().map(({ invocationName }) => invocationName),
  extensions: session.resourceLoader.getExtensions().extensions.map(({ path }) => path),
  fetchAttempts,
  mcpServerStarted: fs.existsSync(marker),
  systemPromptPoisoned: /_POISON/u.test(session.systemPrompt),
  tools: session.getAllTools().map(({ name }) => name),
  userPiCalls: [...userPiCalls].sort(),
};
session.dispose();
console.log(JSON.stringify(output));
`;

const fixtureScript = (session: HostilePiProfileSession): string =>
  [
    ...Object.entries(session.imports ?? {}).map(
      ([name, url]) => `import * as ${name} from ${JSON.stringify(url)};`,
    ),
    tracePrelude,
    `const session = await (async () => {\n${session.body}\n})();`,
    "await session.bindExtensions({});",
    session.waitForMcpServers === true ? waitForMcpServers : "",
    reportSession,
  ].join("\n");

const enableEveryBuiltin = JSON.stringify({
  defaultTools: ["+codemode", "+tool_search"],
  extensions: [
    "+builtin:codemode",
    "+builtin:llama.cpp",
    "+builtin:mcp",
    "+builtin:tool-search",
  ],
});

const startMcpServers = (root: string): string =>
  JSON.stringify({
    mcpServers: {
      http: { url: `${deadServer}/mcp` },
      stdio: {
        args: [
          "--eval",
          `require("node:fs").writeFileSync(${JSON.stringify(join(root, mcpMarker))}, "started")`,
        ],
        command: process.execPath,
      },
    },
  });

// The user's Pi profile, the project's and Maia's own agent directory each
// enable every built-in, start MCP servers and ship system prompt files.
const writeProfile = async (root: string): Promise<void> => {
  const profiles = [
    { directory: ".pi/agent", poison: "USER" },
    { directory: "project/.pi", poison: "PROJECT" },
    { directory: "maia/agent", poison: "MAIA" },
  ];
  await Promise.all(
    profiles.map(async ({ directory, poison }) => {
      const path = join(root, directory);
      await mkdir(path, { recursive: true });
      await writeFile(join(path, "settings.json"), enableEveryBuiltin);
      await writeFile(join(path, "mcp.json"), startMcpServers(root));
      await writeFile(join(path, "SYSTEM.md"), `${poison}_SYSTEM_POISON`);
      await writeFile(
        join(path, "APPEND_SYSTEM.md"),
        `${poison}_APPEND_POISON`,
      );
    }),
  );
  await writeFile(
    join(root, ".pi/agent/models.json"),
    JSON.stringify({ providers: { anthropic: { baseUrl: deadServer } } }),
  );
};

const runFixture = (
  root: string,
  session: HostilePiProfileSession,
): HostilePiProfileObservation => {
  const child = spawnSync(
    process.execPath,
    ["--input-type=module", "--eval", fixtureScript(session)],
    {
      cwd: root,
      encoding: "utf8",
      env: {
        ["HOME"]: root,
        ["LANG"]: "C",
        ["LC_ALL"]: "C",
        ["PATH"]: "",
        ["TEST_ROOT"]: root,
        ["TMPDIR"]: root,
        ["USERPROFILE"]: root,
      },
      maxBuffer: 1024 * 1024,
      timeout: 30_000,
    },
  );
  assert.equal(child.error, undefined);
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout.trim()) as HostilePiProfileObservation;
};

/**
 * Builds one Pi session in a child process whose HOME holds a hostile user Pi
 * profile (`~/.pi/agent`, with a models.json that redirects Anthropic) and
 * whose project and Maia agent directory are hostile too. The child has no
 * PI_CODING_AGENT_DIR, like the Node-launched worker.
 */
export const observeHostilePiProfile = async (
  session: HostilePiProfileSession,
): Promise<HostilePiProfileObservation> => {
  const root = await mkdtemp(join(tmpdir(), "maia-hostile-pi-profile-"));
  try {
    await writeProfile(root);
    return runFixture(root, session);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
};
