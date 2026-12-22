import { join } from "node:path";

import type { ConnectionExecutor } from "@maiaos/protocol";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Duration, Effect, Option, Stream } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";

import {
  judgeWorkerPrompt,
  PROMPT_INPUT_ARGUMENTS,
  SENTINEL_SKILL,
  SENTINEL_SKILL_NAME,
  type WorkerPromptCheck,
} from "./codex-prompt.js";
import { readCliConfigFile } from "./config-file.js";
import {
  CLAUDE,
  CODEX,
  type Context,
  type DetectOptions,
  INHERITED_KEYS,
  locate,
  MAX_OUTPUT_BYTES,
  onNodePath,
  type Run,
  type SessionCli,
  type Vendor,
  type VendorCliInput,
  type VendorCliProbe,
} from "./locate.js";
import {
  type EndpointReading,
  parseVersion,
  type VendorAuth,
} from "./parse.js";

const bounded = <TError>(stream: Stream.Stream<Uint8Array, TError>) =>
  stream.pipe(
    Stream.runFold(
      () => Buffer.alloc(0),
      (collected: Buffer, chunk: Uint8Array) =>
        collected.byteLength >= MAX_OUTPUT_BYTES
          ? collected
          : Buffer.concat([collected, chunk]).subarray(0, MAX_OUTPUT_BYTES),
    ),
    Effect.map((bytes) => bytes.toString("utf8")),
  );

/** The exact environment, no stdin, and a hard kill half a second after a stop. */
const command = (
  context: Context,
  path: string,
  arguments_: readonly string[],
) =>
  ChildProcess.make(path, [...arguments_], {
    cwd: context.home ?? "/",
    env: context.environment,
    extendEnv: false,
    forceKillAfter: Duration.millis(500),
    stderr: "pipe",
    stdin: "ignore",
    stdout: "pipe",
  });

/** One bounded command; a timeout or spawn failure reads as none, and the scope ends the process. */
const run = (
  context: Context,
  path: string,
  arguments_: readonly string[],
): Effect.Effect<Option.Option<Run>> =>
  Effect.gen(function* () {
    const handle = yield* context.spawner.spawn(
      command(context, path, arguments_),
    );
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [bounded(handle.stdout), bounded(handle.stderr), handle.exitCode],
      { concurrency: "unbounded" },
    );
    return {
      exitCode: Number(exitCode),
      output: `${stdout}\n${stderr}`,
      stdout,
    };
  }).pipe(
    Effect.scoped,
    Effect.timeoutOption(context.timeout),
    Effect.orElseSucceed(() => Option.none<Run>()),
  );

const NO_ENDPOINT: EndpointReading = { kind: "none" };
const UNREADABLE: EndpointReading = { kind: "unreadable" };

/** A missing config means the vendor's own sign-in; one Maia cannot read reads as unknown. */
const readEndpoint = (
  context: Context,
  vendor: Vendor,
): Effect.Effect<EndpointReading> => {
  if (context.home === undefined) return Effect.succeed(NO_ENDPOINT);
  const path = join(context.home, ...vendor.config);
  return context.fileSystem.exists(path).pipe(
    Effect.flatMap((exists) =>
      exists
        ? Effect.map(
            readCliConfigFile(path),
            Option.match({
              onNone: () => UNREADABLE,
              onSome: vendor.readEndpoint,
            }),
          )
        : Effect.succeed(NO_ENDPOINT),
    ),
    Effect.orElseSucceed(() => UNREADABLE),
  );
};

const signInWith = (
  signIn: VendorAuth,
  reading: EndpointReading,
): Pick<VendorCliProbe, "accountKind" | "auth" | "endpoint"> => {
  if (reading.kind === "endpoint")
    return {
      ...signIn,
      auth: "custom-endpoint",
      endpoint: reading.endpoint,
    };
  return reading.kind === "unreadable" ? { auth: "unknown" } : signIn;
};

const parsedVersion = (vendor: Vendor, version: Option.Option<Run>) =>
  Option.flatMap(version, (result) =>
    Option.fromNullishOr(
      result.exitCode === 0 ? vendor.versionOf(result.stdout) : undefined,
    ),
  );

/** Whether `path` itself is a regular file, never a symlink to one. */
const isRegularFile = (context: Context, path: string) =>
  context.fileSystem.lstat(path).pipe(
    Effect.map((info) => info.type === "File"),
    Effect.orElseSucceed(() => false),
  );

/**
 * The version `--version` of the Codex at `path` prints, within the deadline.
 * A symlink at `path` reads as none and never runs: the plan vouched for the
 * file at `path`, not for what a link names.
 */
export const codexVersionAt = (context: Context, path: string) =>
  Effect.flatMap(isRegularFile(context, path), (regular) =>
    regular
      ? Effect.map(run(context, path, ["--version"]), (version) =>
          parsedVersion(CODEX, version),
        )
      : Effect.succeed(Option.none<string>()),
  );

const versionOf = (vendor: Vendor, version: Option.Option<Run>) =>
  Option.match(parsedVersion(vendor, version), {
    onNone: () => ({}),
    onSome: (value) => ({ version: value }),
  });

/**
 * One render in its own temporary home holding the sentinel Skill and nothing
 * else: no user configuration, Skills or sign-in, and the home folder of the
 * person running the Node is never read or written.
 */
