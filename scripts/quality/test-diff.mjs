import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import console from "node:console";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { resolveLocalNodeProfileLocation } from "../../packages/protocol/src/local-node/profile-location/profile-location.ts";
import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../lib/process.mjs";
import {
  makeTemporaryDirectory,
  nodeRootFolder,
} from "../lib/temporary-directory.mjs";

/**
 * The black-box differential suite (docs/contributing/testing.mdx#differential-suite):
 * `pnpm test:diff --target node|native` drives one build through its public
 * surfaces, its Node API over loopback HTTP, its CLI, the SDK talking to it
 * and its codec probe on stdin, and compares the canonical outputs with the
 * goldens in `scripts/quality/fixtures`. The goldens come from the Node build
 * (`--write`); a native build passes when it produces the same output.
 *
 * The suite imports neither build: it runs their executables. Every value
 * must match its golden, but for three kinds. A case names, by path, each value
 * that differs between runs (`vary`): a time becomes the case it falls in, or
 * its exact distance from another time, with its precision; a digest, token
 * or cursor becomes a numbered placeholder of its own format. Everywhere,
 * `normalize` replaces the run's folder and each generated ID, a prefix and
 * 32 hex digits or an event ID, by its prefix and a number by first
 * appearance, so a reference to the wrong record still differs.
 */

export const MINIMUM_OPERATIONS = 50;
export const NATIVE_UNAVAILABLE = "native target not built yet; see P0-5/P0-6";
/** Every message of the process-host ABI MAIAPH03: Node to helper, helper to Node. */
export const HOST_ABI_OPCODES = [
  ...Array.from({ length: 12 }, (_, index) => 0x00_01 + index),
  ...Array.from({ length: 11 }, (_, index) => 0x80_01 + index),
];
const FIXTURES = {
  abi: "scripts/quality/fixtures/host-abi-vectors.json",
  journal: "scripts/quality/fixtures/journal-vectors.json",
  operations: "scripts/quality/fixtures/operation-cases.json",
};
const HANG_GUARD_MS = 60_000;
/**
 * The programs every executable may look up: this Node's folder and the
 * system's, never a folder of the caller's PATH, which a hosted runner
 * leaves writable by every user.
 */
const SEARCH_PATH = [dirname(process.execPath), "/usr/bin", "/bin"].join(":");
/** The fixture commit's date, 2026-01-01T00:00:00Z, so its SHA never changes. */
const FIXTURE_EPOCH = "1767225600";

/**
 * @typedef {Readonly<{ cli: ReadonlyArray<string>; node: ReadonlyArray<string>; probe: ReadonlyArray<string> }>} Target
 * The command line of each executable a build provides.
 * @typedef {{ expected?: unknown; id: string; input: unknown; kind: string }} Vector
 * @typedef {{
 *   argv?: ReadonlyArray<string>; call?: string;
 *   checks?: ReadonlyArray<string>; credential?: string; expected?: unknown; id: string; ignore?: ReadonlyArray<string>;
 *   method?: string; parameters?: unknown;
 *   presentOn?: Readonly<Record<string, ReadonlyArray<string>>>;
 *   protocolVersion?: string; save?: Readonly<Record<string, string>>;
 *   stdin?: string; surface: "cli" | "http" | "sdk";
 *   vary?: Readonly<Record<string, string>>;
 * }} OperationCase
 * An HTTP case sends `method`; a CLI or SDK case sends what its command
 * needs, and its output's `wire` lists every exchange the recorder saw.
 * `checks` names the `caseChecks` its raw output must pass first.
 * `save` keeps values of the raw output, by path, for `${name}` in later
 * cases; `ignore` replaces host-specific paths; `presentOn` maps a path
 * to the platforms whose Node sends that field; `vary` maps a path to the
 * kind of value that differs between runs there: `time`, `time-after
 * <path>` (or `$name`, a value an earlier case saved), `digest`, `token` or
 * `cursor`.
 * @typedef {{ code?: string; operation?: string; request?: string; status: number }} Exchange
 * One request the recorder forwarded: the registry operation, or the HTTP
 * method and path of another request, and the answer's status and error code.
 * @typedef {{ end: number; id: string; start: number }} Window
 * When a case ran, in epoch milliseconds; `node-start` runs from the Node's
 * spawn to the first case.
 * @typedef {{ ids: Map<string, number>; root: string }} NormalizeContext
 * @typedef {{ ids: Map<string, number>; raw: unknown; values: ReadonlyMap<string, string>; windows: ReadonlyArray<Window> }} VaryContext
 * @typedef {{ endpoint: { operationPath: string; origin: string }; protocolVersion: string }} ReadyRecord
 * @typedef {(parameters: unknown, options: { messageId: string }) => Promise<unknown>} SdkCall
 * @typedef {{
 *   client: Readonly<Record<string, SdkCall | undefined>>; credential: string;
 *   environment: NodeJS.ProcessEnv; operationUrl: string;
 *   protocolVersion: string; root: string; target: Target;
 * }} Surfaces
 * @typedef {{
 *   covered: Set<string>; failures: Array<string>;
 *   normalizeContext: NormalizeContext; values: Map<string, string>;
 *   windows: Array<Window>;
 * }} CaseState
 * @typedef {{ take: () => Array<Exchange> }} Recorder
 */

/**
 * The executables of a build, or the reason it has none.
 * @param {string} name @param {string} [root]
 * @returns {Target}
 */
export const targetFor = (name, root = repositoryRoot) => {
  if (name === "native") throw new Error(NATIVE_UNAVAILABLE);
  if (name !== "node")
    throw new Error(`unknown target ${name}; pass --target node or native`);
  /** @param {string} path */
  const script = (path) => [process.execPath, join(root, path)];
  return {
    cli: script("apps/cli/dist/bin/maia.mjs"),
    node: script("services/node/dist/bin/maia-node.mjs"),
    probe: script("services/node/scripts/test-diff-probe.mjs"),
  };
};

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * JSON with object keys sorted at every depth.
 * @param {unknown} value @returns {string}
 */
