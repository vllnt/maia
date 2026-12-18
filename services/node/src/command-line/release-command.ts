import { userInfo } from "node:os";
import { isAbsolute } from "node:path";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import * as NodeStdio from "@effect/platform-node-shared/NodeStdio";
import { Effect, type FileSystem, Layer, Schema, Stdio, Stream } from "effect";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import {
  type FreeSpace,
  freeSpaceLayer,
  homeOf,
  installRelease,
  installReleaseFromArchive,
  layoutOf,
  listUpdates,
  type PruneReport,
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
  "maia-node release install <version|nightly|canary> [--from <archive>] [--json]",
  "maia-node release use <version|nightly|canary|previous> --profile <name> [--dry-run | --confirm-stdin | --confirm-digest <digest> | --yes] [--json]",
  "maia-node release update <version|nightly|canary> --profile <name> [--dry-run | --confirm-stdin | --confirm-digest <id:digest> | --yes] [--json]",
] as const;

export type ReleaseCommandLine =
  | {
      /** An absolute path to an archive of an installed tree; the install then downloads nothing. */
      readonly archive?: string;
      readonly command: "release-install";
      readonly json: boolean;
      readonly request: string;
    }
  | { readonly command: "release-status"; readonly json: boolean }
  | {
      readonly command: "release-update";
      readonly confirmation: UpdateConfirmation;
      readonly json: boolean;
      /** `--confirm-stdin`: `readPipedConfirmation` takes the confirmation from standard input. */
      readonly piped?: true;
      readonly profile: string;
      readonly request: string;
    }
  | {
      readonly command: "release-use";
      readonly confirmation: UseConfirmation;
      readonly json: boolean;
      /** `--confirm-stdin`: `readPipedConfirmation` takes the confirmation from standard input. */
      readonly piped?: true;
      readonly profile: string;
      readonly target: string;
    };

export type ReleaseServices =
  | ChildProcessSpawner
  | FileSystem.FileSystem
  | FreeSpace
  | ReleaseSource
  | Stdio.Stdio;

export type NodeReleaseResult =
  | (UpdateResult & {
      readonly command: "release.update";
      readonly schema: typeof RELEASE_SCHEMA;
    })
  | {
      readonly alreadyInstalled: boolean;
      readonly command: "release.install";
      readonly pruned?: PruneReport;
      readonly schema: typeof RELEASE_SCHEMA;
      readonly version: string;
    }
  | {
      readonly applied: boolean;
      readonly command: "release.use";
      readonly plan: UsePlan;
      readonly pruned?: PruneReport;
      readonly restored?: string;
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
  confirmStdin: boolean;
  dryRun: boolean;
  profile?: string;
  yes: boolean;
};

const useUsage = `Use '${RELEASE_USAGE[2]}'.`;
const updateUsage = `Use '${RELEASE_USAGE[3]}'.`;

const FLAG_OPTIONS = new Map<string, "confirmStdin" | "dryRun" | "yes">([
  ["--confirm-stdin", "confirmStdin"],
  ["--dry-run", "dryRun"],
  ["--yes", "yes"],
]);
/** `--confirm` is the earlier spelling of `--confirm-digest`; it goes after one canary (CLI-1b). */
const VALUE_OPTIONS = new Map<string, "confirm" | "profile">([
  ["--confirm", "confirm"],
  ["--confirm-digest", "confirm"],
  ["--profile", "profile"],
]);

const parseUseOptions = (
  rest: readonly string[],
  options: UseOptions,
  usage: string,
): string | UseOptions => {
  const [flag, value, ...after] = rest;
  if (flag === undefined) return options;
  const toggle = FLAG_OPTIONS.get(flag);
  if (toggle !== undefined) {
    if (options[toggle]) return `Option '${flag}' may be used only once.`;
    options[toggle] = true;
    return parseUseOptions(rest.slice(1), options, usage);
  }
  const key = VALUE_OPTIONS.get(flag);
  if (key === undefined) {
    return `Unknown release option '${flag.replaceAll(/[\p{C}]/gu, "�")}'. ${usage}`;
  }
  if (value === undefined) return `Option '${flag}' requires a value.`;
  if (options[key] !== undefined)
    return `Option '${flag}' may be used only once.`;
  options[key] = value;
  return parseUseOptions(after, options, usage);
};

