import { hostname } from "node:os";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type { LocalNodeStatusResult } from "@maiaos/protocol";
import { Clock, Config, DateTime, Effect } from "effect";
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
import { HostCapacity, hostFactsOf } from "../session/admission/index.js";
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

/** The longest host name `node.status` sends, the most a DNS name holds. */
const HOST_NAME_LIMIT = 253;

/**
 * The name the operating system gives the host, trimmed, without control
 * characters; none when it gives none or one longer than a DNS name.
 * @param name - the host name as the operating system reports it
 * @returns the name `node.status` sends, or none
 */
export const hostNameOf = (name: string): string | undefined => {
  const trimmed = name.replaceAll(/\p{Cc}/gu, "").trim();
  return trimmed === "" || trimmed.length > HOST_NAME_LIMIT
    ? undefined
    : trimmed;
};

/** The host's name, read on each status; a host that cannot give one gives none. */
const readHostName = Effect.sync(() => hostNameOf(hostname())).pipe(
  Effect.catchDefect(() => Effect.undefined),
);

/** The source checkout a development Node runs from. */
export type NodeCheckout = NonNullable<LocalNodeStatusResult["checkout"]>;

/** Which build runs: its release version and the source commit it embeds. */
export type NodeBuild = {
  readonly checkout?: NodeCheckout;
  readonly commit?: string;
  readonly version?: string;
};

const FULL_COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const BRANCH_NAME = /^[\w./+-]{1,255}$/u;

/**
 * The checkout a launcher names: a full commit, and the branch when its name
 * fits the protocol's pattern (a detached HEAD names none). Anything else is
 * no checkout.
 * @param commit - the full commit, or empty
 * @param branch - the branch name, or empty
 * @returns the checkout, or none
 */
export const checkoutOf = (
  commit: string,
  branch: string,
): NodeCheckout | undefined =>
  FULL_COMMIT.test(commit)
    ? { ...(BRANCH_NAME.test(branch) ? { branch } : {}), commit }
    : undefined;

const variable = (name: string) =>
  Config.String(name).pipe(
    Config.withDefault(""),
    Effect.orElseSucceed(() => ""),
  );

/**
 * The checkout `pnpm dev:node` and `pnpm dev:self` name in
 * `MAIA_DEV_CHECKOUT_COMMIT` and `MAIA_DEV_CHECKOUT_BRANCH`. A build that
 * embeds a release commit never reads it. The badge it feeds is a label, not
 * a proof of what runs.
 */
export const readDevelopmentCheckout: Effect.Effect<NodeCheckout | undefined> =
  Effect.map(
    Effect.all([
      variable("MAIA_DEV_CHECKOUT_COMMIT"),
      variable("MAIA_DEV_CHECKOUT_BRANCH"),
    ]),
    ([commit, branch]) => checkoutOf(commit, branch),
  );

export type StatusInput = {
  readonly admissionCaps?: AdmissionCaps;
  readonly context: {
    readonly actor: { getSnapshot: () => { readonly value: StateValue } };
    readonly instanceId: string;
  };
  readonly options?: NodeBuild & {
    readonly headlessApprovals?: "off" | "on";
    readonly hostAuthority?: HostAuthoritySetting;
  };
  /** With a `stateDirectory`, status reads the host's load, memory and disk there. */
  readonly paths: {
    readonly profile: string;
    readonly stateDirectory?: string;
  };
  readonly startedAt: string;
};

/** What `node.status` says of the build: each of its facts the build has. */
const buildFacts = ({ checkout, commit, version }: NodeBuild = {}) => ({
  ...(checkout === undefined ? {} : { checkout }),
  ...(commit === undefined ? {} : { commit }),
  ...(version === undefined ? {} : { version }),
});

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
    const hostName = yield* readHostName;
    return {
      admissionCaps: input.admissionCaps ?? defaultAdmissionCaps,
      ...buildFacts(input.options),
      ...(executorHost === undefined ? {} : { executorHost }),
      headlessApprovals: input.options?.headlessApprovals ?? "on",
      ...(host === undefined ? {} : { host }),
      ...(hostName === undefined ? {} : { hostName }),
      hostAuthority: input.options?.hostAuthority ?? "disabled",
      instanceId: input.context.instanceId,
      lifecycle: describeNodeLifecycle(input.context.actor.getSnapshot().value),
      method: "node.status",
      pid: process.pid,
      processResources,
      profile,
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
