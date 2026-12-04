import {
  delimiter,
  dirname,
  isAbsolute,
  join,
  normalize,
  relative,
} from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { workerToolDefinitions } from "@maiaos/protocol";
import { Effect, FileSystem, Option, type PlatformError } from "effect";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";

import { type Hop, locate, type Location } from "./location.js";

/** Reserved to Maia's launch configuration, never a user MCP server. */
export const WORKER_MCP_SERVER = "maia_worker";
/** What the vendor may call: the widest role's tools. The server lists those of its credential's role (D-151). */
export const WORKER_MCP_TOOLS = workerToolDefinitions("orchestrator").map(
  ({ name }) => name,
);

/**
 * Where the worker server reads its Session's credential, per request, and
 * the Node's loopback origin: a path and an address, never the secret.
 */
export type WorkerMcpCredential = {
  readonly credentialFile: string;
  readonly origin: string;
};

export type WorkerMcpLaunch = {
  readonly args: readonly string[];
  readonly command: string;
};
const RESTART = "and restart the Node";

/** The path comes before the fix, so the 256-byte failure message keeps it. */
const refused = (problem: string, path: string, fix: string) =>
  makeNodeRuntimeError(
    "configuration_invalid",
    `Worker MCP refuses ${problem}: ${path}. ${fix} ${RESTART}.`,
  );

const FROM_PATH = "Remove it from the Node's PATH";

/** Names the path Maia could not inspect; refusals pass through unchanged. */
const inspectionFailure =
  (path: string) =>
  (error: NodeRuntimeError | PlatformError.PlatformError): NodeRuntimeError =>
    error instanceof NodeRuntimeError
      ? error
      : refused(
          `a path it cannot inspect (${error.reason._tag})`,
          path,
          "Fix its permissions or remove it from the Node's PATH",
        );

/** macOS volumes ignore case and Unicode form by default, so `WorkTree` is `worktree`. */
const folded = (path: string): string =>
  process.platform === "darwin" ? path.normalize("NFC").toLowerCase() : path;

const outside = (root: string, path: string): boolean => {
  const part = relative(folded(root), folded(path));
  return part === ".." || part.startsWith("../") || isAbsolute(part);
};

type LaunchInput = {
  /** None when the Node minted no credential: the launch fails. */
  readonly credential?: undefined | WorkerMcpCredential;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  /** The Session's private temp folder; a host-authority Session has none. */
  readonly temporaryDirectory?: string;
  readonly worktree: string;
};

const credentialPresent = (
  credential: LaunchInput["credential"],
): credential is WorkerMcpCredential =>
  credential !== undefined &&
  isAbsolute(credential.credentialFile) &&
  /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/u.test(credential.origin);

const requireCredential = (
  credential: LaunchInput["credential"],
): Effect.Effect<WorkerMcpCredential, NodeRuntimeError> =>
  credentialPresent(credential)
    ? Effect.succeed(credential)
    : Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "Worker MCP needs its Session credential file and loopback origin.",
        ),
      );

const launchDirectories = (input: LaunchInput) =>
  Effect.gen(function* () {
    const directories = (input.environment.PATH ?? "").split(delimiter);
    if (directories.length > 128)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          `Worker MCP needs a Node PATH of at most 128 entries; shorten it ${RESTART}.`,
        ),
      );
    // A relative entry follows each process's cwd, the vendor's included.
    const relativeEntry = directories.find((path) => !isAbsolute(path));
    if (relativeEntry !== undefined)
      return yield* Effect.fail(
        refused(
          "a relative PATH entry",
          JSON.stringify(relativeEntry),
          FROM_PATH,
        ),
      );
    return directories;
  });

/** The canonical worktree and temporary directory: what the worker can write. */
type Trust = { readonly roots: readonly string[]; readonly user: number };

const workerWritable = (trust: Trust, path: string): boolean =>
  trust.roots.some((root) => !outside(root, path));

const worldWritable = (path: string) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    return ((yield* files.stat(path)).mode & 0o002) !== 0;
  });

