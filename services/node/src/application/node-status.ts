import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type { LocalNodeStatusResult } from "@maiaos/protocol";
import { Clock, Config, DateTime, Effect, FileSystem, Option } from "effect";
import type { StateValue } from "xstate";

import {
  type AdmissionCaps,
  defaultAdmissionCaps,
} from "../configuration/index.js";
import { hostWithheldReason } from "../harness/claude/index.js";
import {
  type ExecutorHost,
  readExecutorHost,
} from "../harness/sandbox-host/index.js";
import { describeNodeLifecycle } from "../lifecycle/index.js";
import type { ProcessResourceManager } from "../runtime/process/resource/index.js";
import { HostCapacity, hostFactsOf } from "../session/admission/index.js";
import type { HostAuthoritySetting } from "../session/host-authority/index.js";
import type {
  DatabaseHealth,
  NodeDatabaseResource,
} from "../storage/database/index.js";

/** Whether this host withholds the coding sandbox's `/proc` mitigation from every Connection, and why. */
const procEnvironMitigationOnHost = FileSystem.FileSystem.pipe(
  Effect.flatMap(hostWithheldReason),
  Effect.map((reason): NonNullable<ExecutorHost["procEnvironMitigation"]> =>
    Option.isSome(reason)
      ? { reason: reason.value.slice(0, 512), state: "withheld" }
      : { state: "gateway_only" },
  ),
);

/**
 * What this Linux host gives the vendor executors' own sandboxes, read on
 * each use from the Node's PATH and the kernel; nothing on other platforms.
 */
export const nodeExecutorHost: Effect.Effect<ExecutorHost | undefined> =
  process.platform === "linux"
    ? Config.String("PATH").pipe(
        Config.withDefault(""),
        Effect.orElseSucceed(() => ""),
        Effect.flatMap((path) =>
          Effect.all([readExecutorHost({ path }), procEnvironMitigationOnHost]),
        ),
        Effect.map(([host, procEnvironMitigation]): ExecutorHost => ({
          ...host,
          procEnvironMitigation,
        })),
        Effect.provide(NodeFileSystem.layer),
      )
    : Effect.undefined;

/**
 * The host's CPU load, memory and state disk, read now and stamped with the
 * time. A host that cannot read one of them, or reads one that is not a
 * number, gives none: the fleet view shows it as unknown, never as zero.
 */
const readHost = (stateDirectory: string | undefined) =>
  stateDirectory === undefined
    ? Effect.undefined
    : Effect.gen(function* () {
        const { read } = yield* HostCapacity;
        const facts = hostFactsOf(yield* read);
        return Object.values(facts).every(Number.isFinite)
          ? { ...facts, observedAt: DateTime.formatIso(yield* DateTime.now) }
          : undefined;
      }).pipe(
        Effect.provide(HostCapacity.layer(stateDirectory)),
        Effect.provide(NodeFileSystem.layer),
        Effect.catch(() => Effect.undefined),
      );

export type StatusInput = {
  readonly admissionCaps?: AdmissionCaps;
  readonly context: {
    readonly actor: { getSnapshot: () => { readonly value: StateValue } };
    readonly instanceId: string;
  };
  readonly options?: {
    readonly headlessApprovals?: "off" | "on";
    readonly hostAuthority?: HostAuthoritySetting;
    readonly version?: string;
  };
  /** With a `stateDirectory`, status reads the host's load, memory and disk there. */
  readonly paths: {
    readonly profile: string;
    readonly stateDirectory?: string;
  };
  readonly startedAt: string;
};

/** Builds `node.status`; each run reads storage health and the host again. */
export const createStatus = (
  input: StatusInput,
  readHealth: (nowMs: number) => DatabaseHealth,
  manager: Pick<ProcessResourceManager["Service"], "health">,
) =>
  Effect.fn("DesktopNode.status")(function* () {
    const processResources = yield* manager.health;
    const executorHost = yield* nodeExecutorHost;
    const { profile, stateDirectory } = input.paths;
    const host = yield* readHost(stateDirectory);
    const version = input.options?.version;
    return {
      admissionCaps: input.admissionCaps ?? defaultAdmissionCaps,
      ...(executorHost === undefined ? {} : { executorHost }),
      headlessApprovals: input.options?.headlessApprovals ?? "on",
      ...(host === undefined ? {} : { host }),
      hostAuthority: input.options?.hostAuthority ?? "disabled",
      instanceId: input.context.instanceId,
      lifecycle: describeNodeLifecycle(input.context.actor.getSnapshot().value),
      method: "node.status",
      pid: process.pid,
      processResources,
      profile,
      startedAt: input.startedAt,
      storage: readHealth(yield* Clock.currentTimeMillis),
      ...(version === undefined ? {} : { version }),
    } satisfies LocalNodeStatusResult;
  });

export const configuredStatus = (
  input: StatusInput,
  database: Pick<NodeDatabaseResource, "admissionCaps" | "health">,
  manager: Pick<ProcessResourceManager["Service"], "health">,
) =>
  createStatus(
    { ...input, admissionCaps: database.admissionCaps ?? defaultAdmissionCaps },
    database.health,
    manager,
  );
