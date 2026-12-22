import {
  EXECUTOR_IDS,
  REMOTE_NODE_REAL_PATH_PATTERN,
  type VendorExecutorId,
} from "@maiaos/protocol";

import {
  PRIVATE_GROUP_SHELL_FUNCTION,
  USER_WRITES_ONLY_SHELL_FUNCTION,
} from "../../../../runtime/process/resource/index.js";

import { isPlainAbsolutePath, shellQuote } from "./quote.js";

/**
 * Vendor executors a remote Node runs: the probe finds each binary without
 * changing anything, resolves its directory to the real path, checks every
 * directory and link on its way, and the plan pins the real directory. The
 * unit's PATH then holds the pinned directories, the Maia runtime and the
 * system directories, never the user's login PATH.
 */
export type ExecutorName = VendorExecutorId;

export type ExecutableOverrides = {
  readonly claude?: string;
  readonly codex?: string;
};

type CommandName = "claude" | "codex";

const COMMANDS: readonly (readonly [ExecutorName, CommandName])[] = [
  [EXECUTOR_IDS.codex, "codex"],
  [EXECUTOR_IDS.claudeCode, "claude"],
];

/** Directories every unit PATH ends with; the order mirrors Linux defaults. */
export const SYSTEM_PATH: readonly string[] = [
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
];

const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const MAX_REASON_LENGTH = 512;

/** A file the probe validated: its PATH entry, the file it runs, its digest. */
export type ProbedFile = {
  readonly path: string;
  readonly real: string;
  readonly sha256: string;
};

export type Shebang =
  | { readonly kind: "absolute"; readonly path: string }
  | { readonly kind: "env"; readonly name: string }
  | { readonly kind: "none" }
  | { readonly kind: "other" };

/**
 * Why a probed file failed, as the closed IDs the probe prints. Maia words
 * each locally; `{path}` is the offending path when it validates. Nothing
 * else the probe prints reaches a reason.
 */
const FAILURES = {
  notAbsolute: "not an absolute path",
  notExecutable: "{path} is not an executable file",
  notFound: "not found",
  notProbed: "not probed",
  tooManyLinks: "more than 8 symbolic links",
  unplain: "{path} has characters a unit cannot hold",
  unreadableLink: "{path} is an unreadable link",
  unrecognized: "the probe reported a failure Maia does not recognize",
  unresolvableLink: "{path} is missing, not a directory or cannot be resolved",
  unsafeDirectory:
    "{path} is writable by a shared group or others, or changed during the check",
  unsafeFile: "{path} is writable by others or owned by another user",
} as const;

type FailureId = keyof typeof FAILURES;

type Failure = { readonly at?: string; readonly id: FailureId };

const failureText = ({ at, id }: Failure): string =>
  FAILURES[id].replace("{path}", () => at ?? "A path it needs");

const failureIdOf = (text: string): FailureId =>
  Object.keys(FAILURES).find((id): id is FailureId => id === text) ??
  "unrecognized";

type Refused = {
  readonly cause: Failure;
  readonly ok: false;
  readonly path?: string;
};

type Checked<TValue> = Refused | ({ readonly ok: true } & TValue);

/** What the probe reported for one executor, before the plan judges it. */
export type ExecutableFacts = {
  readonly binary?: Checked<
    ProbedFile & {
      readonly names: readonly string[];
      readonly shebang: Shebang;
    }
  >;
  /** An absolute shebang interpreter, checked like the binary. */
  readonly interpreter?: Checked<ProbedFile>;
  /** A `node` beside the binary's PATH entry, checked like the binary. */
  readonly node?: Checked<ProbedFile>;
  readonly source: "discovered" | "override";
};

export type ExecutorFacts = {
  readonly executables: Readonly<Record<CommandName, ExecutableFacts>>;
  /** Which of codex, claude and node each system PATH directory holds. */
  readonly systemNames: Readonly<Record<string, readonly string[]>>;
};

/** One executor as the plan pins it; an unavailable one says why. */
export type PinnedExecutor = {
  readonly executor: ExecutorName;
  readonly interpreter?: { readonly path: string; readonly sha256: string };
  readonly path?: string;
  readonly realPath?: string;
  readonly reason?: string;
  readonly sha256?: string;
  readonly source: "discovered" | "override";
  readonly state: "available" | "unavailable";
};

/**
 * `w_ok` applies the Node's vouch rule (owner the user or root, no write but
 * the user's and the user's private group's) through its shell twins.
 */