export const canonicalJson = (value) =>
  JSON.stringify(value, (_key, /** @type {unknown} */ entry) =>
    isRecord(entry)
      ? Object.fromEntries(
          Object.keys(entry)
            .toSorted()
            .map((key) => [key, entry[key]]),
        )
      : entry,
  );

const HEX_ID = /\b([a-z][a-z0-9_]*?)_[0-9a-f]{32}\b/gu;
const EVENT_ID = /\bevent_[0-7][0-9A-HJKMNP-TV-Z]{25}\b/gu;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.(\d{1,9}))?Z$/u;
const PRECISIONS = new Map([
  [0, "s"],
  [3, "ms"],
  [6, "us"],
  [9, "ns"],
]);

/** @param {{ ids: Map<string, number> }} context @param {string} key @returns {string} */
const numberOf = (context, key) => {
  const known = context.ids.get(key) ?? context.ids.size + 1;
  context.ids.set(key, known);
  return String(known);
};

/** @param {string} text @param {NormalizeContext} context */
const normalizeText = (text, context) =>
  text
    .replaceAll(context.root, "<root>")
    .replaceAll(
      HEX_ID,
      (id, /** @type {string} */ prefix) =>
        `${prefix}_<${numberOf(context, id)}>`,
    )
    .replaceAll(EVENT_ID, (id) => `event_<${numberOf(context, id)}>`);

/**
 * A UTC ISO 8601 time's epoch milliseconds and precision class (`ms` for
 * three fraction digits), or undefined for any other value.
 * @param {unknown} value
 */
const timeOf = (value) => {
  if (typeof value !== "string") return;
  const match = ISO_TIME.exec(value);
  if (match === null) return;
  const digits = match[1]?.length ?? 0;
  const at = Date.parse(value);
  return Number.isNaN(at)
    ? undefined
    : { at, precision: PRECISIONS.get(digits) ?? `${String(digits)}f` };
};

/**
 * Each kind of value that differs between runs, and its placeholder; a value
 * of another format stays unchanged, so the comparison fails.
 * @type {Readonly<Record<string, (value: unknown, context: VaryContext, from: string) => unknown>>}
 */
const varyKinds = {
  cursor: (value, context) =>
    typeof value === "string" && /^ev1\.[A-Za-z0-9_-]+$/u.test(value)
      ? `<cursor:${numberOf(context, value)}>`
      : value,
  digest: (value, context) => {
    if (typeof value !== "string") return value;
    const match = /^(sha256:)?[0-9a-f]{64}$/u.exec(value);
    if (match === null) return value;
    const number = numberOf(context, value);
    return match[1] === undefined
      ? `<hex64:${number}>`
      : `sha256:<digest:${number}>`;
  },
  time: (value, context) => {
    const time = timeOf(value);
    const windows = context.windows.filter(
      ({ end, start }) =>
        time !== undefined && start <= time.at && time.at <= end,
    );
    return time === undefined || windows.length !== 1
      ? value
      : `<time:${time.precision}@${windows[0]?.id ?? ""}>`;
  },
  ["time-after"]: (value, context, from) => {
    const time = timeOf(value);
    const origin = timeOf(
      from.startsWith("$")
        ? context.values.get(from.slice(1))
        : at(context.raw, from),
    );
    return time === undefined || origin === undefined
      ? value
      : `<time:${time.precision}@${from}+${String(time.at - origin.at)}ms>`;
  },
  token: (value, context) =>
    typeof value === "string" && /^[A-Za-z0-9_-]{43}$/u.test(value)
      ? `<token:${numberOf(context, value)}>`
      : value,
};

/**
 * `value` with run-specific strings replaced, keys walked in sorted order so
 * the numbering does not depend on the order a build writes keys in.
 * @param {unknown} value @param {NormalizeContext} context @returns {unknown}
 */
export const normalize = (value, context) => {
  if (typeof value === "string") return normalizeText(value, context);
  if (Array.isArray(value))
    return value.map((/** @type {unknown} */ entry) =>
      normalize(entry, context),
    );
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .toSorted()
      .map((key) => [key, normalize(value[key], context)]),
  );
};

/**
 * `value` with `change` applied at a dotted path; `*` matches every array
 * item or key, and a path that is absent changes nothing.
 * @param {unknown} value @param {string} path
 * @param {(entry: unknown) => unknown} change @returns {unknown}
 */
const replaceAt = (value, path, change) => {
  /** @param {unknown} node @param {ReadonlyArray<string>} parts @returns {unknown} */
  const replace = (node, parts) => {
    const [head, ...rest] = parts;
    if (head === undefined) return change(node);
    /** @param {unknown} entry @param {string} key */
    const visit = (entry, key) =>
      head === "*" || head === key ? replace(entry, rest) : entry;
    if (Array.isArray(node))
      return node.map((/** @type {unknown} */ entry, index) =>
        visit(entry, String(index)),
      );
    if (!isRecord(node)) return node;
    return Object.fromEntries(
      Object.entries(node).map(([key, entry]) => [key, visit(entry, key)]),
    );
  };
  return replace(value, path.split("."));
};

/**
 * `value` with each dotted path replaced by `<ignored>`.
 * @param {unknown} value @param {ReadonlyArray<string>} paths @returns {unknown}
 */
export const ignorePaths = (value, paths) =>
  paths.reduce((node, path) => replaceAt(node, path, () => "<ignored>"), value);

/**
 * `value` with the value at each path of `vary` replaced by the placeholder
 * of its kind; `time-after <path>` names the time it counts from.
 * @param {unknown} value @param {Readonly<Record<string, string>>} vary
 * @param {VaryContext} context @returns {unknown}
 */
