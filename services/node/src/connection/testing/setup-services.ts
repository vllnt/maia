import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { Effect, Layer } from "effect";

import { CODEX_WORKER_PROMPT_ARGUMENTS } from "../../harness/codex/index.js";
import { InstalledHarnessScanner } from "../../harness/installed/index.js";
import {
  executeIntegrationAuthorizationRequest,
  type IntegrationAuthorizationApplication,
} from "../../integration-authorization/index.js";
import type { ResolvedProfilePaths } from "../../runtime/index.js";
import { unavailableProcessResourceManagerHealth } from "../../runtime/process/resource/index.js";
import { nodeDatabaseInternals } from "../../storage/database/index.js";
import {
  makeVendorCliService,
  type SystemSetupServices,
} from "../system/index.js";

import { type VendorFakes, vendorFakes, writeFake } from "./vendor-fakes.js";

export const ACTOR = "actor_local_user";

const platform = Layer.mergeAll(
  NodeFileSystem.layer,
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
);

const pathsIn = (root: string): ResolvedProfilePaths => ({
  connectionDescriptorPath: join(root, "connection.json"),
  credentialPath: join(root, "auth.token"),
  databasePath: join(root, "maia.sqlite"),
  endpointAddress: join(root, "node.sock"),
  lockPath: join(root, "instance.lock"),
  observabilityPath: join(root, "events.ndjson"),
  profile: "test",
  runtimeDirectory: root,
  stateDirectory: root,
  transport: "unix",
});

/** Approval snapshots a native `claude`; detection runs the shell fake. */
const nativeClaude = (fakes: VendorFakes) =>
  Effect.promise(async () => {
    const directory = join(fakes.root, "native");
    await mkdir(directory);
    await writeFile(
      join(directory, "claude"),
      Buffer.concat([Buffer.from("cffaedfe", "hex"), Buffer.from("claude")]),
      { mode: 0o755 },
    );
    return directory;
  });

const neverSpawns: IntegrationAuthorizationApplication["manager"] = {
  activeCount: Effect.succeed(0),
  health: Effect.succeed(unavailableProcessResourceManagerHealth),
  refresh: Effect.void,
  spawn: () => Effect.die("Setup never spawns through the manager."),
};

const openDatabase = (fakes: VendorFakes) =>
  Effect.acquireRelease(
    nodeDatabaseInternals.acquireAtVersion(
      pathsIn(fakes.root),
      nodeDatabaseInternals.latestSchemaVersion,
    ),
    (resource) => Effect.orDie(resource.release),
  );

type Database = Effect.Success<ReturnType<typeof openDatabase>>;

type SetupOptions = {
  readonly claude?: false;
  /** The Node's PATH; the fakes' `bin` when absent. */
  readonly path?: string;
};

const scannerOver = (path: string) =>
  InstalledHarnessScanner.pipe(
    Effect.provide(InstalledHarnessScanner.layerFromStartupPath(path)),
  );

const integrationOver = (
  fakes: VendorFakes,
  database: Database,
  options: SetupOptions &
    Pick<IntegrationAuthorizationApplication, "codexVersion">,
) =>
  Effect.gen(function* () {
    const application: IntegrationAuthorizationApplication = {
      ...(options.codexVersion === undefined
        ? {}
        : { codexVersion: options.codexVersion }),
      ...(options.claude === false
        ? {}
        : {
            claudeCode: {
              pathValue: yield* nativeClaude(fakes),
              stateDirectory: fakes.root,
            },
          }),
      database,
      installedHarnesses: yield* scannerOver(options.path ?? fakes.bin),
      manager: neverSpawns,
      searchPath: options.path ?? fakes.bin,
    };
    return (
      request: Parameters<SystemSetupServices["integration"]>[0],
      commandId: string,
    ) =>
      executeIntegrationAuthorizationRequest(application, request, commandId);
  });

/**
 * A real Node database, integration application and vendor CLI reader over
 * the fakes. Claude approval snapshots a native fake (`claude: false` leaves
 * it out); Codex and pi approval resolve the fakes detection finds.
 */
export const openSetup = (fakes: VendorFakes, options: SetupOptions = {}) =>
  Effect.gen(function* () {
    const database = yield* openDatabase(fakes);
    const vendorCli = yield* makeVendorCliService({
      codexWorkerPromptArguments: CODEX_WORKER_PROMPT_ARGUMENTS,
      environment: {
        ["HOME"]: fakes.home,
        ["PATH"]: options.path ?? fakes.bin,
      },
      maiaVersion: "0.1.0",
      systemDirectories: [fakes.system],
    }).pipe(Effect.provide(platform));
    const services: SystemSetupServices = {
      database,
      integration: yield* integrationOver(fakes, database, {
        ...options,
        codexVersion: vendorCli.codexVersion,
      }),
      vendorCli,
    };
    return services;
  });

export const signedIn = (claude: "signed-in" | "signed-out") =>
  Effect.gen(function* () {
    const fakes = yield* vendorFakes;
    yield* writeFake(fakes, "claude", { state: claude });
    yield* writeFake(fakes, "codex", { state: "signed-in" });
    return fakes;
  });
