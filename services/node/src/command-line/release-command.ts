import { userInfo } from "node:os";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { resolveMaiaHome } from "@maiaos/agent";
import { Config, Effect, type FileSystem, Layer, Option } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import {
  type FreeSpace,
  freeSpaceLayer,
  installRelease,
  layoutOf,
  listUpdates,
  readStatus,
  releaseHttpClientLayer,
  type ReleaseLayout,
  type ReleaseSource,
  releaseSourceLayer,
  type UpdateConfirmation,
  updateRelease,
  type UpdateResult,
  type UseConfirmation,
  type UsePlan,
  useRelease,
} from "../release/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import { INVALID_PROFILE_MESSAGE, isProfileName } from "./profile-name.js";

const RELEASE_SCHEMA = "maia.release/v1";
const TARGET_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.+-]{0,63}$/u;
const DIGEST_PATTERN = /^[0-9a-f]{64}$/u;
const CONFIRMATION_PATTERN = /^([0-9a-f]{32}):([0-9a-f]{64})$/u;

export const RELEASE_USAGE = [
  "maia-node release status [--json]",
  "maia-node release install <version|nightly|canary> [--json]",
  "maia-node release use <version|nightly|canary|previous> --profile <name> [--yes | --confirm <digest>] [--json]",
  "maia-node release update <version|nightly|canary> --profile <name> [--yes | --confirm <id:digest>] [--json]",
] as const;

export type ReleaseCommandLine =
  | {
      readonly command: "release-install";
      readonly json: boolean;
      readonly request: string;
    }
  | { readonly command: "release-status"; readonly json: boolean }
  | {
      readonly command: "release-update";
      readonly confirmation: UpdateConfirmation;
      readonly json: boolean;
      readonly profile: string;
      readonly request: string;
    }
  | {
      readonly command: "release-use";
      readonly confirmation: UseConfirmation;
      readonly json: boolean;
      readonly profile: string;
      readonly target: string;
    };

export type ReleaseServices =
  ChildProcessSpawner | FileSystem.FileSystem | FreeSpace | ReleaseSource;

export type NodeReleaseResult =
  | (UpdateResult & {
      readonly command: "release.update";
      readonly schema: typeof RELEASE_SCHEMA;
    })
  | {
      readonly alreadyInstalled: boolean;
      readonly command: "release.install";
      readonly schema: typeof RELEASE_SCHEMA;
      readonly version: string;
    }
  | {
      readonly applied: boolean;
      readonly command: "release.use";
      readonly plan: UsePlan;
      readonly schema: typeof RELEASE_SCHEMA;
    }
  | {
      readonly command: "release.status";
      readonly incomplete: readonly string[];
      readonly installed: readonly string[];
      readonly schema: typeof RELEASE_SCHEMA;
      readonly selected?: {
        readonly interpreter: string;
        readonly previous?: string;
        readonly profile: string;
        readonly version: string;
      };
      /** Updates that began and did not finish; run the same command again. */
      readonly unfinished?: readonly {
        readonly id: string;
        readonly to: string;
      }[];
    };

type UseOptions = {
  confirm?: string;
  profile?: string;
  yes: boolean;
};

const useUsage = `Use '${RELEASE_USAGE[2]}'.`;
const updateUsage = `Use '${RELEASE_USAGE[3]}'.`;

const parseUseOptions = (
  rest: readonly string[],
  options: UseOptions,
  usage: string,
): string | UseOptions => {
  const [flag, value, ...after] = rest;
  if (flag === undefined) return options;
  if (flag === "--yes") {
    if (options.yes) return "Option '--yes' may be used only once.";
    options.yes = true;
    return parseUseOptions(rest.slice(1), options, usage);
  }
  if (flag !== "--profile" && flag !== "--confirm") {
    return `Unknown release option '${flag.replaceAll(/[\p{C}]/gu, "�")}'. ${usage}`;
  }
  const key = flag === "--profile" ? "profile" : "confirm";
  if (value === undefined) return `Option '${flag}' requires a value.`;
  if (options[key] !== undefined)
    return `Option '${flag}' may be used only once.`;
  options[key] = value;
  return parseUseOptions(after, options, usage);
};