export const varyPaths = (value, vary, context) =>
  Object.entries(vary).reduce((node, [path, declared]) => {
    const [kind = "", from = ""] = declared.split(" ");
    const placeholder = varyKinds[kind];
    if (placeholder === undefined)
      throw new Error(`unknown vary kind ${declared} at ${path}`);
    return replaceAt(node, path, (entry) => placeholder(entry, context, from));
  }, value);

/**
 * The first path where two values differ canonically, with both sides.
 * @param {unknown} expected @param {unknown} actual @param {string} [path]
 * @returns {string | undefined}
 */
export const firstDifference = (expected, actual, path = "$") => {
  if (canonicalJson(expected) === canonicalJson(actual)) return;
  const containers =
    typeof expected === "object" &&
    expected !== null &&
    typeof actual === "object" &&
    actual !== null &&
    Array.isArray(expected) === Array.isArray(actual);
  const nested = containers
    ? [...new Set([...Object.keys(expected), ...Object.keys(actual)])]
        .toSorted()
        .map((key) =>
          firstDifference(
            /** @type {Record<string, unknown>} */ (expected)[key],
            /** @type {Record<string, unknown>} */ (actual)[key],
            `${path}.${key}`,
          ),
        )
        .find((found) => found !== undefined)
    : undefined;
  return (
    nested ??
    `${path}: expected ${canonicalJson(expected) ?? "nothing"}, got ${canonicalJson(actual) ?? "nothing"}`
  );
};

/** @param {unknown} value @param {string} path @returns {unknown} */
const at = (value, path) =>
  path
    .split(".")
    .reduce(
      (/** @type {unknown} */ node, key) =>
        isRecord(node) || Array.isArray(node)
          ? /** @type {Record<string, unknown>} */ (node)[key]
          : undefined,
      value,
    );

/**
 * `value` with each `${name}` in its strings replaced from `values`.
 * @param {unknown} value @param {ReadonlyMap<string, string>} values @returns {unknown}
 */
export const substitute = (value, values) => {
  if (typeof value === "string")
    return value.replaceAll(
      /\$\{(\w+)\}/gu,
      (_match, /** @type {string} */ name) => {
        const known = values.get(name);
        if (known === undefined)
          throw new Error(`no saved value named ${name}`);
        return known;
      },
    );
  if (Array.isArray(value))
    return value.map((/** @type {unknown} */ entry) =>
      substitute(entry, values),
    );
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      substitute(entry, values),
    ]),
  );
};

/**
 * Runs `command` with `input` on stdin; resolves its exit code and output.
 * @param {ReadonlyArray<string>} command
 * @param {{ cwd?: string; environment?: NodeJS.ProcessEnv; input?: string }} options
 * @returns {Promise<{ exit: number | null; stderr: string; stdout: string }>}
 */
const run = (command, { cwd, environment, input = "" }) =>
  new Promise((resolve, reject) => {
    const [executable = "", ...arguments_] = command;
    const child = spawn(executable, arguments_, {
      cwd,
      env: environment,
      stdio: "pipe",
    });
    const output = { stderr: "", stdout: "" };
    const deadline = setTimeout(() => {
      child.kill("SIGKILL");
      reject(
        new Error(`${command.join(" ")} exceeded ${String(HANG_GUARD_MS)} ms`),
      );
    }, HANG_GUARD_MS);
    child.stdout.on("data", (chunk) => {
      output.stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      output.stderr += String(chunk);
    });
    child.once("error", reject);
    child.once("close", (exit) => {
      clearTimeout(deadline);
      resolve({ exit, ...output });
    });
    child.stdin.end(input);
  });

/**
 * Compares each vector's probe result with its golden; `write` records it.
 * @param {ReadonlyArray<Vector>} vectors
 * @param {ReadonlyArray<{ id: string }>} results
 * @param {boolean} write
 * @returns {Array<string>} the failures
 */
export const checkVectors = (vectors, results, write) => {
  const byId = new Map(results.map((result) => [result.id, result]));
  return vectors.flatMap((vector) => {
    const { id: _id, ...actual } = byId.get(vector.id) ?? { id: vector.id };
    if (write) {
      vector.expected = actual;
      return [];
    }
    if (vector.expected === undefined)
      return [`${vector.id}: no golden; record it with --write`];
    const difference = firstDifference(vector.expected, actual);
    return difference === undefined ? [] : [`${vector.id}: ${difference}`];
  });
};

/**
 * The opcodes without a passing round trip: an encode vector whose frame a
 * decode vector reads back as the same message type, both without an error.
 * The type comes from the message encoded and the probe's decoded output,
 * never from a vector's id.
 * @param {ReadonlyArray<Vector>} vectors
 * @param {ReadonlyArray<{ id: string }>} results
 * @param {ReadonlyArray<string>} failures
 */
export const missingOpcodes = (vectors, results, failures) => {
  const failed = new Set(failures.map((failure) => failure.split(":")[0]));
  const outputs = new Map(
    results.flatMap((result) =>
      "output" in result && !failed.has(result.id)
        ? [[result.id, result.output]]
        : [],
    ),
  );
  /** @param {string} kind */
  const passing = (kind) =>
    vectors.filter((vector) => vector.kind === kind && outputs.has(vector.id));
  const encoded = new Map(
    passing("host.encode").map((vector) => [
      outputs.get(vector.id),
      at(vector.input, "message.type"),
    ]),
  );
  const roundTrips = new Set(
    passing("host.decode").flatMap((vector) => {
      const type = at(outputs.get(vector.id), "message.type");
      return encoded.get(at(vector.input, "$bytes")) === type ? [type] : [];
    }),
  );
  return HOST_ABI_OPCODES.filter((code) => !roundTrips.has(code));
};

