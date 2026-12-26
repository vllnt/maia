import { basename, dirname, join } from "node:path";

import { Effect, FileSystem, Layer, type Scope } from "effect";

import {
  encodeSelection,
  launcherScript,
  layoutOf,
  programPath,
  type ReleaseLayout,
} from "../../release/index.js";
import { ServiceManager, type ServiceRequest } from "../../service/index.js";

export const SERVICE_VERSION = "0.1.0-canary.2";
export const SERVICE_PROFILE = "default";
export const SERVICE_LABEL = "dev.maia.node.default";
/** A per-user temporary directory in the form the system gives one; no machine has this one. */
export const SERVICE_TEMPORARY =
  "/var/folders/m0/maia_test_0000000000000000000000/T";

const answer = (exitCode: number, stdout = "", stderr = "") =>
  Effect.succeed({ exitCode, stderr, stdout });

/** The manager's services: those it holds, and the reads left before it drops each one it stops. */
type Held = {
  readonly loaded: Set<string>;
  readonly refuseLoad: boolean;
  readonly stopping: Map<string, number>;
  readonly stopReads: number;
};

/** One read of a stopping service's state: the last one finds it gone. */
const readStopping = ({ loaded, stopping }: Held, label: string) => {
  const left = stopping.get(label);
  if (left === undefined) return;
  if (left > 1) {
    stopping.set(label, left - 1);
    return;
  }
  stopping.delete(label);
  loaded.delete(label);
};

/** A `bootout`: at once, or after `stopReads` reads, as launchd answers before the job has ended. */
const bootOut = ({ loaded, stopping, stopReads }: Held, label: string) => {
  if (stopReads > 0) stopping.set(label, stopReads);
  else loaded.delete(label);
};

/** What the manager answers to one request, and the services it then holds. */
const respond = (
  held: Held,
  [verb, target = "", path = ""]: readonly string[],
) => {
  const label = basename(target);
  if (verb === "print") {
    readStopping(held, label);
    return held.loaded.has(label)
      ? answer(0, `${target} = {\n\tstate = running\n\n\tpid = 4242\n}\n`)
      : answer(113, "", "Could not find service.\n");
  }
  if (verb === "bootstrap" && held.refuseLoad) {
    return answer(5, "", "Bootstrap failed: 5: Input/output error\n");
  }
  if (verb === "bootstrap") held.loaded.add(basename(path, ".plist"));
  if (verb === "bootout") bootOut(held, label);
  return answer(0);
};

const heldOf = (options: {
  readonly refuseLoad?: true;
  readonly stopReads?: number;
}): Held => ({
  loaded: new Set<string>(),
  refuseLoad: options.refuseLoad === true,
  stopping: new Map<string, number>(),
  stopReads: options.stopReads ?? 0,
});

/**
 * A service manager that holds its services in memory. It answers the four
 * requests the service code makes and records each one, so no real service
 * is ever loaded. It names `temporaryDirectory` as the system does, with a
 * final `/` and a line end, unless a test gives the whole answer.
 */
export const fakeServiceManager = (
  options: {
    readonly refuseLoad?: true;
    /** Reads of its state for which a stopped service still shows as loaded. */
    readonly stopReads?: number;
    readonly temporaryAnswer?: { exitCode: number; stdout: string };
    readonly temporaryDirectory?: string;
  } = {},
) => {
  const calls: string[][] = [];
  const held = heldOf(options);
  const run = (arguments_: readonly string[]) => {
    calls.push([...arguments_]);
    return respond(held, arguments_);
  };
  const { exitCode, stdout } = options.temporaryAnswer ?? {
    exitCode: 0,
    stdout: `${options.temporaryDirectory ?? SERVICE_TEMPORARY}/\n`,
  };
  return {
    calls,
    layer: Layer.succeed(
      ServiceManager,
      ServiceManager.of({ run, temporaryDirectory: answer(exitCode, stdout) }),
    ),
    loaded: held.loaded,
    /** The requests that change something. */
    writes: () => calls.filter(([verb]) => verb !== "print"),
  };
};

/** Writes what `release install` and `release use` leave in a home for the default profile. */
const writeInstalledNode = (layout: ReleaseLayout, interpreter: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const bundle = programPath(layout, SERVICE_VERSION, "maia-node");
    yield* Effect.forEach(
      [layout.binDirectory, dirname(bundle), dirname(interpreter)],
      (directory) => fileSystem.makeDirectory(directory, { recursive: true }),
    );
    yield* fileSystem.writeFileString(bundle, "");
    yield* fileSystem.writeFileString(interpreter, "", { mode: 0o755 });
    yield* fileSystem.writeFileString(
      join(layout.binDirectory, "maia-node"),
      launcherScript(layout, "maia-node"),
      { mode: 0o755 },
    );
    yield* fileSystem.writeFileString(
      layout.pointer,
      encodeSelection({
        current: SERVICE_VERSION,
        interpreter,
        profile: SERVICE_PROFILE,
      }),
    );
  });

export type ServiceWorld = {
  readonly base: string;
  readonly request: ServiceRequest;
  /** A directory on the shell's PATH that holds `codex`. */
  readonly toolDirectory: string;
};

/** Puts an executable file of this name in a directory, as an installer does. */
export const writeTool = (directory: string, name: string) =>
  FileSystem.FileSystem.use((fileSystem) =>
    fileSystem.makeDirectory(directory, { recursive: true }).pipe(
      Effect.andThen(
        fileSystem.writeFileString(join(directory, name), "", {
          mode: 0o755,
        }),
      ),
    ),
  );

/**
 * A user's home in a temporary folder, with an installed Node selected for
 * the default profile and one vendor CLI on the shell's PATH. The lookup
 * searches no directory of the machine that runs the test.
 */
export const serviceWorld = (
  overrides: Partial<ServiceRequest> = {},
): Effect.Effect<ServiceWorld, never, FileSystem.FileSystem | Scope.Scope> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const base = yield* fileSystem.realPath(
      yield* fileSystem.makeTempDirectoryScoped({ prefix: "maia-service-" }),
    );
    const layout = layoutOf(join(base, "maia"));
    const toolDirectory = join(base, "tools");
    yield* writeInstalledNode(layout, join(base, "runtime", "node"));
    yield* writeTool(toolDirectory, "codex");
    const request: ServiceRequest = {
      confirmation: { kind: "yes" },
      layout,
      platform: "darwin",
      profile: SERVICE_PROFILE,
      searchPath: `${toolDirectory}:/nowhere`,
      systemDirectories: [],
      temporaryDirectory: SERVICE_TEMPORARY,
      uid: 501,
      userHome: join(base, "home"),
      ...overrides,
    };
    return { base, request, toolDirectory };
  }).pipe(Effect.orDie);