const confirmationOf = (options: UseOptions): string | UseConfirmation => {
  if (options.yes && options.confirm !== undefined) {
    return "Use either '--yes' or '--confirm <digest>', not both.";
  }
  if (options.confirm !== undefined) {
    return DIGEST_PATTERN.test(options.confirm)
      ? { digest: options.confirm, kind: "digest" }
      : "Option '--confirm' takes the 64-character digest a preview printed.";
  }
  return options.yes ? { kind: "yes" } : { kind: "none" };
};

const updateConfirmationOf = (
  options: UseOptions,
): string | UpdateConfirmation => {
  if (options.yes && options.confirm !== undefined) {
    return "Use either '--yes' or '--confirm <id:digest>', not both.";
  }
  if (options.confirm !== undefined) {
    const [, id, digest] = CONFIRMATION_PATTERN.exec(options.confirm) ?? [];
    return id === undefined || digest === undefined
      ? "Option '--confirm' takes the <id>:<digest> a preview printed."
      : { digest, id, kind: "id" };
  }
  return options.yes ? { kind: "yes" } : { kind: "none" };
};

type Verb<TConfirmation> = {
  readonly confirmationFrom: (options: UseOptions) => string | TConfirmation;
  readonly usage: string;
};

/** What `use` and `update` share: a target, the options and the profile it checks. */
const parseSwitch = <TConfirmation extends object>(
  target: string | undefined,
  rest: readonly string[],
  { confirmationFrom, usage }: Verb<TConfirmation>,
) => {
  if (target === undefined || !TARGET_PATTERN.test(target)) return usage;
  const options = parseUseOptions(rest, { yes: false }, usage);
  if (typeof options === "string") return options;
  const confirmation = confirmationFrom(options);
  if (typeof confirmation === "string") return confirmation;
  if (options.profile === undefined) {
    return `Option '--profile <name>' is required: a switch names the stopped profile it checks. ${usage}`;
  }
  return isProfileName(options.profile)
    ? { confirmation, profile: options.profile, target }
    : INVALID_PROFILE_MESSAGE;
};

const parseUse = (
  target: string | undefined,
  rest: readonly string[],
  json: boolean,
): ReleaseCommandLine | string => {
  const parsed = parseSwitch(target, rest, {
    confirmationFrom: confirmationOf,
    usage: useUsage,
  });
  return typeof parsed === "string"
    ? parsed
    : { command: "release-use", json, ...parsed };
};

const parseUpdate = (
  target: string | undefined,
  rest: readonly string[],
  json: boolean,
): ReleaseCommandLine | string => {
  const parsed = parseSwitch(target, rest, {
    confirmationFrom: updateConfirmationOf,
    usage: updateUsage,
  });
  return typeof parsed === "string"
    ? parsed
    : {
        command: "release-update",
        confirmation: parsed.confirmation,
        json,
        profile: parsed.profile,
        request: parsed.target,
      };
};

/** Reads `release status|install|use` and its options, or says what is wrong. */
export const parseReleaseCommandLine = (
  arguments_: readonly string[],
): ReleaseCommandLine | string => {
  const jsonCount = arguments_.filter((value) => value === "--json").length;
  if (jsonCount > 1) return "Option '--json' may be used only once.";
  const json = jsonCount === 1;
  const [, subcommand, target, ...rest] = arguments_.filter(
    (value) => value !== "--json",
  );
  if (subcommand === "status" && target === undefined) {
    return { command: "release-status", json };
  }
  if (subcommand === "install" && target !== undefined && rest.length === 0) {
    return TARGET_PATTERN.test(target)
      ? { command: "release-install", json, request: target }
      : `Use '${RELEASE_USAGE[1]}'.`;
  }
  if (subcommand === "use") return parseUse(target, rest, json);
  if (subcommand === "update") return parseUpdate(target, rest, json);
  return `Use one of: ${RELEASE_USAGE.map((line) => `'${line}'`).join(", ")}.`;
};

