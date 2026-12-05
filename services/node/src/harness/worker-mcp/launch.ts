import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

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

/**
 * This Node's own runtime and the places its CLI bundle can be, in order:
 * the worker MCP server runs the first that exists.
 */
export type WorkerCli = {
  readonly entries: readonly string[];
  readonly node: string;
};

type LaunchInput = {
  /** Absent when the Node could not find its own CLI. */
  readonly cli?: WorkerCli;
  /** None when the Node minted no credential: the launch fails. */
  readonly credential?: undefined | WorkerMcpCredential;
  readonly temporaryDirectory: string;
  readonly worktree: string;
};

const credentialPresent = (
  credential: LaunchInput["credential"],
): credential is WorkerMcpCredential =>
  credential !== undefined &&
  isAbsolute(credential.credentialFile) &&
  /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/u.test(credential.origin);

/**
 * The bundle of the `@maiaos/cli` package `@maiaos/node` depends on,
 * resolved from the Node's own module, so every install layout that keeps a
 * package's dependencies reachable from it finds the CLI of the Node's own
 * release version.
 */
const packagedCli = (from: string): readonly string[] => {
  try {
    const main = createRequire(from).resolve("@maiaos/cli");
    return [join(dirname(main), "bin", "maia.mjs")];
  } catch {
    return [];
  }
};

/**
 * Where this Node's own CLI bundle is: `maia.mjs` beside the Node's bundle,
 * as a remote install stages it, then the `@maiaos/cli` package the Node
 * depends on, as a release, a package install (per-package global trees
 * included) and a source checkout carry it. Never a PATH lookup.
 *
 * @param node - The Node's own runtime, `process.execPath`.
 * @param from - The Node's own module URL; tests point it at an install fixture.
 * @returns The runtime and the CLI bundle locations, in order.
 */
export const ownWorkerCli = (
  node: string,
  from: string = import.meta.url,
): WorkerCli => ({
  entries: [
    join(dirname(fileURLToPath(from)), "maia.mjs"),
    ...packagedCli(from),
  ],
  node,
});

const NO_CLI =
  "Worker MCP cannot find this Node's own Maia CLI (maia.mjs beside its bundle, or the @maiaos/cli package it depends on); reinstall Maia and restart the Node.";

/** The first of the Node's CLI locations that holds a file. */
const firstEntry = (entries: readonly string[]) =>
  Effect.findFirst(entries, (path) =>
    locate(path).pipe(
      Effect.map((location) => location.state === "found"),
      Effect.orElseSucceed(() => false),
    ),
  );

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

type Found = Extract<Location, { readonly state: "found" }>;

/** Someone other than the Node's owner could redirect or rewrite a found file. */
const replaceableFile = (trust: Trust, found: Found) =>
  Effect.gen(function* () {
    if (yield* redirectable(trust, found)) return true;
    return yield* worldWritable(found.path);
  }).pipe(Effect.mapError(inspectionFailure(found.path)));

/** The coding Session could write a found file, or a directory on the way to it. */
const sessionWritable = (trust: Trust, found: Found): boolean =>
  workerWritable(trust, found.path) ||
  found.via.some((hop) => workerWritable(trust, dirname(hop.path)));

/**
 * Nobody but the Node's owner may change a Maia file. The Node.js runtime
 * belongs to another install: the Node itself runs on it wherever it sits, a
 * shared tool cache included, so the rule for it keeps it out of the
 * Session's reach and no more.
 */
const FILE_RULES = {
  maia: {
    fix: "Reinstall Maia in a directory only its owner can write",
    refuses: replaceableFile,
    what: "a Maia file the coding Session or another user can write",
  },
  runtime: {
    fix: "Run the Node from a Node.js outside the Session's worktree and temporary directory",
    refuses: (trust: Trust, found: Found) =>
      Effect.succeed(sessionWritable(trust, found)),
    what: "a Node.js runtime the coding Session can write",
  },
} as const;

/** The canonical path of one of the Node's own files, refused when its rule says someone else could change it. */
const trustedFile = (
  trust: Trust,
  path: string,
  rule: (typeof FILE_RULES)[keyof typeof FILE_RULES],
) =>
  Effect.gen(function* () {
    const location = yield* locate(path);
    if (location.state !== "found")
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          `Worker MCP cannot find this Node's own ${path}; reinstall Maia ${RESTART}.`,
        ),
      );
    if (yield* rule.refuses(trust, location))
      return yield* Effect.fail(refused(rule.what, path, rule.fix));
    return location.path;
  }).pipe(Effect.mapError(inspectionFailure(path)));

/** What the worker can write, and the Node's own user. */
const trustOf = (input: LaunchInput) =>
  FileSystem.FileSystem.use((files) =>
    Effect.forEach([input.worktree, input.temporaryDirectory], (path) =>
      files.realPath(path),
    ),
  ).pipe(
    Effect.mapError(() =>
      makeNodeRuntimeError(
        "configuration_invalid",
        "Worker MCP cannot resolve the Session's worktree or temporary directory.",
      ),
    ),
    // An unknown user ID matches no owner, so sticky directories fail closed.
    Effect.map((roots): Trust => ({ roots, user: process.geteuid?.() ?? -1 })),
  );

const checkedCli = Effect.fn("WorkerMcp.checkedCli")(function* (
  input: LaunchInput,
) {
  const credential = input.credential;
  if (!credentialPresent(credential))
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        "Worker MCP needs its Session credential file and loopback origin.",
      ),
    );
  const entry = Option.getOrUndefined(
    yield* firstEntry(input.cli?.entries ?? []),
  );
  if (input.cli === undefined || entry === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError("configuration_invalid", NO_CLI),
    );
  const trust = yield* trustOf(input);
  return {
    credential,
    entry: yield* trustedFile(trust, entry, FILE_RULES.maia),
    node: yield* trustedFile(trust, input.cli.node, FILE_RULES.runtime),
  };
});

/**
 * Runs this Node's own CLI on its own runtime, by canonical path: no PATH
 * lookup, so a stale `maia` or `node` earlier on any PATH never serves a
 * Session's tools, and nothing in the worker's checkout or temporary
 * directory can. The fixed shell changes to / and execs; it never interprets
 * input as source.
 */
export const prepareWorkerMcp = (
  input: LaunchInput,
): Effect.Effect<WorkerMcpLaunch, NodeRuntimeError> =>
  checkedCli(input).pipe(
    Effect.map(({ credential, entry, node }): WorkerMcpLaunch => ({
      args: [
        "-c",
        'cd / && exec "$@"',
        "maia-worker-mcp",
        node,
        entry,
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
            "Worker MCP cannot inspect this Node's own files.",
          ),
    ),
    Effect.provide(NodeFileSystem.layer),
  );
