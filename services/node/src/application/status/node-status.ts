import { hostname } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type { LocalNodeStatusResult } from "@maiaos/protocol";
import { Clock, Config, Effect, FileSystem, Option } from "effect";
import type { StateValue } from "xstate";

import {
  type AdmissionCaps,
  defaultAdmissionCaps,
} from "../../configuration/index.js";
import { hostWithheldReason } from "../../harness/claude/index.js";
import {
  type ExecutorHost,
  readExecutorHost,
} from "../../harness/sandbox-host/index.js";
import { describeNodeLifecycle } from "../../lifecycle/index.js";
import { defaultProviderPoolUserRoot } from "../../provider/index.js";
import {
  callerAdmits,
  CallerOperations,
} from "../../runtime/node-api/request/index.js";
import type { ProcessResourceManager } from "../../runtime/process/resource/index.js";
import {
  type ContributorRecord,
  contributorResources,
  type HostHealthWindow,
  readHostStatus,
  type SessionUsage,
} from "../../session/admission/index.js";
import type { HostAuthoritySetting } from "../../session/host-authority/index.js";
import type {
  DatabaseHealth,
  NodeDatabaseResource,
} from "../../storage/database/index.js";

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
 * What no worker tree reads on Linux: the profile runtime directory (its
 * connection descriptor and the operator's bearer) and the Maia auth file.
 */
export const workerReadDenials = (
  runtimeDirectory: string,
  environment: NodeJS.ProcessEnv,
): readonly string[] => [
  runtimeDirectory,
  join(defaultProviderPoolUserRoot(environment), "auth.json"),
];

/**
 * What the host check locates, for admission and status alike: the worker
 * read denials and the Node's state folder, which the Codex profile denies
 * too. Codex's Linux sandbox cannot mount a denial inside `/tmp`.
 */
export const hostCheckDenials = (
  paths: {
    readonly runtimeDirectory: string;
    readonly stateDirectory?: string;
  },
  environment: NodeJS.ProcessEnv,
): readonly string[] => [
  ...workerReadDenials(paths.runtimeDirectory, environment),
  ...(paths.stateDirectory === undefined ? [] : [paths.stateDirectory]),
];

/**
 * What this Linux host gives the vendor executors' own sandboxes, read on
 * each use from the Node's PATH, the kernel and where the host check's
 * denials lie (`hostCheckDenials`); nothing on other platforms.
 */
export const nodeExecutorHost = (
  readDenials: readonly string[],
): Effect.Effect<ExecutorHost | undefined> =>
  process.platform === "linux"
    ? Config.String("PATH").pipe(
        Config.withDefault(""),
        Effect.orElseSucceed(() => ""),
        Effect.flatMap((path) =>
          Effect.all([
            readExecutorHost({ path, readDenials }),
            procEnvironMitigationOnHost,
          ]),
        ),
        Effect.map(([host, procEnvironMitigation]): ExecutorHost => ({
          ...host,
          procEnvironMitigation,
        })),
        Effect.provide(NodeFileSystem.layer),
      )
    : Effect.undefined;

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
  /** The environment worker launches inherit; with a `runtimeDirectory`, status reads where the host check's denials lie. */
  readonly executorEnvironment?: Readonly<NodeJS.ProcessEnv>;
  readonly hostCpu?: HostHealthWindow["Service"]["cpu"];
  readonly options?: NodeBuild & {
    readonly headlessApprovals?: "off" | "on";
    readonly hostAuthority?: HostAuthoritySetting;
  };
  /** With a `stateDirectory`, status reads the host's load, memory and disk there. */
  readonly paths: {
    readonly profile: string;
    readonly runtimeDirectory?: string;
    readonly stateDirectory?: string;
  };
  /** With them, a pressure read names the Sessions behind CPU or memory pressure. */
  readonly sessions?: StatusSessions;
  readonly startedAt: string;
};

