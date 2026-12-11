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
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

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
 * The suite imports neither build: it runs their executables. A response is
 * compared after `normalize` replaces what differs between runs (times near
 * the run, generated IDs, their digests and cursors, the run's folder) with
 * placeholders numbered by first appearance.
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
const DAY_MS = 86_400_000;
/** The fixture commit's date, 2026-01-01T00:00:00Z, so its SHA never changes. */
const FIXTURE_EPOCH = "1767225600";

/**
 * @typedef {Readonly<{ cli: ReadonlyArray<string>; node: ReadonlyArray<string>; probe: ReadonlyArray<string> }>} Target
 * The command line of each executable a build provides.
 * @typedef {{ expected?: unknown; id: string; input: unknown; kind: string }} Vector
 * @typedef {{
 *   argv?: ReadonlyArray<string>; call?: string; credential?: string;
 *   expected?: unknown; id: string; ignore?: ReadonlyArray<string>;
 *   method?: string; operations?: ReadonlyArray<string>; parameters?: unknown;
 *   protocolVersion?: string; save?: Readonly<Record<string, string>>;
 *   stdin?: string; surface: "cli" | "http" | "sdk";
 * }} OperationCase
 * `operations` names what a CLI or SDK case must send; an HTTP case sends
 * `method`. `save` keeps values of the raw output, by path, for `${name}`
 * in later cases; `ignore` replaces host-specific paths before comparing.
 * @typedef {{ ids: Map<string, number>; now: number; root: string }} NormalizeContext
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
 * }} CaseState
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
const DIGEST = /\b(?:sha256:)?[0-9a-f]{64}\b/gu;
const TIME = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z\b/gu;

/** @param {NormalizeContext} context @param {string} key @returns {string} */
const numberOf = (context, key) => {
  const known = context.ids.get(key) ?? context.ids.size + 1;
  context.ids.set(key, known);
  return String(known);
};

/** @param {string} text @param {NormalizeContext} context */
const normalizeText = (text, context) => {
  if (/^ev1\.[A-Za-z0-9_-]+$/u.test(text))
    return `<cursor:${numberOf(context, text)}>`;
  if (
    /^[A-Za-z0-9_-]{43}$/u.test(text) &&
    !/^[a-z_]+_[0-9a-f]{32}$/u.test(text)
  )
    return "<token>";
  return text
    .replaceAll(context.root, "<root>")
    .replaceAll(TIME, (time) =>
      Math.abs(Date.parse(time) - context.now) < DAY_MS ? "<time>" : time,
    )
    .replaceAll(
      HEX_ID,
      (id, /** @type {string} */ prefix) =>
        `${prefix}_<${numberOf(context, id)}>`,
    )
    .replaceAll(EVENT_ID, (id) => `event_<${numberOf(context, id)}>`)
    .replaceAll(DIGEST, (digest) => `<sha256:${numberOf(context, digest)}>`);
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
 * `value` with each dotted path replaced by `<ignored>`; `*` matches every
 * array item or key.
 * @param {unknown} value @param {ReadonlyArray<string>} paths @returns {unknown}
 */
export const ignorePaths = (value, paths) => {
  /** @param {unknown} node @param {ReadonlyArray<string>} parts @returns {unknown} */
  const replace = (node, parts) => {
    const [head, ...rest] = parts;
    if (head === undefined) return "<ignored>";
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
  return paths.reduce((node, path) => replace(node, path.split(".")), value);
};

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
 * The opcodes that lack a passing encode and decode vector; a vector names
 * its opcode in its id, as `0x8001`.
 * @param {ReadonlyArray<Vector>} vectors @param {ReadonlyArray<string>} failures
 */
export const missingOpcodes = (vectors, failures) => {
  const failed = new Set(failures.map((failure) => failure.split(":")[0]));
  /** @param {string} kind */
  const covered = (kind) =>
    new Set(
      vectors
        .filter((vector) => vector.kind === kind && !failed.has(vector.id))
        .map((vector) => /0x([0-9A-F]{4})/u.exec(vector.id)?.[1] ?? "")
        .map((hex) => Number.parseInt(hex, 16)),
    );
  const encoded = covered("host.encode");
  const decoded = covered("host.decode");
  return HOST_ABI_OPCODES.filter(
    (code) => !encoded.has(code) || !decoded.has(code),
  );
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
 * The target probe's result for each vector; a probe that fails stops the run.
 * @param {Target} target @param {ReadonlyArray<Vector>} vectors
 * @returns {Promise<Array<{ id: string }>>}
 */
const probeResults = async (target, vectors) => {
  const probe = await run(target.probe, {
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
  const missing = missingOpcodes(abi.vectors, failures);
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
 * see Sessions refused as saturated.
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
    ["PATH"]: process.env.PATH ?? "",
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
    child.once("exit", (code) => {
      clearTimeout(deadline);
      reject(
        new Error(
          `the Node exited ${String(code)} before it was ready:\n${output.stderr}`,
        ),
      );
    });
  });

/**
 * Starts the target's Node; `stop` ends it with SIGTERM, then SIGKILL.
 * @param {Target} target @param {NodeJS.ProcessEnv} environment
 */
const startNode = (target, environment) => {
  const [executable = "", ...arguments_] = target.node;
  const child = spawn(executable, [...arguments_, "--json"], {
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const ready = readyRecord(child);
  /** @returns {Promise<void>} */
  const stop = () =>
    new Promise((resolve) => {
      if (child.exitCode !== null) {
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
 * Forwards one request to `origin` and writes the answer back.
 * @param {{ body: string; origin: string; request: import("node:http").IncomingMessage; response: import("node:http").ServerResponse }} exchange
 */
const forward = async ({ body, origin, request, response }) => {
  const { authorization, ["content-type"]: contentType } = request.headers;
  const answer = await globalThis.fetch(`${origin}${request.url ?? ""}`, {
    body: body === "" ? undefined : body,
    headers: {
      ...(authorization === undefined ? {} : { authorization }),
      ...(contentType === undefined ? {} : { ["content-type"]: contentType }),
    },
    method: request.method,
  });
  response.writeHead(answer.status, { ["content-type"]: "application/json" });
  response.end(await answer.text());
};

/**
 * A loopback proxy in front of the Node that records the method of each
 * operation it forwards, so a case proves which operations it reached.
 * @param {string} origin
 */
const startRecorder = async (origin) => {
  const sent = { methods: /** @type {Array<string>} */ ([]) };
  const server = createServer((request, response) => {
    /** @type {Array<Buffer>} */
    const chunks = [];
    request.on("data", (/** @type {Buffer} */ chunk) => chunks.push(chunk));
    request.once("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const method = at(parsed(body), "payload.method");
      if (typeof method === "string") sent.methods.push(method);
      forward({ body, origin, request, response }).catch(() => {
        response.writeHead(502).end();
      });
    });
  });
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
    take: () => sent.methods.splice(0),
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

/** @type {Readonly<Record<OperationCase["surface"], (testCase: OperationCase, surfaces: Surfaces) => Promise<unknown>>>} */
const surfaces = {
  cli: async ({ argv = [], stdin }, { environment, root, target }) => {
    const result = await run([...target.cli, ...argv], {
      cwd: root,
      environment,
      input: stdin,
    });
    const stderr = parsed(result.stderr);
    return {
      exit: result.exit,
      stdout: parsed(result.stdout),
      ...(isRecord(stderr) ? { stderr } : {}),
    };
  },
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
    const body = parsed(await answer.text());
    return {
      payload: at(body, "payload"),
      protocolVersion: at(body, "protocolVersion"),
      status: answer.status,
    };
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

/** @param {string} root */
const connectionFile = (root) => {
  const folder = join(root, "xdg", "maia");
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
  const descriptorPath = connectionFile(root);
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
 * Why a case failed, or undefined when it passed.
 * @param {{ actual: unknown; expected: unknown; operations: ReadonlyArray<string>; sent: ReadonlyArray<string> }} outcome
 */
const failureOf = ({ actual, expected, operations, sent }) => {
  const unsent = operations.filter((operation) => !sent.includes(operation));
  if (unsent.length > 0) return `never sent ${unsent.join(", ")}`;
  return expected === undefined
    ? "no golden; record it with --write"
    : firstDifference(expected, actual);
};

/**
 * Runs one case, records its golden on `write`, and adds its operations to
 * the coverage when its output matches and no schema refused it.
 * @param {OperationCase} testCase
 * @param {{ recorder: { take: () => Array<string> }; state: CaseState; surfaces: Surfaces; write: boolean }} input
 */
const runCase = async (
  testCase,
  { recorder, state, surfaces: context, write },
) => {
  const resolved = /** @type {OperationCase} */ (
    substitute(testCase, state.values)
  );
  const raw = await surfaces[resolved.surface](resolved, context);
  const sent = recorder.take();
  save(raw, resolved.save ?? {}, state.values);
  const actual = normalize(
    ignorePaths(raw, resolved.ignore ?? []),
    state.normalizeContext,
  );
  if (write) testCase.expected = actual;
  const operations =
    resolved.method === undefined
      ? (resolved.operations ?? [])
      : [resolved.method];
  const failure = failureOf({
    actual,
    expected: testCase.expected,
    operations,
    sent,
  });
  if (failure !== undefined) state.failures.push(`${testCase.id}: ${failure}`);
  else if (!canonicalJson(raw).includes('"code":"frame_invalid"'))
    operations.forEach((operation) => state.covered.add(operation));
};

/**
 * Runs `cases` in order; a case that throws fails alone.
 * @param {ReadonlyArray<OperationCase>} cases
 * @param {{ recorder: { take: () => Array<string> }; root: string; surfaces: Surfaces; write: boolean }} input
 */
const runCases = async (
  cases,
  { recorder, root, surfaces: context, write },
) => {
  /** @type {CaseState} */
  const state = {
    covered: new Set(),
    failures: [],
    normalizeContext: { ids: new Map(), now: Date.now(), root },
    values: new Map([["root", root]]),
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
 * Runs the cases through a recorder in front of the ready Node.
 * @param {{ environment: NodeJS.ProcessEnv; fixture: { cases: Array<OperationCase> }; ready: ReadyRecord; root: string; target: Target; write: boolean }} input
 */
const runRecorded = async ({
  environment,
  fixture,
  ready,
  root,
  target,
  write,
}) => {
  const recorder = await startRecorder(ready.endpoint.origin);
  try {
    const context = await connect({
      environment,
      ready,
      recorder: recorder.origin,
      root,
      target,
    });
    const state = await runCases(fixture.cases, {
      recorder,
      root,
      surfaces: context,
      write,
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
  const node = startNode(target, environment);
  try {
    const ready = await node.ready;
    return await runRecorded({
      environment,
      fixture,
      ready,
      root,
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