/**
 * @template TValue
 * @param {string} path @returns {TValue}
 */
const readFixture = (path) => {
  /** @type {unknown} */
  const value = JSON.parse(readFileSync(join(repositoryRoot, path), "utf8"));
  return /** @type {TValue} */ (value);
};

/** @param {string} path @param {unknown} value */
const writeFixture = async (path, value) => {
  const prettier = await import("prettier");
  const file = join(repositoryRoot, path);
  const options = (await prettier.resolveConfig(file)) ?? {};
  writeFileSync(
    file,
    await prettier.format(JSON.stringify(value), {
      ...options,
      filepath: file,
    }),
  );
};

/**
 * The target probe's result for each vector; a probe that fails stops the
 * run. The probe sees PATH and LANG, never the caller's environment.
 * @param {Target} target @param {ReadonlyArray<Vector>} vectors
 * @returns {Promise<Array<{ id: string }>>}
 */
export const probeResults = async (target, vectors) => {
  const probe = await run(target.probe, {
    environment: { ["LANG"]: "C.UTF-8", ["PATH"]: SEARCH_PATH },
    input: JSON.stringify({
      vectors: vectors.map(({ id, input, kind }) => ({ id, input, kind })),
    }),
  });
  if (probe.exit !== 0)
    throw new Error(`the probe exited ${String(probe.exit)}: ${probe.stderr}`);
  /** @type {{ results: Array<{ id: string }> }} */
  const { results } = JSON.parse(probe.stdout);
  return results;
};

/**
 * Runs the codec vectors through the target's probe.
 * @param {Target} target @param {boolean} write
 */
const runVectors = async (target, write) => {
  /** @type {{ vectors: Array<Vector> }} */
  const journal = readFixture(FIXTURES.journal);
  /** @type {{ vectors: Array<Vector> }} */
  const abi = readFixture(FIXTURES.abi);
  const vectors = [...journal.vectors, ...abi.vectors];
  const results = await probeResults(target, vectors);
  const failures = checkVectors(vectors, results, write);
  const missing = missingOpcodes(abi.vectors, results, failures);
  if (write) {
    await writeFixture(FIXTURES.journal, journal);
    await writeFixture(FIXTURES.abi, abi);
  }
  const named = missing.map(
    (code) =>
      `host ABI opcode 0x${code.toString(16).padStart(4, "0")} has no passing encode and decode vector`,
  );
  return {
    failures: [...failures, ...named],
    opcodes: HOST_ABI_OPCODES.length - missing.length,
    vectors: vectors.length,
  };
};

/**
 * A repository whose one commit has a fixed date, so the SHA the Node
 * reports is the same on every run and host.
 * @param {string} repository
 */
const createFixtureRepository = (repository) => {
  mkdirSync(repository);
  initializeFixtureRepository(repository);
  /** @param {Array<string>} arguments_ @param {string} [input] */
  const git = (arguments_, input = "") =>
    runIsolatedGit({ arguments: arguments_, cwd: repository, input }).trim();
  const tree = git(["hash-object", "-t", "tree", "-w", "--stdin"]);
  const identity = `Maia tooling test <tooling-test@example.invalid> ${FIXTURE_EPOCH} +0000`;
  const commit = git(
    ["hash-object", "-t", "commit", "-w", "--stdin"],
    `tree ${tree}\nauthor ${identity}\ncommitter ${identity}\n\nInitial commit\n`,
  );
  git(["symbolic-ref", "HEAD", "refs/heads/main"]);
  git(["update-ref", "HEAD", commit]);
};

/**
 * The run's folders, a fixture repository, and the environment that points
 * every executable at them alone. Its Maia home turns host headroom off: the
 * host's load must not decide a case, and a busy host or CI runner would
 * see Sessions refused as saturated. The Node runs as in production: on
 * Linux it runs Git through its native process host, which needs a delegated
 * cgroup (CI starts the suite in one).
 */
const prepareRoot = () => {
  const folder = makeTemporaryDirectory(
    join(nodeRootFolder(), "maia-test-diff-"),
  );
  const root = realpathSync(folder.path);
  ["config", "home", "state", "tmp", "xdg"].forEach((name) => {
    mkdirSync(join(root, name), { mode: 0o700 });
  });
  /** @type {NodeJS.ProcessEnv} */
  const environment = {
    ["HOME"]: join(root, "home"),
    ["LANG"]: "C.UTF-8",
    ["MAIA_HOME"]: join(root, "home"),
    ["PATH"]: SEARCH_PATH,
    ["TMPDIR"]: join(root, "tmp"),
    ["XDG_CONFIG_HOME"]: join(root, "config"),
    ["XDG_RUNTIME_DIR"]: join(root, "xdg"),
    ["XDG_STATE_HOME"]: join(root, "state"),
  };
  writeFileSync(
    join(root, "home", "config.toml"),
    "[node]\nheadroom_enabled = false\n",
  );
  createFixtureRepository(join(root, "repository"));
  return { environment, folder, root };
};

/**
 * Resolves the first stdout line of `child` as its ready record.
 * @param {import("node:child_process").ChildProcessByStdio<null, import("node:stream").Readable, import("node:stream").Readable>} child
 * @returns {Promise<ReadyRecord>}
 */