/** A switch applies on one confirmation at most; none is a preview, and so is `--dry-run`. */
const exclusiveConfirmation = (
  options: UseOptions,
  digestShape: string,
): string | undefined =>
  [
    options.confirm !== undefined,
    options.confirmStdin,
    options.dryRun,
    options.yes,
  ].filter(Boolean).length > 1
    ? `Use one of '--dry-run', '--confirm-stdin', '--confirm-digest ${digestShape}', '--yes'.`
    : undefined;

const confirmationOf = (options: UseOptions): string | UseConfirmation => {
  const conflict = exclusiveConfirmation(options, "<digest>");
  if (conflict !== undefined) return conflict;
  if (options.confirm !== undefined) {
    return DIGEST_PATTERN.test(options.confirm)
      ? { digest: options.confirm, kind: "digest" }
      : "Option '--confirm-digest' takes the 64-character digest a preview printed.";
  }
  return options.yes ? { kind: "yes" } : { kind: "none" };
};

const updateConfirmationOf = (
  options: UseOptions,
): string | UpdateConfirmation => {
  const conflict = exclusiveConfirmation(options, "<id:digest>");
  if (conflict !== undefined) return conflict;
  if (options.confirm !== undefined) {
    const [, id, digest] = CONFIRMATION_PATTERN.exec(options.confirm) ?? [];
    return id === undefined || digest === undefined
      ? "Option '--confirm-digest' takes the <id>:<digest> a preview printed."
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
  const options = parseUseOptions(
    rest,
    { confirmStdin: false, dryRun: false, yes: false },
    usage,
  );
  if (typeof options === "string") return options;
  const confirmation = confirmationFrom(options);
  if (typeof confirmation === "string") return confirmation;
  if (options.profile === undefined) {
    return `Option '--profile <name>' is required: a switch names the stopped profile it checks. ${usage}`;
  }
  return isProfileName(options.profile)
    ? {
        confirmation,
        ...(options.confirmStdin ? { piped: true as const } : {}),
        profile: options.profile,
        target,
      }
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
        ...(parsed.piped === undefined ? {} : { piped: true as const }),
        profile: parsed.profile,
        request: parsed.target,
      };
};

/**
 * `release install <request>`, or `release install <version> --from <archive>`:
 * an archive holds one exact version, so the parser refuses a channel name with it.
 */
const parseInstall = (
  target: string,
  rest: readonly string[],
  json: boolean,
): ReleaseCommandLine | string => {
  const usage = `Use '${RELEASE_USAGE[1]}'.`;
  if (!TARGET_PATTERN.test(target)) return usage;
  if (rest.length === 0)
    return { command: "release-install", json, request: target };
  const [flag, archive, ...after] = rest;
  if (flag !== "--from" || archive === undefined || after.length > 0) {
    return usage;
  }
  if (!isAbsolute(archive) || /[\0\r\n]/u.test(archive)) {
    return "Option '--from' takes the absolute path of a release archive.";
  }
  if (target === "nightly" || target === "canary") {
    return "Option '--from' takes an exact version, not a channel name.";
  }
  return { archive, command: "release-install", json, request: target };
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
  if (subcommand === "install" && target !== undefined) {
    return parseInstall(target, rest, json);
  }
  if (subcommand === "use") return parseUse(target, rest, json);
  if (subcommand === "update") return parseUpdate(target, rest, json);
  return `Use one of: ${RELEASE_USAGE.map((line) => `'${line}'`).join(", ")}.`;
};

/** A preview is a short JSON text; a larger input is not one. */
const MAX_PREVIEW_CHARACTERS = 65_536;