const renderPrompt = (
  context: Context,
  path: string,
  render: { readonly home: string; readonly overrides: readonly string[] },
) =>
  Effect.gen(function* () {
    const { home, overrides } = render;
    const codexHome = join(home, ".codex");
    const skill = join(codexHome, "skills", SENTINEL_SKILL_NAME);
    yield* context.fileSystem.makeDirectory(skill, { recursive: true });
    yield* context.fileSystem.writeFileString(
      join(skill, "SKILL.md"),
      SENTINEL_SKILL,
    );
    const isolated: Context = {
      ...context,
      environment: {
        ...context.environment,
        ["CODEX_HOME"]: codexHome,
        ["HOME"]: home,
      },
      home,
    };
    return yield* run(isolated, path, [
      ...PROMPT_INPUT_ARGUMENTS,
      ...overrides,
    ]);
  });

/**
 * Whether Codex still honours the keys that cut a worker's prompt: a control
 * render without them and a worker render with them, side by side.
 */
const checkWorkerPrompt = (
  context: Context,
  path: string,
): Effect.Effect<WorkerPromptCheck> =>
  Effect.gen(function* () {
    const root = yield* context.fileSystem.makeTempDirectoryScoped({
      prefix: "maia-codex-prompt-",
    });
    const [control, worker] = yield* Effect.all(
      [
        renderPrompt(context, path, {
          home: join(root, "control"),
          overrides: [],
        }),
        renderPrompt(context, path, {
          home: join(root, "worker"),
          overrides: context.codexWorkerPromptArguments,
        }),
      ],
      { concurrency: "unbounded" },
    );
    return judgeWorkerPrompt(control, worker);
  }).pipe(
    Effect.scoped,
    Effect.orElseSucceed((): WorkerPromptCheck => "inconclusive"),
  );

type ProbeTarget = {
  readonly found: { readonly onNodePath: boolean; readonly path: string };
  readonly options: DetectOptions;
};

const versionOnly = Effect.fn("VendorCli.versionOnly")(function* (
  context: Context,
  vendor: Vendor,
  found: ProbeTarget["found"],
) {
  const version = yield* run(context, found.path, ["--version"]);
  return {
    auth: "unknown",
    binary: { found: true, ...found, ...versionOf(vendor, version) },
  } satisfies VendorCliProbe;
});

const probeBinary = Effect.fn("VendorCli.probeBinary")(function* (
  context: Context,
  vendor: Vendor,
  { found, options }: ProbeTarget,
) {
  const [version, status, endpoint, workerPrompt] = yield* Effect.all(
    [
      run(context, found.path, ["--version"]),
      run(context, found.path, vendor.status),
      readEndpoint(context, vendor),
      vendor.command === "codex" && options.workerPrompt !== false
        ? Effect.map(checkWorkerPrompt(context, found.path), Option.some)
        : Effect.succeedNone,
    ],
    { concurrency: "unbounded" },
  );
  const signIn = Option.match(status, {
    onNone: (): VendorAuth => ({ auth: "unknown" }),
    onSome: vendor.statusOf,
  });
  return {
    ...signInWith(signIn, endpoint),
    binary: { found: true, ...found, ...versionOf(vendor, version) },
    ...Option.match(workerPrompt, {
      onNone: () => ({}),
      onSome: (value) => ({ workerPrompt: value }),
    }),
  } satisfies VendorCliProbe;
});

export const detectWith = (context: Context) =>
  Effect.fn("VendorCli.detect")(function* (
    executor: ConnectionExecutor,
    options: DetectOptions = {},
  ) {
    const vendor = executor === EXECUTOR_IDS.claudeCode ? CLAUDE : CODEX;
    const found = yield* locate(context, vendor.command);
    if (Option.isNone(found))
      return { auth: "unknown", binary: { found: false } } as const;
    return yield* options.versionOnly === true
      ? versionOnly(context, vendor, found.value)
      : probeBinary(context, vendor, { found: found.value, options });
  });

/** What `maia --version` at `path` says against the Node's own version. */
const sessionCliState = (
  path: string,
  nodeVersion: string,
  result: Option.Option<Run>,
): SessionCli => {
  if (Option.isNone(result) || result.value.exitCode !== 0)
    return { path, state: "broken" };
  const version = parseVersion(result.value.stdout);
  if (version === nodeVersion) return { path, state: "ok" };
  return {
    nodeVersion,
    path,
    state: "mismatched",
    ...(version === undefined ? {} : { version }),
  };
};

/**
 * The first maia on the Node's PATH, the one a Session's shell runs, and
 * whether `maia --version` with a Session's variables succeeds and prints
 * the Node's own version.
 */
export const sessionCliWith = (context: Context, nodeVersion: string) =>
  Effect.fn("VendorCli.sessionCli")(function* () {
    const found = yield* onNodePath(context, "maia");
    if (Option.isNone(found)) return { state: "missing" } satisfies SessionCli;
    return sessionCliState(
      found.value,
      nodeVersion,
      yield* run(context, found.value, ["--version"]),
    );
  });

export const inheritedEnvironment = (
  environment: VendorCliInput["environment"],
): Readonly<Record<string, string>> =>
  Object.fromEntries(
    INHERITED_KEYS.flatMap((key) => {
      const value = environment[key];
      return value === undefined ? [] : [[key, value] as const];
    }),
  );