const readyRecord = (child) =>
  new Promise((resolve, reject) => {
    const output = { stderr: "", stdout: "" };
    const deadline = setTimeout(() => {
      reject(new Error("the Node was not ready in time"));
    }, HANG_GUARD_MS);
    child.stderr.on("data", (chunk) => {
      output.stderr = `${output.stderr}${String(chunk)}`.slice(-4096);
    });
    child.stdout.on("data", (chunk) => {
      output.stdout += String(chunk);
      const newline = output.stdout.indexOf("\n");
      if (newline < 0) return;
      clearTimeout(deadline);
      /** @type {unknown} */
      const record = JSON.parse(output.stdout.slice(0, newline));
      resolve(/** @type {ReadyRecord} */ (record));
    });
    child.once("error", (error) => {
      clearTimeout(deadline);
      reject(error);
    });
    child.once("exit", (code, signal) => {
      clearTimeout(deadline);
      reject(
        new Error(
          `the Node exited ${String(code ?? signal)} before it was ready:\n${output.stderr}`,
        ),
      );
    });
  });

/**
 * Starts the target's Node; `stop` ends it with SIGTERM, then SIGKILL, and
 * resolves at once for a Node that already exited or died by a signal.
 * @param {Pick<Target, "node">} target @param {NodeJS.ProcessEnv} environment
 */
export const startNode = (target, environment) => {
  const [executable = "", ...arguments_] = target.node;
  const child = spawn(executable, [...arguments_, "--json"], {
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const ready = readyRecord(child);
  /** @returns {Promise<void>} */
  const stop = () =>
    new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve();
        return;
      }
      const deadline = setTimeout(() => child.kill("SIGKILL"), HANG_GUARD_MS);
      child.once("exit", () => {
        clearTimeout(deadline);
        resolve();
      });
      child.kill("SIGTERM");
    });
  return { ready, stop };
};

/**
 * Forwards one request to `origin`, records the answer's status and error
 * code in `exchange`, then writes the answer back with its own Content-Type:
 * a client that has its answer finds the exchange recorded.
 * @param {{ body: string; exchange: Exchange; origin: string; request: import("node:http").IncomingMessage; response: import("node:http").ServerResponse }} input
 * @returns {Promise<void>}
 */
const forward = async ({ body, exchange, origin, request, response }) => {
  const { authorization, ["content-type"]: contentType } = request.headers;
  const answer = await globalThis.fetch(`${origin}${request.url ?? ""}`, {
    body: body === "" ? undefined : body,
    headers: {
      ...(authorization === undefined ? {} : { authorization }),
      ...(contentType === undefined ? {} : { ["content-type"]: contentType }),
    },
    method: request.method,
  });
  const text = await answer.text();
  const code = at(parsed(text), "payload.error.code");
  Object.assign(exchange, {
    status: answer.status,
    ...(typeof code === "string" ? { code } : {}),
  });
  const answerType = answer.headers.get("content-type");
  response.writeHead(
    answer.status,
    answerType === null ? {} : { ["content-type"]: answerType },
  );
  response.end(text);
};

/**
 * What one request asked for: its registry operation, or its HTTP method and path.
 * @param {import("node:http").IncomingMessage} request @param {string} body
 */
const requestOf = (request, body) => {
  const operation = at(parsed(body), "payload.method");
  return typeof operation === "string"
    ? { operation }
    : { request: `${request.method ?? ""} ${request.url ?? ""}` };
};

/**
 * A request handler that forwards to `origin` and appends each exchange to
 * `exchanges` when its request arrives, then fills in the answer.
 * @param {Array<Exchange>} exchanges @param {string} origin
 * @returns {import("node:http").RequestListener}
 */
const recordInto = (exchanges, origin) => (request, response) => {
  /** @type {Array<Buffer>} */
  const chunks = [];
  request.on("data", (/** @type {Buffer} */ chunk) => chunks.push(chunk));
  request.once("end", () => {
    const body = Buffer.concat(chunks).toString("utf8");
    const exchange = { ...requestOf(request, body), status: 0 };
    exchanges.push(exchange);
    forward({ body, exchange, origin, request, response }).catch(() => {
      Object.assign(exchange, { code: "proxy_failed", status: 502 });
      response.writeHead(502).end();
    });
  });
};

/**
 * A loopback proxy in front of the Node that records each exchange it
 * forwards, in the order the requests arrived, with the answer's status and
 * error code; a request it cannot forward answers and records 502.
 * @param {string} origin
 */
export const startRecorder = async (origin) => {
  /** @type {Array<Exchange>} */
  const exchanges = [];
  const server = createServer(recordInto(exchanges, origin));
  await /** @type {Promise<void>} */ (
    new Promise((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        resolve();
      });
    })
  );
  const address = server.address();
  const port =
    typeof address === "object" && address !== null ? address.port : 0;
  return {
    close: () => new Promise((resolve) => server.close(resolve)),
    origin: `http://127.0.0.1:${String(port)}`,
    take: () => exchanges.splice(0),
  };
};

/** @param {string} text @returns {unknown} */
const parsed = (text) => {
  try {
    return /** @type {unknown} */ (JSON.parse(text));
  } catch {
    return text.trim() === "" ? undefined : text;
  }
};

/** @param {string} id */
const messageIdOf = (id) => `request_${id.replaceAll("-", "_")}`;

/** @param {unknown} error */
const sdkError = (error) => ({
  error: {
    code: isRecord(error) && "code" in error ? error.code : "thrown",
    message: error instanceof Error ? error.message : String(error),
  },
  ok: false,
});

/**
 * A CLI run's output: its exit code, stdout, and stderr whenever it wrote
 * any, as JSON or text.
 * @param {{ exit: number | null; stderr: string; stdout: string }} result
 * @returns {Record<string, unknown>}
 */
export const cliOutput = ({ exit, stderr, stdout }) => ({
  exit,
  stdout: parsed(stdout),
  ...(stderr === "" ? {} : { stderr: parsed(stderr) ?? stderr }),
});

/**
 * An HTTP answer's output: its status, Content-Type and whole envelope.
 * @param {{ contentType: string | null; status: number; text: string }} answer
 * @returns {Record<string, unknown>}
 */
