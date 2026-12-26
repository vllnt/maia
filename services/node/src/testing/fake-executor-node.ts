import { basename } from "node:path";
import { fileURLToPath } from "node:url";

import {
  type NodeApiEndpoint,
  nodeApiReadyRecordSchema,
} from "@maiaos/protocol";
import { Deferred, Effect, Fiber, FileSystem } from "effect";
import { constVoid } from "effect/Function";

import {
  type MakeExecutorRuntimes,
  type RunDesktopNodeOptions,
  runDesktopNodeWithExecutors,
  type TestNodeHost,
} from "../application/index.js";
import { PROCESS_HOST_PROTOCOL_VERSION } from "../runtime/process/resource/index.js";

import {
  createInteractionTestRepository,
  interactionCliResult,
  interactionTestProfile,
  runInteractionTestCli,
} from "./built-interaction.js";
import { idleHostCapacity } from "./executor-node/index.js";
import { makeFakeExecutorRuntimes } from "./executors/index.js";

export const nodeBundle = fileURLToPath(
  new URL("../../dist/bin/maia-node.mjs", import.meta.url),
);
const releaseManifest = fileURLToPath(
  new URL("../../dist/bin/maia-node.release.json", import.meta.url),
);

type Release = {
  readonly artifacts: readonly {
    readonly path: string;
    readonly role: string;
    readonly sha256: string;
  }[];
};

/**
 * The test process host the built interaction tests use: the macOS native
 * host of this build, or the cooperative Linux fixture.
 */
const processHostOptions: Effect.Effect<
  {
    readonly environment: readonly (readonly [string, string])[];
    readonly options: Partial<
      Pick<
        RunDesktopNodeOptions,
        "nativeProcessHostIdentity" | "nodeExecutablePath"
      >
    >;
  },
  unknown,
  FileSystem.FileSystem
> = Effect.gen(function* () {
  if (process.platform === "linux")
    return {
      environment: [["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE", "1"]],
      options: {},
    };
  const fs = yield* FileSystem.FileSystem;
  const release = JSON.parse(
    yield* fs.readFileString(releaseManifest),
  ) as Release;
  const helper = release.artifacts.find(
    (artifact) => artifact.role === "native-helper",
  );
  if (helper === undefined)
    return yield* Effect.fail(new Error("No native process host built."));
  return {
    environment: [],
    options: {
      nativeProcessHostIdentity: {
        basename: basename(helper.path),
        protocolVersion: PROCESS_HOST_PROTOCOL_VERSION,
        sha256: helper.sha256,
        targetTriple: "darwin-arm64" as const,
      },
      nodeExecutablePath: nodeBundle,
    },
  };
});

/** Sets test-mode variables for the in-process Node and restores them after. */
const withTestMode = (variables: readonly (readonly [string, string])[]) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const all = [["MAIA_TEST_MODE", "1"], ...variables] as const;
      const previous = all.map(([name]) => [name, process.env[name]] as const);
      all.forEach(([name, value]) => {
        process.env[name] = value;
      });
      return previous;
    }),
    (previous) =>
      Effect.sync(() => {
        previous.forEach(([name, value]) => {
          if (value === undefined) Reflect.deleteProperty(process.env, name);
          else process.env[name] = value;
        });
      }),
  );

/** Node output that resolves `ready` with the Node API's endpoint once it reports readiness. */
const readinessIo = (ready: Deferred.Deferred<NodeApiEndpoint>) => {
  const stdout = { text: "" };
  return {
    stderr: constVoid,
    stdout: (text: string) => {
      stdout.text += text;
      // A complete line: the record may arrive in more than one chunk.
      const line = stdout.text
        .split("\n")
        .slice(0, -1)
        .find((candidate) => candidate.includes('"maia.node-api.ready"'));
      if (line !== undefined)
        Deferred.doneUnsafe(
          ready,
          Effect.sync(
            () => nodeApiReadyRecordSchema.parse(JSON.parse(line)).endpoint,
          ),
        );
    },
  };
};