/** Someone other than the Node's owner could create or replace a name in `parent`. */
const creatable = (trust: Trust, parent: string) =>
  Effect.gen(function* () {
    if (workerWritable(trust, parent)) return true;
    return yield* worldWritable(parent);
  });

/**
 * Who other than the Node's owner could rename or replace `hop`. In a sticky
 * world-writable directory such as /tmp, the directory's and the entry's
 * owners alone can, so it holds when the Node's user or root owns the
 * directory and the Node's user owns the entry; a link's owner is unknown,
 * so it fails closed.
 */
const replacer = (trust: Trust, hop: Hop) =>
  Effect.gen(function* () {
    const parent = dirname(hop.path);
    if (workerWritable(trust, parent)) return "worker";
    const files = yield* FileSystem.FileSystem;
    const { mode, uid } = yield* files.stat(parent);
    if ((mode & 0o002) === 0) return "none";
    const held =
      (mode & 0o1000) !== 0 &&
      Option.contains(hop.owner, trust.user) &&
      (Option.contains(uid, trust.user) || Option.contains(uid, 0));
    return held ? "none" : "other";
  });

/** Who could replace an entry on the way: the worker, another user or none. */
const hopReplacer = (trust: Trust, location: Location) =>
  Effect.map(
    Effect.forEach(location.via, (hop) => replacer(trust, hop)),
    (found) => {
      if (found.includes("worker")) return "worker";
      return found.includes("other") ? "other" : "none";
    },
  );

/**
 * Someone other than the Node's owner could change what `location` resolves
 * to: any entry on the way, including each link hop and every ancestor of the
 * result, or the directory where a missing or blocked rest would appear.
 */
const redirectable = (trust: Trust, location: Location) =>
  Effect.gen(function* () {
    if ((yield* hopReplacer(trust, location)) !== "none") return true;
    return (
      location.state !== "found" && (yield* creatable(trust, location.parent))
    );
  });

/**
 * The published CLI's env-node shebang must not select a `node` the worker
 * or another user controls, now or by creating a dangling link's target.
 */
const trustedInterpreter = (directory: string, trust: Trust) =>
  Effect.gen(function* () {
    const file = join(directory, "node");
    const location = yield* locate(file);
    if (
      location.state === "found"
        ? yield* replaceableFile(trust, location)
        : yield* redirectable(trust, location)
    )
      return yield* Effect.fail(
        refused(
          "a node interpreter the coding Session or another user can write",
          file,
          "Remove the link or its directory from the Node's PATH",
        ),
      );
  }).pipe(Effect.mapError(inspectionFailure(join(directory, "node"))));

/**
 * A PATH entry Maia keeps, or skips because it cannot supply a binary:
 * absent, blocked (unsearchable or looping) or redirectable by another user.
 */
type Entry = {
  readonly kept: Option.Option<string>;
  readonly skipped: "absent" | "blocked" | "none" | "redirectable";
};

const skipped = (reason: Entry["skipped"]): Entry => ({
  kept: Option.none(),
  skipped: reason,
});

/** An existing PATH entry: refused when anyone but the owner can write it. */
const existingEntry = (directory: string, path: string, trust: Trust) =>
  Effect.gen(function* () {
    if (workerWritable(trust, directory) || workerWritable(trust, path))
      return yield* Effect.fail(
        refused(
          "a PATH entry the coding Session can write",
          directory,
          FROM_PATH,
        ),
      );
    const files = yield* FileSystem.FileSystem;
    const info = yield* files.stat(path);
    if (info.type !== "Directory") return skipped("absent");
    if ((info.mode & 0o002) !== 0)
      return yield* Effect.fail(
        refused(
          "a world-writable PATH entry",
          directory,
          `${FROM_PATH} or run chmod o-w on it`,
        ),
      );
    yield* trustedInterpreter(path, trust);
    return { kept: Option.some(path), skipped: "none" } as const;
  });

