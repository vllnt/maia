import { REMOTE_NODE_REAL_PATH_PATTERN } from "@maiaos/protocol";

import {
  candidatesOf,
  type Checked,
  type CommandName,
  type ExecutableFacts,
  type ExecutableOverrides,
  type ExecutorFacts,
  type FailureId,
  failureIdOf,
  isSystem,
  pin,
  type PinContext,
  pinnedDirectories,
  type PinnedExecutor,
  PROBE_FUNCTIONS,
  type ProbedFile,
  type Refused,
  type Runtime,
  SHA256_PATTERN,
  type Shebang,
  SYSTEM_PATH,
  unavailable,
} from "./executors/index.js";
import { isPlainAbsolutePath, shellQuote } from "./quote.js";
export {
  type ExecutableFacts,
  type ExecutableOverrides,
  type ExecutorFacts,
  type ExecutorName,
  type ProbedFile,
  type Shebang,
  SYSTEM_PATH,
} from "./executors/index.js";
export { type PinnedExecutor } from "./executors/index.js";

/**
 * Probe lines that find and check `codex` and `claude`: the override path
 * when given and no other, else the SSH PATH, then the usual per-user and system
 * locations. Each directory resolves one component at a time to its real
 * path: a link's directory must be safe before Maia follows the link, so
 * no one but root or the user can replace it. Every directory of the real path
 * and the file must belong to the user or root and be writable by no one
 * else (the user's private group aside). The binary's PATH entry is its real
 * directory. The lines print facts and change nothing.
 */
const overrideWord = (path: string | undefined): string => {
  if (path !== undefined && !isPlainAbsolutePath(path)) {
    throw new TypeError("An executor override is not a plain absolute path.");
  }
  return shellQuote(path ?? "");
};

export const renderExecutorProbeLines = (
  overrides: ExecutableOverrides,
): readonly string[] => [
  ...PROBE_FUNCTIONS,
  `probe_exe codex ${overrideWord(overrides.codex)}`,
  `probe_exe claude ${overrideWord(overrides.claude)}`,
  `p system_names "${SYSTEM_PATH.map((directory) => `${directory}:$(names_in ${directory})`).join(" ")}"`,
];

const plainFile = (
  path: string,
  real: string,
  sha256: string,
): ProbedFile | undefined =>
  isPlainAbsolutePath(path) &&
  REMOTE_NODE_REAL_PATH_PATTERN.test(real) &&
  real.length <= 1024 &&
  SHA256_PATTERN.test(sha256)
    ? { path, real, sha256 }
    : undefined;

const parseShebang = (text: string): Shebang => {
  if (text.startsWith("env:")) return { kind: "env", name: text.slice(4) };
  if (text.startsWith("abs:") && isPlainAbsolutePath(text.slice(4)))
    return { kind: "absolute", path: text.slice(4) };
  return text === "none" ? { kind: "none" } : { kind: "other" };
};

const plainPath = (path: string): { readonly path?: string } =>
  isPlainAbsolutePath(path) ? { path } : {};

/** A failure from the probe's ID and paths; a path that is not plain leaves no trace. */
const failed = (id: FailureId, at: string, path: string): Refused => ({
  cause: { id, ...(isPlainAbsolutePath(at) ? { at } : {}) },
  ok: false,
  ...plainPath(path),
});

const parsePinned = (
  line: string | undefined,
): Checked<ProbedFile> | undefined => {
  if (line === undefined) return undefined;
  const [state = "", path = "", real = "", sha = "", id = "", ...at] =
    line.split(";");
  const file = plainFile(path, real, sha);
  if (state === "ok" && file !== undefined) return { ok: true, ...file };
  return state === "ok"
    ? failed("unplain", path, path)
    : failed(failureIdOf(id), at.join(";"), path);
};

const NAMES = new Set(["claude", "codex", "node"]);

const binaryFailure = (
  line: string | undefined,
  path: string,
  rest: readonly string[],
): ExecutableFacts["binary"] => {
  const [id = "", ...at] = rest;
  if (line === undefined) return failed("notProbed", "", path);
  return line.split(";")[1] === "ok"
    ? failed("unplain", path, path)
    : failed(failureIdOf(id), at.join(";"), path);
};

