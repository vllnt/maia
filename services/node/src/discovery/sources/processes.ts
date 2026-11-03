import { basename, join } from "node:path";

import { Effect, type FileSystem, type PlatformError } from "effect";

const MAXIMUM_PROCESSES = 8192;
/** Open files read per process, and per scan across processes; past either the answer stays unknown. */
const MAXIMUM_DESCRIPTORS_PER_PROCESS = 1024;
const MAXIMUM_DESCRIPTORS_PER_SCAN = 16_384;
const MAXIMUM_ARGUMENT_BYTES = 16 * 1024;
const processName = /^[1-9]\d{0,9}$/u;

/** A Codex process: its arguments after the command, and the threads whose rollout file it holds open. */
export type CodexProcess = {
  readonly afterCommand: readonly string[];
  readonly threads: ReadonlySet<string>;
};

/** The agent processes on this host, from `/proc/<pid>/cmdline` and `/proc/<pid>/fd`. */
export type AgentProcesses = {
  /** Process IDs whose command is Claude Code. */
  readonly claude: ReadonlySet<number>;
  readonly codex: readonly CodexProcess[];
  /** False when Maia skipped or failed to read a process, so absence proves nothing. */
  readonly complete: boolean;
};

type Kind = "claude" | "codex";

const INTERPRETERS = new Set(["bun", "node", "nodejs"]);
/** Node options that take the next argument as their value (`--require preload.cjs`). */
const NODE_VALUE_OPTIONS = new Set([
  "--conditions",
  "--debug-port",
  "--diagnostic-dir",
  "--disable-warning",
  "--env-file",
  "--experimental-loader",
  "--icu-data-dir",
  "--import",
  "--input-type",
  "--inspect-port",
  "--loader",
  "--openssl-config",
  "--redirect-warnings",
  "--report-dir",
  "--require",
  "--title",
  "--unhandled-rejections",
  "--watch-path",
  "-C",
  "-r",
]);
/** Bun options that take the next argument as their value. */
const BUN_VALUE_OPTIONS = new Set([
  "--config",
  "--cwd",
  "--env-file",
  "--preload",
  "--require",
  "--tsconfig-override",
  "-c",
  "-r",
]);
/** Runtime options that run inline code, so no script follows. */
const INLINE_CODE = new Set(["--eval", "--print", "-e", "-p"]);

/** The index of the script after the runtime's options, or -1 when none runs. */
const scriptAfter = (
  argv: readonly string[],
  index: number,
  valueOptions: ReadonlySet<string>,
): number => {
  const argument = argv[index];
  if (argument === undefined) return -1;
  const name = argument.split("=", 1)[0] ?? argument;
  if (INLINE_CODE.has(name)) return -1;
  if (argument === "--") return argv[index + 1] === undefined ? -1 : index + 1;
  if (!argument.startsWith("-")) return index;
  return scriptAfter(
    argv,
    index + (valueOptions.has(argument) ? 2 : 1),
    valueOptions,
  );
};

/**
 * Where the command sits in the arguments: the first argument, or the script
 * a JavaScript runtime runs once it has consumed its options and their values.
 * A word later in the arguments (`vim claude`) is a file or a prompt, not the
 * command; -1 when no command runs.
 */
const commandIndex = (argv: readonly string[]): number => {
  const [first] = argv;
  if (first === undefined) return -1;
  const runtime = basename(first);
  if (!INTERPRETERS.has(runtime)) return 0;
  return scriptAfter(
    argv,
    1,
    runtime === "bun" ? BUN_VALUE_OPTIONS : NODE_VALUE_OPTIONS,
  );
};

const kindOf = (argv: readonly string[]): Kind | undefined => {
  const name = basename(argv[commandIndex(argv)] ?? "");
  if (name === "claude") return "claude";
  return name === "codex" ? "codex" : undefined;
};

type Read = { readonly argv: readonly string[]; readonly readable: boolean };

/** A process that ended during the read is absent; any other failure leaves it unread. */
const readArguments = (
  fileSystem: FileSystem.FileSystem,
  path: string,
): Effect.Effect<Read> =>
  fileSystem.readFileString(path).pipe(
    Effect.map((text): Read => ({
      argv: text
        .slice(0, MAXIMUM_ARGUMENT_BYTES)
        .split("\0")
        .filter((argument) => argument.length > 0),
      readable: true,
    })),
    Effect.catch((error: PlatformError.PlatformError) =>
      Effect.succeed<Read>({
        argv: [],
        readable: error.reason._tag === "NotFound",
      }),
    ),
  );