/** A preview as `--json` prints it, bare or inside the `ok` envelope. */
const usePreviewShape = Schema.Struct({
  command: Schema.Literal("release.use"),
  plan: Schema.Struct({ digest: Schema.String }),
});
const updatePreviewShape = Schema.Struct({
  command: Schema.Literal("release.update"),
  confirmation: Schema.String,
  state: Schema.Literal("planned"),
});
const decodeUsePreview = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Union([
      usePreviewShape,
      Schema.Struct({ ok: Schema.Literal(true), result: usePreviewShape }),
    ]),
  ),
);
const decodeUpdatePreview = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Union([
      updatePreviewShape,
      Schema.Struct({ ok: Schema.Literal(true), result: updatePreviewShape }),
    ]),
  ),
);

const INVALID_PREVIEW =
  "The piped preview is invalid: pipe the output of the same command with '--json --dry-run'.";

const readStdin = Effect.gen(function* () {
  const { stdin } = yield* Stdio.Stdio;
  return yield* stdin.pipe(
    Stream.decodeText(),
    Stream.runFoldEffect(
      () => "",
      (text, chunk) =>
        text.length + chunk.length > MAX_PREVIEW_CHARACTERS
          ? Effect.fail(INVALID_PREVIEW)
          : Effect.succeed(text + chunk),
    ),
    Effect.mapError(() => INVALID_PREVIEW),
  );
});

const pipedUse = (text: string): Effect.Effect<UseConfirmation, string> =>
  decodeUsePreview(text).pipe(
    Effect.mapError(() => INVALID_PREVIEW),
    Effect.map((preview) => ("result" in preview ? preview.result : preview)),
    Effect.flatMap(({ plan }) =>
      DIGEST_PATTERN.test(plan.digest)
        ? Effect.succeed({ digest: plan.digest, kind: "digest" as const })
        : Effect.fail(INVALID_PREVIEW),
    ),
  );

const pipedUpdate = (text: string): Effect.Effect<UpdateConfirmation, string> =>
  decodeUpdatePreview(text).pipe(
    Effect.mapError(() => INVALID_PREVIEW),
    Effect.map((preview) => ("result" in preview ? preview.result : preview)),
    Effect.flatMap(({ confirmation }) => {
      const [, id, digest] = CONFIRMATION_PATTERN.exec(confirmation) ?? [];
      return id === undefined || digest === undefined
        ? Effect.fail(INVALID_PREVIEW)
        : Effect.succeed({ digest, id, kind: "id" as const });
    }),
  );

/**
 * `--confirm-stdin` confirms with the digest the piped preview printed, and
 * nothing else; the Node checks it against the plan it makes again now.
 * Fails with what is wrong with the preview.
 */
export const readPipedConfirmation = (
  command: ReleaseCommandLine,
): Effect.Effect<ReleaseCommandLine, string, Stdio.Stdio> => {
  if (command.command === "release-use" && command.piped === true) {
    const { piped: _piped, ...rest } = command;
    return readStdin.pipe(
      Effect.flatMap(pipedUse),
      Effect.map((confirmation) => ({ ...rest, confirmation })),
    );
  }
  if (command.command === "release-update" && command.piped === true) {
    const { piped: _piped, ...rest } = command;
    return readStdin.pipe(
      Effect.flatMap(pipedUpdate),
      Effect.map((confirmation) => ({ ...rest, confirmation })),
    );
  }
  return Effect.succeed(command);
};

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