const homeOf = (override: string | undefined) =>
  override === undefined
    ? Config.option(Config.String("MAIA_HOME")).pipe(
        Effect.orDie,
        Effect.map((home) =>
          resolveMaiaHome(
            Option.match(home, {
              onNone: () => ({}),
              onSome: (configured) => ({ ["MAIA_HOME"]: configured }),
            }),
          ),
        ),
      )
    : Effect.succeed(override);

const envelope = <TCommand extends string, TFields extends object>(
  command: TCommand,
  fields: TFields,
) => ({ ...fields, command, schema: RELEASE_SCHEMA }) as const;

const statusResult = (layout: ReleaseLayout) =>
  Effect.gen(function* () {
    const { incomplete, installed, selection } = yield* readStatus(layout);
    const unfinished = (yield* listUpdates(layout))
      .filter(({ phase }) => phase === "applying")
      .map(({ id, to }) => ({ id, to }));
    return envelope("release.status", {
      incomplete,
      installed: installed.map(({ version }) => version),
      ...(unfinished.length === 0 ? {} : { unfinished }),
      ...(selection === undefined
        ? {}
        : {
            selected: {
              interpreter: selection.interpreter,
              ...(selection.previous === undefined
                ? {}
                : { previous: selection.previous }),
              profile: selection.profile,
              version: selection.current,
            },
          }),
    });
  });

type RootOverride = { readonly runtimeRootOverride?: string };

const currentActor = Effect.try({
  catch: (error) =>
    makeNodeRuntimeError(
      "release_failed",
      `Could not look up the current user: ${String(error)}. Nothing was changed.`,
    ),
  try: () => {
    const { uid, username } = userInfo();
    return { name: username, uid };
  },
});

const installResult = (
  layout: ReleaseLayout,
  request: string,
  platform: string,
) =>
  installRelease({ layout, platform, request }).pipe(
    Effect.map(({ alreadyInstalled, record }) =>
      envelope("release.install", {
        alreadyInstalled,
        version: record.version,
      }),
    ),
  );

const useResult = (
  layout: ReleaseLayout,
  command: Extract<ReleaseCommandLine, { command: "release-use" }>,
  root: RootOverride,
) =>
  useRelease({
    confirmation: command.confirmation,
    interpreter: process.execPath,
    layout,
    profile: command.profile,
    target: command.target,
    ...root,
  }).pipe(
    Effect.map(({ applied, plan }) =>
      envelope("release.use", { applied, plan }),
    ),
  );

const updateResult = (
  layout: ReleaseLayout,
  command: Extract<ReleaseCommandLine, { command: "release-update" }>,
  options: RootOverride & { readonly platform: string },
) =>
  currentActor.pipe(
    Effect.flatMap((actor) =>
      updateRelease({
        actor,
        confirmation: command.confirmation,
        interpreter: process.execPath,
        layout,
        profile: command.profile,
        request: command.request,
        ...options,
      }),
    ),
    Effect.map((result) => envelope("release.update", result)),
  );

/** Runs one parsed release command against the Maia home. */
export const runReleaseCommand = (
  command: ReleaseCommandLine,
  options: {
    readonly home?: string;
    /** `<os>-<arch>` of the machine; the running one when absent. */
    readonly platform?: string;
    readonly runtimeRootOverride?: string;
  },
): Effect.Effect<NodeReleaseResult, NodeRuntimeError, ReleaseServices> =>
  Effect.gen(function* () {
    const layout = layoutOf(yield* homeOf(options.home));
    const platform = options.platform ?? `${process.platform}-${process.arch}`;
    const root: RootOverride =
      options.runtimeRootOverride === undefined
        ? {}
        : { runtimeRootOverride: options.runtimeRootOverride };
    if (command.command === "release-status")
      return yield* statusResult(layout);
    if (command.command === "release-install") {
      return yield* installResult(layout, command.request, platform);
    }
    return command.command === "release-update"
      ? yield* updateResult(layout, command, { platform, ...root })
      : yield* useResult(layout, command, root);
  });

/** The real file system, child processes and release downloads. */
export const releaseServicesLayer: Layer.Layer<ReleaseServices> =
  Layer.mergeAll(
    NodeFileSystem.layer,
    freeSpaceLayer,
    NodeChildProcessSpawner.layer.pipe(
      Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
    ),
    releaseSourceLayer.pipe(Layer.provide(releaseHttpClientLayer)),
  );