/**
 * One PATH entry: its canonical directory, or none when it cannot supply a
 * trusted binary. Maia skips a missing, unsearchable or looping entry unless
 * someone else could create it, and an entry another user could redirect:
 * stock macOS reaches /System/Cryptexes through a world-writable directory
 * whose entries the system alone protects.
 */
const trustedEntry = (directory: string, trust: Trust) =>
  Effect.gen(function* () {
    const location = yield* locate(directory);
    const replacing = yield* hopReplacer(trust, location);
    if (replacing === "worker")
      return yield* Effect.fail(
        refused(
          "a PATH entry the coding Session can redirect",
          directory,
          FROM_PATH,
        ),
      );
    if (replacing === "other") return skipped("redirectable");
    if (location.state === "found")
      return yield* existingEntry(directory, location.path, trust);
    if (yield* creatable(trust, location.parent))
      return yield* Effect.fail(
        refused(
          location.state === "absent"
            ? "a missing PATH entry the coding Session or another user could create"
            : "an unsearchable PATH entry the coding Session or another user could replace",
          directory,
          FROM_PATH,
        ),
      );
    return skipped(location.state);
  }).pipe(Effect.mapError(inspectionFailure(directory)));

/** Maia checks every entry, even one that does not yet contain maia or node. */
const trustedDirectories = Effect.fn("WorkerMcp.trustedDirectories")(function* (
  input: LaunchInput,
) {
  const files = yield* FileSystem.FileSystem;
  const directories = yield* launchDirectories(input);
  const roots = yield* Effect.forEach(
    input.temporaryDirectory === undefined
      ? [input.worktree]
      : [input.worktree, input.temporaryDirectory],
    (path) => files.realPath(path),
  ).pipe(
    Effect.mapError(() =>
      makeNodeRuntimeError(
        "configuration_invalid",
        "Worker MCP cannot resolve the Session's worktree or temporary directory.",
      ),
    ),
  );
  // An unknown user ID matches no owner, so sticky directories fail closed.
  const trust: Trust = { roots, user: process.geteuid?.() ?? -1 };
  const entries = yield* Effect.forEach(directories, (directory) =>
    Effect.map(trustedEntry(directory, trust), (entry) => ({
      ...entry,
      directory,
    })),
  );
  return { entries, trust };
});

type Found = Extract<Location, { readonly state: "found" }>;
type Search = {
  /** `maia` files Maia could not search: behind a loop or no permission. */
  readonly blocked: readonly string[];
  readonly found: Option.Option<{ readonly directory: string } & Found>;
};

/** The first `maia` file on the checked PATH. */
const firstMaia = (
  directories: readonly string[],
  blocked: readonly string[],
): Effect.Effect<Search, NodeRuntimeError, FileSystem.FileSystem> => {
  const [directory, ...rest] = directories;
  if (directory === undefined)
    return Effect.succeed({ blocked, found: Option.none() });
  const file = join(directory, "maia");
  return Effect.gen(function* () {
    const location = yield* locate(file);
    if (location.state !== "found")
      return yield* firstMaia(
        rest,
        location.state === "blocked" ? [...blocked, file] : blocked,
      );
    const files = yield* FileSystem.FileSystem;
    const info = yield* files.stat(location.path);
    return info.type === "File"
      ? { blocked, found: Option.some({ ...location, directory }) }
      : yield* firstMaia(rest, blocked);
  }).pipe(Effect.mapError(inspectionFailure(file)));
};

/** Someone other than the Node's owner could redirect or rewrite a found file. */
const replaceableFile = (trust: Trust, found: Found) =>
  Effect.gen(function* () {
    if (yield* redirectable(trust, found)) return true;
    return yield* worldWritable(found.path);
  }).pipe(Effect.mapError(inspectionFailure(found.path)));

type Checked = { readonly directory: string } & Entry;