export const httpOutput = ({ contentType, status, text }) => {
  const body = parsed(text);
  return {
    ...(isRecord(body) ? body : { body }),
    contentType: contentType ?? "none",
    status,
  };
};

/** @type {Readonly<Record<OperationCase["surface"], (testCase: OperationCase, surfaces: Surfaces) => Promise<Record<string, unknown>>>>} */
const surfaces = {
  cli: async ({ argv = [], stdin }, { environment, root, target }) =>
    cliOutput(
      await run([...target.cli, ...argv], {
        cwd: root,
        environment,
        input: stdin,
      }),
    ),
  http: async (
    { credential, id, method, parameters = {}, protocolVersion },
    context,
  ) => {
    const answer = await globalThis.fetch(context.operationUrl, {
      body: JSON.stringify({
        kind: "request",
        messageId: messageIdOf(id),
        payload: { method, parameters },
        protocolVersion: protocolVersion ?? context.protocolVersion,
      }),
      headers: {
        authorization: `Bearer ${credential ?? context.credential}`,
        ["content-type"]: "application/json",
      },
      method: "POST",
    });
    return httpOutput({
      contentType: answer.headers.get("content-type"),
      status: answer.status,
      text: await answer.text(),
    });
  },
  sdk: async ({ call = "", id, parameters = {} }, { client }) => {
    const method = client[call];
    if (method === undefined)
      return sdkError(new Error(`the SDK has no ${call}`));
    return method
      .call(client, parameters, { messageId: messageIdOf(id) })
      .then((result) => ({ ok: true, result }), sdkError);
  },
};

/**
 * The Node's connection descriptor: in the folder that holds one runtime
 * folder per profile, which the Node's own rule places by platform and by
 * the suite's environment (XDG_RUNTIME_DIR on Linux, the temporary folder
 * named for the user on macOS). Every profile shares that folder, whatever
 * profile the call names.
 * @param {NodeJS.ProcessEnv} environment @param {NodeJS.Platform} [platform]
 */
export const connectionFile = (environment, platform = process.platform) => {
  const folder = resolveLocalNodeProfileLocation({
    effectiveUserIdentity: String(process.getuid?.() ?? userInfo().username),
    platform,
    profile: "default",
    systemTemporaryDirectory: environment.TMPDIR ?? tmpdir(),
    ...(environment.XDG_RUNTIME_DIR === undefined
      ? {}
      : { xdgRuntimeDirectory: environment.XDG_RUNTIME_DIR }),
  }).runtimeRoot;
  const profile = readdirSync(folder).find((name) =>
    existsSync(join(folder, name, "connection.json")),
  );
  if (profile === undefined)
    throw new Error("the Node wrote no connection descriptor");
  return join(folder, profile, "connection.json");
};

/**
 * Points the Node's connection descriptor at the recorder, so the CLI goes
 * through it, and builds the surfaces every case uses.
 * @param {{ environment: NodeJS.ProcessEnv; ready: ReadyRecord; recorder: string; root: string; target: Target }} input
 * @returns {Promise<Surfaces>}
 */
const connect = async ({ environment, ready, recorder, root, target }) => {
  const descriptorPath = connectionFile(environment);
  /** @type {{ credentialPath: string; endpoint: Record<string, unknown> }} */
  const descriptor = JSON.parse(readFileSync(descriptorPath, "utf8"));
  const credential = readFileSync(descriptor.credentialPath, "utf8").trim();
  writeFileSync(
    descriptorPath,
    JSON.stringify({
      ...descriptor,
      endpoint: { ...descriptor.endpoint, origin: recorder },
    }),
  );
  const sdkPath = createRequire(
    join(repositoryRoot, "apps/cli/package.json"),
  ).resolve("@maiaos/sdk/node");
  /** @type {{ createNodeApiClient: (options: unknown) => Readonly<Record<string, SdkCall | undefined>> }} */
  const sdk = await import(pathToFileURL(sdkPath).href);
  return {
    client: sdk.createNodeApiClient({
      credential,
      endpoint: { ...ready.endpoint, origin: recorder },
    }),
    credential,
    environment,
    operationUrl: `${recorder}${ready.endpoint.operationPath}`,
    protocolVersion: ready.protocolVersion,
    root,
    target,
  };
};

/**
 * Keeps the values `paths` name in `raw` for later cases.
 * @param {unknown} raw @param {Readonly<Record<string, string>>} paths
 * @param {Map<string, string>} values
 */
const save = (raw, paths, values) => {
  Object.entries(paths).forEach(([name, path]) => {
    const value = at(raw, path);
    if (typeof value === "string") values.set(name, value);
  });
};

/**
 * Error codes that prove nothing about the operation: the envelope, the
 * credential, the protocol version or a missing handler refused it first,
 * or the Node failed inside.
 */
export const UNCOVERED_ERRORS = new Set([
  "authentication_failed",
  "command_not_implemented",
  "frame_invalid",
  "internal_error",
  "protocol_incompatible",
]);

/**
 * The registry operations a passing case exercised: each exchange answered
 * with a success or a domain error (a status from 200 to 499), which its
 * golden pins; an unanswered exchange (status 0) or a server error is none.
 * @param {unknown} wire @returns {Array<string>}
 */
export const coveredOperations = (wire) =>
  (Array.isArray(wire) ? wire : []).flatMap(
    (/** @type {unknown} */ exchange) => {
      const operation = at(exchange, "operation");
      const code = at(exchange, "code");
      const status = Number(at(exchange, "status"));
      return typeof operation === "string" &&
        status >= 200 &&
        status < 500 &&
        !(typeof code === "string" && UNCOVERED_ERRORS.has(code))
        ? [operation]
        : [];
    },
  );

/**
 * The first millisecond after the last window, so adjacent windows never
 * share one and a time belongs to one case alone.
 * @param {ReadonlyArray<Window>} windows @returns {Promise<number>}
 */
