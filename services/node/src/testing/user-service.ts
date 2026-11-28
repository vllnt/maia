import { basename, dirname, join } from "node:path";

import { Effect, FileSystem, Layer, type Scope } from "effect";

import {
  encodeSelection,
  launcherScript,
  layoutOf,
  programPath,
  type ReleaseLayout,
} from "../release/index.js";
import { ServiceManager, type ServiceRequest } from "../service/index.js";

export const SERVICE_VERSION = "0.1.0-canary.2";
export const SERVICE_PROFILE = "default";
export const SERVICE_LABEL = "dev.maia.node.default";
/** A per-user temporary directory in the form the system gives one; no machine has this one. */
export const SERVICE_TEMPORARY =
  "/var/folders/m0/maia_test_0000000000000000000000/T";

const answer = (exitCode: number, stdout = "", stderr = "") =>
  Effect.succeed({ exitCode, stderr, stdout });

/** What the manager answers to one request, and the services it then holds. */
const respond = (
  loaded: Set<string>,
  refuseLoad: boolean,
  [verb, target = "", path = ""]: readonly string[],
) => {
  const label = basename(target);
  if (verb === "print") {
    return loaded.has(label)
      ? answer(0, `${target} = {\n\tstate = running\n\n\tpid = 4242\n}\n`)
      : answer(113, "", "Could not find service.\n");
  }
  if (verb === "bootstrap" && refuseLoad) {
    return answer(5, "", "Bootstrap failed: 5: Input/output error\n");
  }
  if (verb === "bootstrap") loaded.add(basename(path, ".plist"));
  if (verb === "bootout") loaded.delete(label);
  return answer(0);
};

/**
 * A service manager that holds its services in memory. It answers the four
 * requests the service code makes and records each one, so no real service
 * is ever loaded. It names `temporaryDirectory` as the system does, with a
 * final `/` and a line end, unless a test gives the whole answer.
 */
export const fakeServiceManager = (
  options: {
    readonly refuseLoad?: true;
    readonly temporaryAnswer?: { exitCode: number; stdout: string };
    readonly temporaryDirectory?: string;
  } = {},
) => {
  const calls: string[][] = [];
  const loaded = new Set<string>();
  const run = (arguments_: readonly string[]) => {
    calls.push([...arguments_]);
    return respond(loaded, options.refuseLoad === true, arguments_);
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
    loaded,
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