/** Entries Maia could not use ahead of `directory`, so an operator sees what PATH lost. */
const bypassed = (entries: readonly Checked[], directory: string) =>
  entries
    .slice(
      0,
      entries.findIndex(({ kept }) => Option.contains(kept, directory)),
    )
    .filter(
      ({ skipped: reason }) =>
        reason === "blocked" || reason === "redirectable",
    );

/** Leads with the install hint and names the first entry Maia could not search. */
const noMaia = (entries: readonly Checked[], search: Search) => {
  const blocked = [
    ...entries
      .filter(({ skipped: reason }) => reason === "blocked")
      .map(({ directory }) => directory),
    ...search.blocked,
  ][0];
  return makeNodeRuntimeError(
    "configuration_invalid",
    `Worker MCP found no maia on the Node's PATH; install the Maia CLI into a PATH directory ${RESTART}.${blocked === undefined ? "" : ` It cannot search ${blocked}.`}`,
  );
};

/**
 * macOS system locations such as /System/Cryptexes/App/usr/bin lead the stock
 * PATH and sit behind system-owned links, so every launch skips them as
 * redirectable. The operating system alone changes them; skipping one is
 * routine, not news. A blocked entry there still warns, and so does a path
 * that begins with /System/ before a `..` leaves it.
 */
const routine = ({ directory, skipped: reason }: Checked): boolean =>
  reason === "redirectable" && normalize(directory).startsWith("/System/");

/** Logs PATH entries a later one replaced: their paths, never the environment. */
const logBypassed = (
  entries: readonly Checked[],
  search: Search,
  found: { readonly directory: string; readonly path: string },
) => {
  const skippedEntries = [
    ...bypassed(entries, found.directory)
      .filter((entry) => !routine(entry))
      .map(({ directory }) => directory),
    ...search.blocked,
  ];
  return skippedEntries.length === 0
    ? Effect.void
    : Effect.logWarning(
        "maia.node.worker_mcp_path_entries_skipped",
        new Map<string, unknown>([
          ["command", found.path],
          ["skipped", skippedEntries],
        ]),
      );
};

const resolveCommand = Effect.fn("WorkerMcp.resolveCommand")(function* (
  input: LaunchInput,
) {
  const credential = yield* requireCredential(input.credential);
  const { entries, trust } = yield* trustedDirectories(input);
  const directories = entries.flatMap(({ kept }) => Option.toArray(kept));
  const search = yield* firstMaia(directories, []);
  if (Option.isNone(search.found))
    return yield* Effect.fail(noMaia(entries, search));
  const found = search.found.value;
  if (yield* replaceableFile(trust, found))
    return yield* Effect.fail(
      refused(
        "a maia the coding Session or another user can write",
        found.path,
        "Install the Maia CLI in a directory only its owner can write",
      ),
    );
  yield* logBypassed(entries, search, found);
  return { command: found.path, credential, directories };
});

/**
 * Resolve the installed CLI before entering the worker cwd. The fixed shell
 * changes to /, sets PATH to the directories Maia checked and execs the CLI.
 * Whatever PATH the vendor passes on, the CLI's env-node shebang searches the
 * checked directories, and a development launcher cannot select code from
 * the worker's checkout. The shell never interprets input as source.
 */
export const prepareWorkerMcp = (
  input: LaunchInput,
): Effect.Effect<WorkerMcpLaunch, NodeRuntimeError> =>
  resolveCommand(input).pipe(
    Effect.map(({ command, credential, directories }): WorkerMcpLaunch => ({
      args: [
        "-c",
        'cd / && PATH="$1" && export PATH && shift && exec "$@"',
        "maia-worker-mcp",
        directories.join(delimiter),
        command,
        "mcp",
        "--worker",
        "--credential-file",
        credential.credentialFile,
        "--origin",
        credential.origin,
      ],
      command: "/bin/sh",
    })),
    Effect.mapError((error) =>
      error instanceof NodeRuntimeError
        ? error
        : makeNodeRuntimeError(
            "configuration_invalid",
            "Worker MCP cannot inspect the Node's PATH.",
          ),
    ),
    Effect.provide(NodeFileSystem.layer),
  );
