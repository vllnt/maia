import { join } from "node:path";

import {
  type ConnectionExecutor,
  type DetectedExecutor,
  EXECUTOR_IDS,
} from "@maiaos/protocol";
import { Effect, Option } from "effect";

import {
  type Context,
  locate,
  type Run,
  run,
  type Vendor,
} from "./cli-access.js";
import {
  judgeWorkerPrompt,
  PROMPT_INPUT_ARGUMENTS,
  SENTINEL_SKILL,
  SENTINEL_SKILL_NAME,
  type WorkerPromptCheck,
} from "./codex-prompt/index.js";
import { readCliConfigFile } from "./config-file.js";
import {
  type EndpointReading,
  parseClaudeStatus,
  parseCodexStatus,
  parseCodexVersion,
  parseVersion,
  readClaudeEndpoint,
  readCodexEndpoint,
  type VendorAuth,
} from "./parse/index.js";

/** What the Node sees of one installed CLI, before Maia's own records join it. */
export type VendorCliProbe = Pick<
  DetectedExecutor,
  "accountKind" | "auth" | "binary" | "endpoint" | "workerPrompt"
>;

export type DetectOptions = {
  /** Find the binary and read `--version` alone: no sign-in status, no config file, no prompt render. */
  readonly versionOnly?: boolean;
  /** Render Codex's worker prompt (default true); setup never reads the result, so it passes false. */
  readonly workerPrompt?: boolean;
};

const CLAUDE: Vendor = {
  command: "claude",
  config: [".claude", "settings.json"],
  readEndpoint: readClaudeEndpoint,
  status: ["auth", "status", "--json"],
  statusOf: (result) => parseClaudeStatus(result.exitCode, result.stdout),
  versionOf: parseVersion,
};
const CODEX: Vendor = {
  command: "codex",
  config: [".codex", "config.toml"],
  readEndpoint: readCodexEndpoint,
  status: ["login", "status"],
  statusOf: (result) => parseCodexStatus(result.exitCode, result.output),
  versionOf: parseCodexVersion,
};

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
