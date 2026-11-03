import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type { LocalNodeStatusResult } from "@maiaos/protocol";
import { Clock, Config, Effect } from "effect";
import type { StateValue } from "xstate";

import {
  type AdmissionCaps,
  defaultAdmissionCaps,
} from "../configuration/index.js";
import {
  type ExecutorHost,
  readExecutorHost,
} from "../harness/sandbox-host/index.js";
import { describeNodeLifecycle } from "../lifecycle/index.js";
import type { ProcessResourceManager } from "../runtime/process/resource/index.js";
import type { HostAuthoritySetting } from "../session/host-authority/index.js";
import type {
  DatabaseHealth,
  NodeDatabaseResource,
} from "../storage/database/index.js";

/**
 * What this Linux host gives the vendor executors' own sandboxes, read on
 * each use from the Node's PATH and the kernel; nothing on other platforms.
 */
export const nodeExecutorHost: Effect.Effect<ExecutorHost | undefined> =
  process.platform === "linux"
    ? Config.String("PATH").pipe(
        Config.withDefault(""),
        Effect.orElseSucceed(() => ""),
        Effect.flatMap((path) => readExecutorHost({ path })),
        Effect.provide(NodeFileSystem.layer),
      )
    : Effect.undefined;

export type StatusInput = {
  readonly admissionCaps?: AdmissionCaps;
  readonly context: {
    readonly actor: { getSnapshot: () => { readonly value: StateValue } };
    readonly instanceId: string;
  };
  readonly options?: {
    readonly headlessApprovals?: "off" | "on";
    readonly hostAuthority?: HostAuthoritySetting;
  };
  readonly paths: { readonly profile: string };
  readonly startedAt: string;
};

/** Builds `node.status`; each run reads storage health again. */
export const createStatus = (
  input: StatusInput,
  readHealth: (nowMs: number) => DatabaseHealth,
  manager: Pick<ProcessResourceManager["Service"], "health">,
) =>
  Effect.fn("DesktopNode.status")(function* () {
    const processResources = yield* manager.health;
    const host = yield* nodeExecutorHost;
    return {
      admissionCaps: input.admissionCaps ?? defaultAdmissionCaps,
      ...(host === undefined ? {} : { executorHost: host }),
      headlessApprovals: input.options?.headlessApprovals ?? "on",
      hostAuthority: input.options?.hostAuthority ?? "disabled",
      instanceId: input.context.instanceId,
      lifecycle: describeNodeLifecycle(input.context.actor.getSnapshot().value),
      method: "node.status",
      pid: process.pid,
      processResources,
      profile: input.paths.profile,
      startedAt: input.startedAt,
      storage: readHealth(yield* Clock.currentTimeMillis),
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