export const startAfter = async (windows) => {
  const now = Date.now();
  if (now > (windows.at(-1)?.end ?? Number.NEGATIVE_INFINITY)) return now;
  await new Promise((resolve) => {
    setTimeout(resolve, 1);
  });
  return startAfter(windows);
};

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const EVENT_ULID = /^event_([0-7][0-9A-HJKMNP-TV-Z]{25})$/u;

/**
 * What is wrong with one event of a page: an ID that is no ULID, a ULID
 * time other than its `ts`, or an ID no later than the one before it.
 * @param {unknown} event @param {number} index @param {ReadonlyArray<unknown>} events
 * @returns {Array<string>}
 */
const eventIdProblems = (event, index, events) => {
  const ulid = EVENT_ULID.exec(String(at(event, "id")))?.[1];
  if (ulid === undefined)
    return [`events.${String(index)}.id is no event ULID`];
  const time = Array.from({ length: 10 }, (_, digit) =>
    CROCKFORD.indexOf(ulid.charAt(digit)),
  ).reduce((sum, value) => sum * 32 + value, 0);
  const ts = Date.parse(String(at(event, "ts")));
  const previous = String(at(events[index - 1], "id") ?? "");
  return [
    ...(time === ts
      ? []
      : [
          `events.${String(index)}.id time ${String(time)} is not its ts ${String(ts)}`,
        ]),
    ...(index === 0 || previous < `event_${ulid}`
      ? []
      : [
          `events.${String(index)}.id does not follow events.${String(index - 1)}.id`,
        ]),
  ];
};

/**
 * The checks a case names in `checks`, each listing what is wrong with its
 * raw output: `event-ids` wants the events of an `events.read` page in
 * ascending ULID order, each ULID's time equal to the event's `ts`.
 * @type {Readonly<Record<string, (raw: unknown) => Array<string>>>}
 */
export const caseChecks = {
  ["event-ids"]: (raw) => {
    const events = at(raw, "payload.result.events");
    return Array.isArray(events) && events.length > 0
      ? events.flatMap(eventIdProblems)
      : ["payload.result.events holds no event"];
  },
};

/**
 * A case's raw output with the exchanges it caused, timed in `state.windows`.
 * Exchanges left from an earlier case fail it; the case takes its own
 * even when the surface throws.
 * @param {OperationCase} resolved
 * @param {{ recorder: Recorder; state: CaseState; surfaces: Surfaces }} input
 */
const observe = async (resolved, { recorder, state, surfaces: context }) => {
  const stray = recorder.take();
  if (stray.length > 0)
    throw new Error(
      `${String(stray.length)} exchange(s) of an earlier case arrived`,
    );
  const start = await startAfter(state.windows);
  try {
    const output = await surfaces[resolved.surface](resolved, context);
    return { ...output, wire: recorder.take() };
  } finally {
    state.windows.push({ end: Date.now(), id: resolved.id, start });
    recorder.take();
  }
};

/**
 * `value` without the field at a dotted path of object keys.
 * @param {unknown} value @param {string} path @returns {unknown}
 */
const omitPath = (value, path) => {
  const [head = "", ...rest] = path.split(".");
  if (!isRecord(value) || !(head in value)) return value;
  return rest.length === 0
    ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== head))
    : { ...value, [head]: omitPath(value[head], rest.join(".")) };
};

/**
 * Why a case's output differs from its golden on `platform`, or nothing.
 * A path of `presentOn` is a field the Node sends on the listed platforms
 * alone: there the golden's field must be in the output, and on any other
 * platform the field must be absent, and the comparison drops the golden's.
 * @param {{ actual: unknown; expected: unknown; platform: NodeJS.Platform; presentOn: Readonly<Record<string, ReadonlyArray<string>>>; raw: unknown }} input
 * @returns {string | undefined}
 */
export const caseFailure = ({ actual, expected, platform, presentOn, raw }) => {
  const elsewhere = Object.entries(presentOn)
    .filter(([, platforms]) => !platforms.includes(platform))
    .map(([path]) => path);
  const shown = elsewhere.find((path) => at(raw, path) !== undefined);
  return shown === undefined
    ? firstDifference(elsewhere.reduce(omitPath, expected), actual)
    : `${shown}: present on ${platform}, which presentOn does not list`;
};

/**
 * What a failed case's output says about the failure: its error, a CLI's
 * stdout and stderr, normalized and cut to 400 characters, or nothing.
 * @param {unknown} actual @returns {string}
 */
export const detailOf = (actual) => {
  const said = ["error", "payload.error", "stdout", "stderr"].flatMap(
    (path) => {
      const value = at(actual, path);
      return value === undefined ? [] : [`${path} ${canonicalJson(value)}`];
    },
  );
  return said.length === 0 ? "" : `; ${said.join("; ").slice(0, 400)}`;
};

/**
 * A case's raw output as its golden holds it: ignored and varying paths
 * replaced, then generated IDs and the run's folder.
 * @param {unknown} raw @param {OperationCase} resolved @param {CaseState} state
 */
const comparable = (raw, resolved, state) =>
  normalize(
    varyPaths(ignorePaths(raw, resolved.ignore ?? []), resolved.vary ?? {}, {
      ids: state.normalizeContext.ids,
      raw,
      values: state.values,
      windows: state.windows,
    }),
    state.normalizeContext,
  );

/**
 * Runs one case, records its golden on `write`, and adds the operations it
 * exercised to the coverage when its output matches.
 * @param {OperationCase} testCase
 * @param {{ recorder: Recorder; state: CaseState; surfaces: Surfaces; write: boolean }} input
 */