const PROBE_FUNCTIONS = [
  PRIVATE_GROUP_SHELL_FUNCTION,
  USER_WRITES_ONLY_SHELL_FUNCTION,
  'upg=$(private_gid /etc/passwd /etc/group "$(id -un)" "$(id -g)" 2>/dev/null || true)',
  'w_ok() { o=$(stat -c %u -- "$1" 2>/dev/null) && m=$(stat -c %a -- "$1" 2>/dev/null) && g=$(stat -c %g -- "$1" 2>/dev/null) || return 1; user_writes_only "$o" "$g" "$m"; }',
  'safe_dir() { [ "$(readlink -f -- "$1" 2>/dev/null)" = "$1" ] || return 1; sd=$1; while :; do w_ok "$sd" || return 1; [ "$sd" = / ] && return 0; sd=$(dirname -- "$sd"); done; }',
  [
    "real_dir() {",
    '  rr=$1; rd=/; rn=0; why=""; at=""',
    '  while [ -n "$rr" ]; do',
    '    rc=${rr%%/*}; case $rr in */*) rr=${rr#*/};; *) rr="";; esac',
    '    case $rc in ""|.) continue;; ..) safe_dir "$rd" || { why=unsafeDirectory; at=$rd; return 1; }; rd=$(dirname -- "$rd"); continue;; esac',
    "    rx=${rd%/}/$rc",
    '    if [ -L "$rx" ]; then',
    '      rn=$((rn + 1)); [ "$rn" -le 8 ] || { why=tooManyLinks; return 1; }',
    '      safe_dir "$rd" || { why=unsafeDirectory; at=$rd; return 1; }',
    '      rt=$(readlink -- "$rx") || { why=unreadableLink; at=$rx; return 1; }',
    '      case $rt in /*) rd=/;; esac; rr="$rt/$rr"',
    "    else",
    '      [ -d "$rx" ] || { why=unresolvableLink; at=$rx; return 1; }; rd=$rx',
    "    fi",
    "  done",
    "}",
  ].join("\n"),
  [
    "pin_file() {",
    '  pf=$1; n=0; why=""; at=""; real=""; sha=""',
    "  case $pf in /*) ;; *) why=notAbsolute; return 1;; esac",
    "  while :; do",
    '    real_dir "$(dirname -- "$pf")" || return 1',
    '    pf=${rd%/}/${pf##*/}; [ -L "$pf" ] || break',
    '    n=$((n + 1)); [ "$n" -le 8 ] || { why=tooManyLinks; return 1; }',
    '    safe_dir "$rd" || { why=unsafeDirectory; at=$rd; return 1; }',
    '    t=$(readlink -- "$pf") || { why=unreadableLink; at=$pf; return 1; }',
    '    case $t in /*) pf=$t;; *) pf="$rd/$t";; esac',
    "  done",
    '  [ -f "$pf" ] && [ -x "$pf" ] || { why=notExecutable; at=$pf; return 1; }',
    '  safe_dir "$rd" || { why=unsafeDirectory; at=$rd; return 1; }',
    '  w_ok "$pf" || { why=unsafeFile; at=$pf; return 1; }',
    '  real=$pf; sha=$(sha256sum -- "$pf" | cut -d " " -f 1)',
    "}",
  ].join("\n"),
  [
    "shebang() {",
    '  [ "$(head -c 2 -- "$1" 2>/dev/null)" = "#!" ] || { echo none; return; }',
    '  set -f; set -- $(head -n 1 -- "$1" | cut -c 3-256); set +f',
    "  case ${1:-} in",
    '    /usr/bin/env|/bin/env) [ "${2:-}" = -S ] && shift; echo "env:${2:-}";;',
    '    /*) echo "abs:$1";;',
    "    *) echo other;;",
    "  esac",
    "}",
  ].join("\n"),
  'names_in() { nl=""; for nn in codex claude node; do [ -f "$1/$nn" ] && [ -x "$1/$nn" ] && nl="$nl,$nn"; done; echo "${nl#,}"; }',
  [
    "pin_line() {",
    '  if pin_file "$2"; then p "$1" "ok;$2;$real;$sha;"; else p "$1" "bad;$2;;;$why;$at"; fi',
    "}",
  ].join("\n"),
  [
    "probe_exe() {",
    '  key=$1; source=discovered; found=""',
    '  if [ -n "$2" ]; then source=override; found=$2',
    "  else",
    '    c=$(command -v "$key" 2>/dev/null || true); case $c in /*) found=$c;; esac',
    '    if [ -z "$found" ]; then',
    '      newest=$(ls -1d "$HOME"/.nvm/versions/node/*/bin/"$key" 2>/dev/null | sort -V | tail -n 1)',
    '      for c in "$HOME/.local/bin/$key" "$HOME/.npm-global/bin/$key" "$HOME/.bun/bin/$key" "$newest" "$HOME/.claude/local/$key" "/usr/local/bin/$key" "/usr/bin/$key"; do',
    '        [ -n "$c" ] && [ -f "$c" ] && [ -x "$c" ] && { found=$c; break; }',
    "      done",
    "    fi",
    "  fi",
    '  if [ -z "$found" ] || [ ! -e "$found" ]; then p "exe_$key" "$source;bad;$found;;;;;notFound"; return; fi',
    '  if ! pin_file "$found"; then p "exe_$key" "$source;bad;$found;;;;;$why;$at"; return; fi',
    '  real_dir "$(dirname -- "$found")" && found=${rd%/}/${found##*/}',
    '  fd=$(dirname -- "$found"); sb=$(shebang "$real")',
    '  p "exe_$key" "$source;ok;$found;$real;$sha;$sb;$(names_in "$fd");"',
    '  [ -f "$fd/node" ] && [ -x "$fd/node" ] && pin_line "exenode_$key" "$fd/node"',
    '  case $sb in abs:*) pin_line "exeint_$key" "${sb#abs:}";; esac',
    "}",
  ].join("\n"),
];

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