/** The signed-in user who runs this command. */
export const currentActor = Effect.try({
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
  command: Extract<ReleaseCommandLine, { command: "release-install" }>,
  platform: string,
) =>
  (command.archive === undefined
    ? installRelease({
        layout,
        listUpdates,
        platform,
        request: command.request,
      })
    : installReleaseFromArchive({
        archive: command.archive,
        layout,
        listUpdates,
        platform,
        version: command.request,
      })
  ).pipe(
    Effect.map(({ alreadyInstalled, pruned, record }) =>
      envelope("release.install", {
        alreadyInstalled,
        ...(pruned === undefined ? {} : { pruned }),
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
    Effect.map(({ applied, plan, pruned, restored }) =>
      envelope("release.use", {
        applied,
        plan,
        ...(pruned === undefined ? {} : { pruned }),
        ...(restored === undefined ? {} : { restored }),
      }),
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
      return yield* installResult(layout, command, platform);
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
    NodeStdio.layer,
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

/** The line that names the installed versions a command removed, or nothing. */
const prunedLine = (pruned: PruneReport | undefined): string =>
  pruned === undefined
    ? ""
    : [
        pruned.removed.length === 0
          ? ""
          : `Removed installed versions: ${pruned.removed.join(", ")}.\n`,
        ...pruned.failed.map(
          ({ error, version }) => `Could not remove ${version}: ${error}\n`,
        ),
        pruned.skipped === undefined ? "" : `${pruned.skipped}\n`,
      ].join("");

/** The end of a line that says the command changed nothing, unless the clean-up removed or moved aside versions, which the next lines list. */
const unchangedEnd = (pruned: PruneReport | undefined): string =>
  pruned === undefined ||
  (pruned.removed.length === 0 && pruned.failed.length === 0)
    ? "; nothing was changed."
    : ".";

const formatUse = (
  result: Extract<NodeReleaseResult, { command: "release.use" }>,
): string => {
  const { applied, plan, pruned, restored } = result;
  if (plan.unchanged) {
    return `${plan.to} is already selected for profile ${plan.profile}${unchangedEnd(pruned)}\n`;
  }
  if (applied) {
    return `${restored === undefined ? "" : `${restored}\n`}Selected ${plan.to} for profile ${plan.profile} (was ${plan.from ?? "none"}). Start the Node again through the launcher in bin/.\n`;
  }
  const schema =
    plan.state.schemaVersion === undefined
      ? ""
      : ` (schema ${String(plan.state.schemaVersion)})`;
  const restore =
    plan.restore === undefined
      ? ""
      : `\n  restore      migration-backups/${plan.restore.backup} (schema ${String(plan.restore.schemaVersion)}), before the switch`;
  return `Preview, nothing was changed.
  profile      ${plan.profile}
  from         ${plan.from ?? "none"}
  to           ${plan.to}
  interpreter  ${plan.interpreter}
  data         ${plan.state.verdict}${schema}${restore}
  digest       ${plan.digest}
Apply it with '--yes', pipe this preview (with '--json') to '--confirm-stdin', or confirm this exact plan:
  maia-node release use ${plan.to} --profile ${plan.profile} --confirm-digest ${plan.digest}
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
Apply it with '--yes', pipe this preview (with '--json') to '--confirm-stdin', or confirm this exact preview:
  maia-node release update ${result.to} --profile ${result.profile} --confirm-digest ${result.confirmation ?? ""}
`;

const formatUpdate = (result: UpdateOutcome): string => {
  const { applied, profile, pruned, resumed, state, to } = result;
  if (state === "unchanged") {
    return `${to} is already selected for profile ${profile}${unchangedEnd(pruned)}\n`;
  }
  if (state === "planned") return formatPreview(result);
  if (state === "superseded") {
    return `The update to ${to} for profile ${profile} finished earlier, and the selection has changed since${unchangedEnd(pruned)} See 'maia-node release status'.\n`;
  }
  const done = applied
    ? `Selected ${to} for profile ${profile}${resumed ? " (finished an earlier update)" : ""}.`
    : `The update to ${to} for profile ${profile} is already selected; nothing more to do.`;
  return `${done} ${RESTART_NOTE} To go back: 'maia-node release use previous --profile ${profile}'.\n`;
};

const formatOutcome = (result: NodeReleaseResult): string => {
  if (result.command === "release.status") return formatStatus(result);
  if (result.command === "release.use") return formatUse(result);
  if (result.command === "release.update") return formatUpdate(result);
  return result.alreadyInstalled
    ? `${result.version} is already installed${unchangedEnd(result.pruned)}\n`
    : `Installed ${result.version}. Select it with 'maia-node release use ${result.version} --profile <name>'.\n`;
};

/** The text a person reads for a release command's result. */
export const formatRelease = (result: NodeReleaseResult): string =>
  `${formatOutcome(result)}${"pruned" in result ? prunedLine(result.pruned) : ""}`;