const parseBinary = (
  line: string | undefined,
): Pick<ExecutableFacts, "binary" | "source"> => {
  const fields = (line ?? "").split(";");
  const [source, state, path = "", real = "", sha = "", shebang = ""] = fields;
  const origin = source === "override" ? "override" : "discovered";
  const file = plainFile(path, real, sha);
  const binary =
    state === "ok" && file !== undefined
      ? {
          ...file,
          names: (fields[6] ?? "").split(",").filter((name) => NAMES.has(name)),
          ok: true as const,
          shebang: parseShebang(shebang),
        }
      : binaryFailure(line, path, fields.slice(7));
  return { binary, source: origin };
};

const parseSystemNames = (
  line: string | undefined,
): Readonly<Record<string, readonly string[]>> =>
  Object.fromEntries(
    (line ?? "")
      .split(" ")
      .map((entry) => entry.split(":"))
      .filter(([directory = ""]) => SYSTEM_PATH.includes(directory))
      .map(([directory = "", names = ""]) => [
        directory,
        names.split(",").filter((name) => NAMES.has(name)),
      ]),
  );

const parseExecutable = (
  values: ReadonlyMap<string, string>,
  key: CommandName,
): ExecutableFacts => {
  const node = parsePinned(values.get(`exenode_${key}`));
  const interpreter = parsePinned(values.get(`exeint_${key}`));
  return {
    ...parseBinary(values.get(`exe_${key}`)),
    ...(node === undefined ? {} : { node }),
    ...(interpreter === undefined ? {} : { interpreter }),
  };
};

/** Reads the executor lines of a probe; missing lines read as not probed. */
export const parseExecutorFacts = (
  values: ReadonlyMap<string, string>,
): ExecutorFacts => ({
  executables: {
    claude: parseExecutable(values, "claude"),
    codex: parseExecutable(values, "codex"),
  },
  systemNames: parseSystemNames(values.get("system_names")),
});

export type ExecutorPlan = {
  readonly executors: readonly PinnedExecutor[];
  /** Directories the unit's PATH holds before the Maia runtime. */
  readonly pathDirectories: readonly string[];
};

const contextFor = (
  facts: ExecutorFacts,
  runtime: Runtime,
  directories: readonly string[],
): PinContext => ({
  facts,
  order: [...directories, runtime.bin, ...SYSTEM_PATH],
  runtime,
});

/**
 * Pins each executor the probe validated. One whose name an earlier PATH
 * directory shadows, or whose interpreter Maia cannot pin, is unavailable
 * and adds no directory; the install still goes ahead without it.
 */
export const planExecutors = (
  facts: ExecutorFacts,
  runtime: Runtime,
): ExecutorPlan => {
  const candidates = candidatesOf(facts);
  const first = candidates.map((candidate) =>
    pin(candidate, contextFor(facts, runtime, pinnedDirectories(candidates))),
  );
  const kept = candidates.filter(
    (_candidate, index) => first[index]?.state === "available",
  );
  const directories = pinnedDirectories(kept);
  const executors = candidates.map((candidate, index) =>
    kept.includes(candidate)
      ? pin(candidate, contextFor(facts, runtime, directories))
      : (first[index] ?? unavailable(candidate, "not probed")),
  );
  return {
    executors,
    pathDirectories: pinnedDirectories(
      candidates.filter(
        (_candidate, index) => executors[index]?.state === "available",
      ),
    ),
  };
};

/** The pinned directories a unit's PATH holds, without the release, runtime and system ones. */
export const pinnedDirectoriesFromPath = (
  path: string | undefined,
  root: string,
): readonly string[] =>
  (path ?? "")
    .split(":")
    .filter(
      (directory) =>
        isPlainAbsolutePath(directory) &&
        !isSystem(directory) &&
        !directory.startsWith(`${root}/runtime/`) &&
        !directory.startsWith(`${root}/versions/`),
    );