/** Waits for the Node's readiness line; fails if the Node ends first. */
const untilReady = (
  ready: Deferred.Deferred<NodeApiEndpoint>,
  node: Fiber.Fiber<unknown, unknown>,
) =>
  Deferred.await(ready).pipe(
    Effect.raceFirst(
      Fiber.join(node).pipe(
        Effect.andThen(Effect.fail(new Error("Node ended before readiness."))),
      ),
    ),
    Effect.timeout("8 seconds"),
  );

/**
 * A whole Node in this process whose vendor executors are the fakes, or
 * `executors`. It starts no real process, so by default it reads an unloaded
 * host and host load never refuses it; `nodeHost` gives another host or, as
 * `processResources`, another process manager such as the real Linux process
 * host that keeps Terminals, and may turn host-authority Sessions on.
 */
export const startFakeExecutorNode = (
  root: string,
  executors: MakeExecutorRuntimes = makeFakeExecutorRuntimes,
  nodeHost?: TestNodeHost & Pick<RunDesktopNodeOptions, "hostAuthority">,
) =>
  Effect.gen(function* () {
    const host = yield* processHostOptions;
    yield* withTestMode(host.environment);
    const ready = yield* Deferred.make<NodeApiEndpoint>();
    const options = {
      ...host.options,
      hostAuthority: nodeHost?.hostAuthority,
      io: readinessIo(ready),
      profile: interactionTestProfile,
      runtimeRootOverride: root,
      version: "0.0.0-coordinator-test",
    };
    const fiber = yield* Effect.acquireRelease(
      Effect.forkChild(
        runDesktopNodeWithExecutors(
          options,
          executors,
          nodeHost ?? { capacity: idleHostCapacity },
        ),
      ),
      Fiber.interrupt,
    );
    const endpoint = yield* untilReady(ready, fiber);
    return { endpoint, origin: endpoint.origin };
  });

const projectIdOf = (registered: unknown): string => {
  const projectId =
    typeof registered === "object" && registered !== null
      ? Reflect.get(registered, "projectId")
      : undefined;
  if (typeof projectId !== "string")
    throw new Error("project register returned no Project ID.");
  return projectId;
};

/** Offers an account to a Project the way a person does: preview, then confirm the piped preview. */
export const grantToProject = (root: string, projectId: string, name: string) =>
  Effect.gen(function* () {
    const preview = interactionCliResult(
      yield* runInteractionTestCli(root, [
        "connection",
        "grant",
        "set",
        name,
        "--project",
        projectId,
        "--dry-run",
      ]),
    );
    interactionCliResult(
      yield* runInteractionTestCli(
        root,
        ["connection", "grant", "set", "--confirm-stdin"],
        preview,
      ),
    );
  });

const connectionCreate = (
  name: string,
  executor: string,
  maxSessions?: number,
) => [
  "connection",
  "create",
  "--name",
  name,
  "--harness",
  executor,
  "--root",
  "maia-managed",
  ...(maxSessions === undefined ? [] : ["--max-sessions", String(maxSessions)]),
];

/** What a person does once: add the repository and two accounts, and grant both to its Project. `maxSessions` raises the accounts' live Session limit. */
export const setUpAsPerson = (root: string, maxSessions?: number) =>
  Effect.gen(function* () {
    const repository = yield* createInteractionTestRepository(root);
    const projectId = projectIdOf(
      interactionCliResult(
        yield* runInteractionTestCli(root, ["project", "register", repository]),
      ),
    );
    yield* Effect.forEach(
      [
        ["codex-1", "codex-cli"],
        ["claude-1", "claude-code"],
      ] as const,
      ([name, executor]) =>
        runInteractionTestCli(
          root,
          connectionCreate(name, executor, maxSessions),
        ).pipe(
          Effect.map(interactionCliResult),
          Effect.andThen(grantToProject(root, projectId, name)),
        ),
      { discard: true },
    );
  });