/** The denials status locates (`hostCheckDenials`), when it knows the Node's runtime folder and environment. */
export const statusReadDenials = ({
  executorEnvironment,
  paths,
}: StatusInput): readonly string[] =>
  paths.runtimeDirectory === undefined || executorEnvironment === undefined
    ? []
    : hostCheckDenials(
        {
          runtimeDirectory: paths.runtimeDirectory,
          ...(paths.stateDirectory === undefined
            ? {}
            : { stateDirectory: paths.stateDirectory }),
        },
        executorEnvironment,
      );

/** What `node.status` says of the build: each of its facts the build has. */
const buildFacts = ({ checkout, commit, version }: NodeBuild = {}) => ({
  ...(checkout === undefined ? {} : { checkout }),
  ...(commit === undefined ? {} : { commit }),
  ...(version === undefined ? {} : { version }),
});

const statusOfHost = (
  stateDirectory: string | undefined,
  hostHealthDetail?: "pressure" | true,
  hostCpu?: StatusInput["hostCpu"],
) =>
  stateDirectory === undefined
    ? Effect.succeed<Pick<LocalNodeStatusResult, "host" | "hostHealth">>({})
    : readHostStatus(stateDirectory, hostHealthDetail, hostCpu).pipe(
        Effect.provide(NodeFileSystem.layer),
      );

/** The live Sessions a pressure read may name: their usage, and each one's record. */
export type StatusSessions = {
  readonly record: (
    sessionId: string,
  ) => Effect.Effect<ContributorRecord | undefined>;
  readonly usage: Effect.Effect<readonly SessionUsage[]>;
  readonly window: HostHealthWindow["Service"]["contributors"];
};

type HostStatus = Pick<LocalNodeStatusResult, "host" | "hostHealth">;

/** Adds the Sessions behind the pressure for a caller that may list and observe them, never another: a Session credential learns none. */
export const withContributors = Effect.fn("DesktopNode.statusContributors")(
  function* (sessions: StatusSessions, host: HostStatus) {
    const gate = yield* CallerOperations;
    const { hostHealth } = host;
    if (
      hostHealth === undefined ||
      !callerAdmits(gate, "session.list") ||
      !callerAdmits(gate, "session.observe")
    )
      return host;
    const measured = yield* sessions.window(
      yield* sessions.usage,
      yield* Clock.currentTimeMillis,
      contributorResources(hostHealth.pressure),
    );
    const named = yield* Effect.forEach(measured, (item) =>
      Effect.map(sessions.record(item.sessionId), (found) =>
        found === undefined ? [] : [{ ...item, ...found }],
      ),
    );
    const contributors = named.flat();
    return contributors.length === 0
      ? host
      : { ...host, hostHealth: { ...hostHealth, contributors } };
  },
);

/** The host's readings; a pressure read also names the Sessions behind them. */
const hostStatusOf = (input: StatusInput, detail?: "pressure" | true) =>
  Effect.flatMap(
    statusOfHost(input.paths.stateDirectory, detail, input.hostCpu),
    (host) =>
      detail === "pressure" && input.sessions !== undefined
        ? withContributors(input.sessions, host)
        : Effect.succeed(host),
  );

/** Builds `node.status`; each run reads storage health and the host again. */
export const createStatus = (
  input: StatusInput,
  readHealth: (nowMs: number) => DatabaseHealth,
  manager: Pick<ProcessResourceManager["Service"], "health">,
) =>
  Effect.fn("DesktopNode.status")(function* (detail?: "pressure" | true) {
    const processResources = yield* manager.health;
    const executorHost = yield* nodeExecutorHost(statusReadDenials(input));
    const host = yield* hostStatusOf(input, detail);
    const hostName = yield* readHostName;
    return {
      admissionCaps: input.admissionCaps ?? defaultAdmissionCaps,
      ...buildFacts(input.options),
      ...(executorHost === undefined ? {} : { executorHost }),
      headlessApprovals: input.options?.headlessApprovals ?? "on",
      ...host,
      ...(hostName === undefined ? {} : { hostName }),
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