type Seen = Read & { readonly processId: number };

const ROLLOUT_FILE = /^rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-(.+)\.jsonl$/u;

/**
 * The threads a process holds open: the kernel names each open file, so a
 * process cannot claim a thread through its arguments. A process of another
 * user, or one that ended, shows none.
 */
type Host = {
  readonly fileSystem: FileSystem.FileSystem;
  readonly procRoot: string;
};

type Holdings = {
  /** Open files read, which the scan counts against its budget. */
  readonly read: number;
  readonly threads: ReadonlySet<string>;
};

const openThreads = (
  { fileSystem, procRoot }: Host,
  processId: number,
  limit: number,
): Effect.Effect<Holdings> => {
  const directory = join(procRoot, String(processId), "fd");
  return fileSystem.readDirectory(directory).pipe(
    Effect.map((names) => names.slice(0, limit)),
    Effect.flatMap((names) =>
      Effect.forEach(
        names,
        (name) =>
          fileSystem
            .readLink(join(directory, name))
            .pipe(Effect.orElseSucceed(() => "")),
        { concurrency: 8 },
      ),
    ),
    Effect.map((targets): Holdings => ({
      read: targets.length,
      threads: new Set(
        targets.flatMap((target) => {
          const thread = ROLLOUT_FILE.exec(basename(target))?.[1];
          return thread === undefined ? [] : [thread];
        }),
      ),
    })),
    Effect.orElseSucceed((): Holdings => ({ read: 0, threads: new Set() })),
  );
};

type Scanned = {
  readonly budget: number;
  readonly codex: readonly CodexProcess[];
};

/** Reads one Codex process's open files within the scan's remaining budget. */
const addCodexProcess = (host: Host, state: Scanned, item: Seen) =>
  openThreads(
    host,
    item.processId,
    Math.min(MAXIMUM_DESCRIPTORS_PER_PROCESS, state.budget),
  ).pipe(
    Effect.map(({ read, threads }): Scanned => ({
      budget: state.budget - read,
      codex: [
        ...state.codex,
        { afterCommand: item.argv.slice(commandIndex(item.argv) + 1), threads },
      ],
    })),
  );

const tagged = (
  host: Host,
  processes: readonly Seen[],
  scanned: boolean,
): Effect.Effect<AgentProcesses> =>
  Effect.reduce(
    processes.filter((item) => kindOf(item.argv) === "codex"),
    (): Scanned => ({ budget: MAXIMUM_DESCRIPTORS_PER_SCAN, codex: [] }),
    (state, item) => addCodexProcess(host, state, item),
  ).pipe(
    Effect.map(({ codex }) => ({
      claude: new Set(
        processes
          .filter((item) => kindOf(item.argv) === "claude")
          .map((item) => item.processId),
      ),
      codex,
      complete: scanned && processes.every((item) => item.readable),
    })),
  );

/**
 * Reads the host's process table once. A host without a readable `/proc`
 * (macOS) answers undefined: Maia then observes nothing and says unknown.
 * A table Maia cut short or failed to read in part is `complete: false`.
 */
export const readAgentProcesses = (
  fileSystem: FileSystem.FileSystem,
  procRoot: string,
): Effect.Effect<AgentProcesses | undefined> =>
  fileSystem.readDirectory(procRoot).pipe(
    Effect.flatMap((names) => {
      const pids = names.filter((name) => processName.test(name));
      return Effect.forEach(
        pids.slice(0, MAXIMUM_PROCESSES),
        (name) =>
          readArguments(fileSystem, join(procRoot, name, "cmdline")).pipe(
            Effect.map((read) => ({ ...read, processId: Number(name) })),
          ),
        { concurrency: 16 },
      ).pipe(
        Effect.flatMap((processes) =>
          tagged(
            { fileSystem, procRoot },
            processes,
            pids.length <= MAXIMUM_PROCESSES,
          ),
        ),
      );
    }),
    Effect.orElseSucceed((): AgentProcesses | undefined => undefined),
  );
