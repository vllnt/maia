import { dirname, join, sep } from "node:path";

import type {
  ConnectionExecutor,
  DetectedExecutor,
  HarnessChangeBlockedReason,
} from "@maiaos/protocol";
import { Effect, Option } from "effect";

import { VENDOR_FACTS } from "../../harness/registry/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";

import type { HarnessInstallerService } from "./npm.js";
import { npmInstallArguments } from "./npm.js";
import { eligibleRelease } from "./release.js";

export type ChangeKind = "install" | "update";

export type ChangePlan = {
  readonly command: string;
  readonly from?: string;
  readonly package: string;
  readonly prefix: string;
  readonly publishedAt: string;
  readonly version: string;
};

export type PlanOutcome =
  | {
      readonly hint?: string;
      readonly reason: HarnessChangeBlockedReason;
      readonly state: "blocked";
    }
  | { readonly plan: ChangePlan; readonly state: "ready" };

/** Finds a CLI and reads its `--version` alone, as the Node's vendor CLI reader does. */
export type VersionProbe = {
  readonly detect: (
    executor: ConnectionExecutor,
    options: { readonly versionOnly: true },
  ) => Effect.Effect<Pick<DetectedExecutor, "binary">>;
};

export type PlanServices = {
  readonly installer: HarnessInstallerService;
  readonly now: Effect.Effect<Date>;
  readonly vendorCli: VersionProbe;
};

/** The per-user bin folders npm can own, as the Node's lookup also searches them. */
const USER_BIN_FOLDERS = [
  [".local", "bin"],
  [".npm-global", "bin"],
] as const;

const blocked = (
  reason: HarnessChangeBlockedReason,
  hint?: string,
): PlanOutcome =>
  hint === undefined
    ? { reason, state: "blocked" }
    : { hint, reason, state: "blocked" };

export const npmName = (executor: ConnectionExecutor): string =>
  decodeURIComponent(VENDOR_FACTS[executor].npmPackage);

/** The first PATH folder that is a per-user bin folder; its parent is the npm prefix. */
const installPrefix = (
  installer: HarnessInstallerService,
): string | undefined => {
  const { home, pathDirectories } = installer;
  if (home === undefined) return undefined;
  const userBins = new Set(
    USER_BIN_FOLDERS.map((parts) => join(home, ...parts)),
  );
  const bin = pathDirectories.find((directory) => userBins.has(directory));
  return bin === undefined ? undefined : dirname(bin);
};

/**
 * The npm prefix that owns an installed binary, when npm installed it there
 * for this user: the binary sits in `<prefix>/bin` and resolves into the
 * vendor package under `<prefix>/lib/node_modules`, inside the home, in a
 * folder the Node can write. Both sides resolve links first, as a home or
 * temp folder may sit behind one.
 */
const npmPrefixOf = (
  services: PlanServices,
  executor: ConnectionExecutor,
  binary: string,
): Effect.Effect<Option.Option<string>> => {
  const { home } = services.installer;
  const prefix = dirname(dirname(binary));
  const packageRoot = join(prefix, "lib", "node_modules", npmName(executor));
  if (home === undefined || !prefix.startsWith(home + sep))
    return Effect.succeedNone;
  const { realPath, writable } = services.installer;
  return Effect.all([
    realPath(binary),
    realPath(packageRoot),
    writable(packageRoot),
  ]).pipe(
    Effect.map(([real, root, canWrite]) =>
      canWrite &&
      Option.isSome(real) &&
      Option.isSome(root) &&
      real.value.startsWith(root.value + sep)
        ? Option.some(prefix)
        : Option.none(),
    ),
  );
};

/** Who confirms a change: a person, whose install runs the vendor's scripts, or the Node unattended, whose install runs none. */
export type ChangeMode = "person" | "unattended";

const readyPlan = (
  executor: ConnectionExecutor,
  target: {
    readonly from?: string;
    readonly mode: ChangeMode;
    readonly prefix: string;
  },
  release: { readonly publishedAt: string; readonly version: string },
): PlanOutcome => {
  const name = npmName(executor);
  const arguments_ = npmInstallArguments({
    ...(target.mode === "unattended" ? { ignoreScripts: true } : {}),
    package: name,
    prefix: target.prefix,
    version: release.version,
  });
  return {
    plan: {
      command: ["npm", ...arguments_].join(" "),
      ...(target.from === undefined ? {} : { from: target.from }),
      package: name,
      prefix: target.prefix,
      publishedAt: release.publishedAt,
      version: release.version,
    },
    state: "ready",
  };
};

const releaseFor = (
  services: PlanServices,
  executor: ConnectionExecutor,
  above?: string,
) =>
  Effect.zip(
    services.installer.releaseTimes(npmName(executor)),
    services.now,
  ).pipe(Effect.map(([times, now]) => eligibleRelease(times, now, above)));

const planInstall = Effect.fn("HarnessChange.planInstall")(function* (
  services: PlanServices,
  executor: ConnectionExecutor,
  mode: ChangeMode,
): Effect.fn.Return<PlanOutcome, NodeRuntimeError> {
  const probe = yield* services.vendorCli.detect(executor, {
    versionOnly: true,
  });
  if (probe.binary.found) return blocked("already-installed");
  if (Option.isNone(yield* services.installer.npm))
    return blocked("npm-missing");
  const prefix = installPrefix(services.installer);
  if (prefix === undefined) return blocked("not-on-node-path");
  const release = yield* releaseFor(services, executor);
  return release === undefined
    ? blocked("no-eligible-version")
    : readyPlan(executor, { mode, prefix }, release);
});

const planUpdate = Effect.fn("HarnessChange.planUpdate")(function* (
  services: PlanServices,
  executor: ConnectionExecutor,
  mode: ChangeMode,
): Effect.fn.Return<PlanOutcome, NodeRuntimeError> {
  const probe = yield* services.vendorCli.detect(executor, {
    versionOnly: true,
  });
  const { binary } = probe;
  if (!binary.found) return blocked("not-installed");
  if (Option.isNone(yield* services.installer.npm))
    return blocked("npm-missing");
  const prefix = yield* npmPrefixOf(services, executor, binary.path);
  if (Option.isNone(prefix))
    return blocked(
      "installed-another-way",
      VENDOR_FACTS[executor].updateCommand,
    );
  const release = yield* releaseFor(services, executor, binary.version);
  if (release === undefined) return blocked("no-eligible-version");
  return readyPlan(
    executor,
    {
      ...(binary.version === undefined ? {} : { from: binary.version }),
      mode,
      prefix: prefix.value,
    },
    release,
  );
});

/** What an install or update of one CLI would do on this machine now, for a person or unattended. */
export const planChange = (
  services: PlanServices,
  {
    executor,
    kind,
    mode,
  }: {
    readonly executor: ConnectionExecutor;
    readonly kind: ChangeKind;
    readonly mode: ChangeMode;
  },
): Effect.Effect<PlanOutcome, NodeRuntimeError> =>
  kind === "install"
    ? planInstall(services, executor, mode)
    : planUpdate(services, executor, mode);