const reason = (text: string): string =>
  text.length > MAX_REASON_LENGTH
    ? `${text.slice(0, MAX_REASON_LENGTH - 1)}…`
    : text;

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

const directoryOf = (path: string): string =>
  path.slice(0, Math.max(1, path.lastIndexOf("/")));

type Candidate = {
  readonly command: CommandName;
  readonly executor: ExecutorName;
  readonly facts: ExecutableFacts;
};

const unavailable = (
  candidate: Candidate,
  why: string,
  path?: string,
): PinnedExecutor => ({
  executor: candidate.executor,
  reason: reason(why),
  source: candidate.facts.source,
  state: "unavailable",
  ...(path === undefined ? {} : { path }),
});

const available = (candidate: Candidate) => {
  const binary = candidate.facts.binary;
  return binary?.ok === true ? binary : undefined;
};

/** What each directory of the planned PATH holds, as far as the probe saw. */
const namesFor = (
  facts: ExecutorFacts,
  directory: string,
): readonly string[] => {
  const own = Object.values(facts.executables)
    .map((executable) => executable.binary)
    .find(
      (binary) => binary?.ok === true && directoryOf(binary.path) === directory,
    );
  return own?.ok === true ? own.names : (facts.systemNames[directory] ?? []);
};

const isSystem = (directory: string): boolean =>
  SYSTEM_PATH.includes(directory);

const pinnedDirectories = (
  candidates: readonly Candidate[],
): readonly string[] => [
  ...new Set(
    candidates
      .map((candidate) => available(candidate))
      .filter((binary) => binary !== undefined)
      .map((binary) => directoryOf(binary.path))
      .filter((directory) => !isSystem(directory)),
  ),
];

type Runtime = { readonly bin: string; readonly sha256: string };

/** The probe's facts, the runtime and the planned PATH order a pin reads. */
type PinContext = {
  readonly facts: ExecutorFacts;
  readonly order: readonly string[];
  readonly runtime: Runtime;
};

const firstWith = (context: PinContext, name: string): string | undefined =>
  context.order.find((directory) =>
    directory === context.runtime.bin
      ? name === "node"
      : namesFor(context.facts, directory).includes(name),
  );

const nodeInterpreter = (
  context: PinContext,
): PinnedExecutor["interpreter"] | string => {
  const { facts, runtime } = context;
  const directory = firstWith(context, "node");
  if (directory === runtime.bin)
    return { path: `${runtime.bin}/node`, sha256: runtime.sha256 };
  const owner = Object.values(facts.executables).find(
    (executable) =>
      executable.binary?.ok === true &&
      directoryOf(executable.binary.path) === directory,
  );
  const node = owner?.node;
  if (node?.ok === true) return { path: node.path, sha256: node.sha256 };
  return node?.ok === false
    ? `its node interpreter is unsafe: ${failureText(node.cause)}`
    : "Maia found no node interpreter to pin for it";
};

const interpreterFor = (
  candidate: Candidate,
  context: PinContext,
): PinnedExecutor["interpreter"] | string | undefined => {
  const binary = available(candidate);
  if (binary === undefined) return undefined;
  if (binary.shebang.kind === "env" && binary.shebang.name === "node")
    return nodeInterpreter(context);
  if (binary.shebang.kind !== "absolute") return undefined;
  const interpreter = candidate.facts.interpreter;
  if (interpreter?.ok === true)
    return { path: interpreter.path, sha256: interpreter.sha256 };
  return `its interpreter ${binary.shebang.path} is unsafe: ${interpreter?.ok === false ? failureText(interpreter.cause) : "not checked"}`;
};

const pin = (candidate: Candidate, context: PinContext): PinnedExecutor => {
  const binary = candidate.facts.binary;
  if (!binary?.ok)
    return unavailable(
      candidate,
      failureText(binary?.cause ?? { id: "notProbed" }),
      binary?.path,
    );
  const first = firstWith(context, candidate.command);
  if (first !== directoryOf(binary.path))
    return unavailable(
      candidate,
      first === undefined
        ? `the Node looks it up as ${candidate.command}, and this file has another name`
        : `${first}/${candidate.command} shadows it on the unit's PATH`,
      binary.path,
    );
  const interpreter = interpreterFor(candidate, context);
  if (typeof interpreter === "string")
    return unavailable(candidate, interpreter, binary.path);
  return {
    executor: candidate.executor,
    path: binary.path,
    realPath: binary.real,
    sha256: binary.sha256,
    source: candidate.facts.source,
    state: "available",
    ...(interpreter === undefined ? {} : { interpreter }),
  };
};

export type ExecutorPlan = {
  readonly executors: readonly PinnedExecutor[];
  /** Directories the unit's PATH holds before the Maia runtime. */
  readonly pathDirectories: readonly string[];
};

const candidatesOf = (facts: ExecutorFacts): readonly Candidate[] =>
  COMMANDS.map(([executor, command]) => ({
    command,
    executor,
    facts: facts.executables[command],
  }));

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
