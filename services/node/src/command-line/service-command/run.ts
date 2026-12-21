import { homedir, tmpdir } from "node:os";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { Config, Effect, type FileSystem, Layer, Option } from "effect";

import { homeOf, layoutOf } from "../../release/index.js";
import {
  LOCAL_HOST,
  type RemoteCommand,
  remoteCommandFor,
} from "../../remote/command/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  installService,
  removeService,
  SERVICE_SCHEMA,
  type ServiceError,
  type ServiceHost,
  type ServiceManager,
  serviceManagerLayer,
  type ServiceResult,
  type ServiceStatus,
  showService,
} from "../../service/index.js";
import { currentActor } from "../release-command/index.js";

import type { ServiceCommandLine } from "./parse.js";
import { type MachineServiceStart, startMachineService } from "./start.js";

export type ServiceServices =
  FileSystem.FileSystem | RemoteCommand | ServiceManager;

export type NodeServiceResult =
  | (MachineServiceStart & {
      readonly command: "service.start";
      readonly profile: string;
      readonly schema: typeof SERVICE_SCHEMA;
      /** This `maia-node`'s version, so a caller that starts it needs no `--version` run. */
      readonly version: string;
    })
  | (ServiceResult & {
      readonly command: "service.install" | "service.remove";
      readonly schema: typeof SERVICE_SCHEMA;
    })
  | (ServiceStatus & {
      readonly command: "service.show";
      readonly schema: typeof SERVICE_SCHEMA;
    });

const runStart = (
  request: ServiceHost & { readonly profile: string },
  version: string,
) =>
  startMachineService(request).pipe(
    Effect.map((start): NodeServiceResult => ({
      ...start,
      command: "service.start",
      profile: request.profile,
      schema: SERVICE_SCHEMA,
      version,
    })),
  );

/** Runs one parsed service command on the machine `host` describes. */
export const runServiceCommand = (
  command: ServiceCommandLine,
  host: ServiceHost,
  version: string,
): Effect.Effect<NodeServiceResult, ServiceError, ServiceServices> => {
  const request = { ...host, ...command };
  if (command.command === "start") return runStart(request, version);
  if (command.command === "show") {
    return showService(request).pipe(
      Effect.map((status) => ({
        ...status,
        command: "service.show" as const,
        schema: SERVICE_SCHEMA,
      })),
    );
  }
  const [run, name] =
    command.command === "install"
      ? ([installService, "service.install"] as const)
      : ([removeService, "service.remove"] as const);
  return run(request).pipe(
    Effect.map((result) => ({
      ...result,
      command: name,
      schema: SERVICE_SCHEMA,
    })),
  );
};

const spawnerLayer = NodeChildProcessSpawner.layer.pipe(
  Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
);

/** The real files and service managers: launchd's, and this machine's systemd user manager. */
export const serviceServicesLayer: Layer.Layer<ServiceServices> =
  Layer.mergeAll(
    NodeFileSystem.layer,
    serviceManagerLayer.pipe(Layer.provide(spawnerLayer)),
    remoteCommandFor(LOCAL_HOST).pipe(Layer.provide(spawnerLayer)),
  );

/** This machine: its platform, the signed-in user and the Maia home. */
export const currentHost = (
  home: string | undefined,
): Effect.Effect<ServiceHost, NodeRuntimeError> =>
  Effect.gen(function* () {
    const { uid } = yield* currentActor;
    const searchPath = yield* Config.option(Config.String("PATH")).pipe(
      Effect.orDie,
    );
    return {
      layout: layoutOf(yield* homeOf(home)),
      platform: process.platform,
      searchPath: Option.getOrElse(searchPath, () => ""),
      temporaryDirectory: tmpdir(),
      uid,
      userHome: homedir(),
    };
  });