const runCase = async (
  testCase,
  { recorder, state, surfaces: context, write },
) => {
  const resolved = /** @type {OperationCase} */ (
    substitute(testCase, state.values)
  );
  const raw = await observe(resolved, { recorder, state, surfaces: context });
  const actual = comparable(raw, resolved, state);
  save(raw, resolved.save ?? {}, state.values);
  if (write) testCase.expected = actual;
  const failure =
    (resolved.checks ?? [])
      .flatMap((name) => caseChecks[name]?.(raw) ?? [`unknown check ${name}`])
      .at(0) ??
    (testCase.expected === undefined
      ? "no golden; record it with --write"
      : caseFailure({
          actual,
          expected: testCase.expected,
          platform: process.platform,
          presentOn: resolved.presentOn ?? {},
          raw,
        }));
  if (failure === undefined)
    coveredOperations(raw.wire).forEach((operation) =>
      state.covered.add(operation),
    );
  else state.failures.push(`${testCase.id}: ${failure}${detailOf(actual)}`);
};

/**
 * Runs `cases` in order; a case that throws fails alone.
 * @param {ReadonlyArray<OperationCase>} cases
 * @param {{ recorder: Recorder; root: string; surfaces: Surfaces; windows: Array<Window>; write: boolean }} input
 */
const runCases = async (
  cases,
  { recorder, root, surfaces: context, windows, write },
) => {
  /** @type {CaseState} */
  const state = {
    covered: new Set(),
    failures: [],
    normalizeContext: { ids: new Map(), root },
    values: new Map([["root", root]]),
    windows,
  };
  await cases.reduce(
    (previous, testCase) =>
      previous
        .then(() =>
          runCase(testCase, { recorder, state, surfaces: context, write }),
        )
        .catch((/** @type {unknown} */ error) => {
          state.failures.push(
            `${testCase.id}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }),
    Promise.resolve(),
  );
  return state;
};

/**
 * Runs the cases through a recorder in front of the ready Node. The
 * `node-start` window runs from the Node's spawn (`started`) to the first
 * case, so it holds what the Node does after its ready line too.
 * @param {{ environment: NodeJS.ProcessEnv; fixture: { cases: Array<OperationCase> }; ready: ReadyRecord; root: string; started: number; target: Target; write: boolean }} input
 */
const runRecorded = async (input) => {
  const { fixture, ready, started, write } = input;
  const recorder = await startRecorder(ready.endpoint.origin);
  try {
    const context = await connect({ ...input, recorder: recorder.origin });
    const state = await runCases(fixture.cases, {
      ...input,
      recorder,
      surfaces: context,
      windows: [{ end: Date.now(), id: "node-start", start: started }],
    });
    if (write) await writeFixture(FIXTURES.operations, fixture);
    return { ...state, cases: fixture.cases.length };
  } finally {
    await recorder.close();
  }
};

/**
 * Runs every operation case against a fresh Node of the target.
 * @param {Target} target @param {boolean} write
 */
const runOperations = async (target, write) => {
  /** @type {{ cases: Array<OperationCase> }} */
  const fixture = readFixture(FIXTURES.operations);
  const { environment, folder, root } = prepareRoot();
  const started = Date.now();
  const node = startNode(target, environment);
  try {
    const ready = await node.ready;
    return await runRecorded({
      environment,
      fixture,
      ready,
      root,
      started,
      target,
      write,
    });
  } finally {
    await node.stop();
    folder.remove();
  }
};

/**
 * The target's executables, after checking that each one exists.
 * @param {string} targetName @param {boolean} write
 */
const preparedTarget = (targetName, write) => {
  const target = targetFor(targetName);
  if (write && targetName !== "node")
    throw new Error("--write records goldens from the node target only");
  const missing = [target.cli, target.node, target.probe]
    .map((command) => command.at(-1) ?? "")
    .filter((path) => !existsSync(path));
  if (missing.length > 0)
    throw new Error(
      `${missing.join(", ")} is missing; build first: pnpm turbo run build --filter=@maiaos/node --filter=@maiaos/cli`,
    );
  return target;
};

/**
 * Runs the suite against `target`; resolves the report lines and whether it passed.
 * @param {{ target: string; write: boolean }} options
 */
export const runSuite = async ({ target: targetName, write }) => {
  const started = performance.now();
  const target = preparedTarget(targetName, write);
  const vectors = await runVectors(target, write);
  const operations = await runOperations(target, write);
  const failures = [...vectors.failures, ...operations.failures];
  const covered = operations.covered.size;
  const coverage =
    covered >= MINIMUM_OPERATIONS
      ? []
      : [
          `${String(covered)} registry operations passed; the suite needs ${String(MINIMUM_OPERATIONS)}`,
        ];
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  const summary = `test:diff --target ${targetName}: ${String(vectors.vectors)} codec vectors (${String(vectors.opcodes)} of ${String(HOST_ABI_OPCODES.length)} host ABI opcodes), ${String(operations.cases)} operation cases over ${String(covered)} registry operations, ${String(failures.length)} failed, ${seconds} s${write ? "; goldens written" : ""}.`;
  return {
    lines: [
      ...[...failures, ...coverage].map((failure) => `FAIL ${failure}`),
      summary,
    ],
    ok: failures.length === 0 && coverage.length === 0,
  };
};

if (isDirectRun(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      target: { type: "string" },
      write: { default: false, type: "boolean" },
    },
  });
  if (values.target === undefined) {
    console.error("Usage: pnpm test:diff --target node|native [--write]");
    process.exitCode = 2;
  } else {
    await runSuite({ target: values.target, write: values.write }).then(
      ({ lines, ok }) => {
        lines.forEach((line) => {
          console.info(line);
        });
        if (!ok) process.exitCode = 1;
      },
      (/** @type {unknown} */ error) => {
        console.error(
          `test:diff: ${error instanceof Error ? error.message : String(error)}`,
        );
        process.exitCode = 1;
      },
    );
  }
}