const formatStatus = (
  result: Extract<NodeReleaseResult, { command: "release.status" }>,
): string => {
  const selected =
    result.selected === undefined
      ? "Selected: none."
      : `Selected: ${result.selected.version} for profile ${result.selected.profile}${result.selected.previous === undefined ? "" : ` (previous: ${result.selected.previous})`}, run by ${result.selected.interpreter}.`;
  const installed =
    result.installed.length === 0
      ? "Installed: none."
      : `Installed: ${result.installed.join(", ")}.`;
  const incomplete =
    result.incomplete.length === 0
      ? ""
      : `Interrupted installs to clear by running 'release install' again: ${result.incomplete.join(", ")}.\n`;
  const unfinished = (result.unfinished ?? [])
    .map(
      ({ id, to }) =>
        `Unfinished update ${id} to ${to}: run 'release update ${to} --profile ${result.selected?.profile ?? "<name>"} --yes' to finish it.\n`,
    )
    .join("");
  return `${selected}\n${installed}\n${incomplete}${unfinished}This reports the selected version, not whether a Node is running or ready.\n`;
};

const formatUse = (
  result: Extract<NodeReleaseResult, { command: "release.use" }>,
): string => {
  const { applied, plan } = result;
  if (plan.unchanged) {
    return `${plan.to} is already selected for profile ${plan.profile}; nothing was changed.\n`;
  }
  if (applied) {
    return `Selected ${plan.to} for profile ${plan.profile} (was ${plan.from ?? "none"}). Start the Node again through the launcher in bin/.\n`;
  }
  const schema =
    plan.state.schemaVersion === undefined
      ? ""
      : ` (schema ${String(plan.state.schemaVersion)})`;
  return `Preview, nothing was changed.
  profile      ${plan.profile}
  from         ${plan.from ?? "none"}
  to           ${plan.to}
  interpreter  ${plan.interpreter}
  data         ${plan.state.verdict}${schema}
  digest       ${plan.digest}
Apply it with '--yes', or confirm this exact plan:
  maia-node release use ${plan.to} --profile ${plan.profile} --confirm ${plan.digest}
`;
};

const RESTART_NOTE =
  "Restart the Node through the launcher in bin/; a running Node keeps the old version until then.";

type UpdateOutcome = Extract<NodeReleaseResult, { command: "release.update" }>;

const formatPreview = (
  result: UpdateOutcome,
): string => `Preview: ${result.to} is installed and nothing is selected yet.
  profile      ${result.profile}
  from         ${result.plan?.from ?? "none"}
  to           ${result.to}
  data         ${result.plan?.state.verdict ?? "unknown"}
  expires      ${result.expiresAt ?? "unknown"}
Apply it with '--yes', or confirm this exact preview:
  maia-node release update ${result.to} --profile ${result.profile} --confirm ${result.confirmation ?? ""}
`;

const formatUpdate = (result: UpdateOutcome): string => {
  const { applied, profile, resumed, state, to } = result;
  if (state === "unchanged") {
    return `${to} is already selected for profile ${profile}; nothing was changed.\n`;
  }
  if (state === "planned") return formatPreview(result);
  if (state === "superseded") {
    return `The update to ${to} for profile ${profile} finished earlier, and the selection has changed since; nothing was changed. See 'maia-node release status'.\n`;
  }
  const done = applied
    ? `Selected ${to} for profile ${profile}${resumed ? " (finished an earlier update)" : ""}.`
    : `The update to ${to} for profile ${profile} is already selected; nothing more to do.`;
  return `${done} ${RESTART_NOTE} To go back: 'maia-node release use previous --profile ${profile}'.\n`;
};

/** The text a person reads for a release command's result. */
export const formatRelease = (result: NodeReleaseResult): string => {
  if (result.command === "release.status") return formatStatus(result);
  if (result.command === "release.use") return formatUse(result);
  if (result.command === "release.update") return formatUpdate(result);
  return result.alreadyInstalled
    ? `${result.version} is already installed; nothing was changed.\n`
    : `Installed ${result.version}. Select it with 'maia-node release use ${result.version} --profile <name>'.\n`;
};
