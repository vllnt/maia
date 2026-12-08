import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  type ConnectionGrantListParameters,
  type ConnectionGrantListResult,
  type ConnectionGrantSetConfirmParameters,
  connectionGrantSetConfirmParametersSchema,
  type ConnectionGrantSetConfirmResult,
  type ConnectionGrantSetPreviewParameters,
  type ConnectionGrantSetPreviewResult,
  type ConnectionSystemConfirmResult,
  type ProjectRegisterResult,
  type ProtocolError,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import { CliArgumentError, LOCAL_NODE } from "../command-line/input/index.js";
import { confirmParameters } from "../command-line/two-phase/index.js";
import type {
  CliNodeCall,
  CliNodeEffect,
  CliNodeResult,
} from "../local-node/index.js";

import type { SetupPlan, SetupProject } from "./setup-file.js";

type Operation<TInput, TResult> = (input: TInput) => CliNodeEffect<TResult>;

/** What the Project steps need of the CLI's context, kept structural so this file stays out of the command-tree cycle. */
type CommandContext = {
  readonly dependencies: {
    readonly call?: CliNodeCall;
    readonly confirmConnectionGrant?: Operation<
      ConnectionGrantSetConfirmParameters,
      ConnectionGrantSetConfirmResult
    >;
    readonly listConnectionGrants?: Operation<
      ConnectionGrantListParameters,
      ConnectionGrantListResult
    >;
    readonly previewConnectionGrant?: Operation<
      ConnectionGrantSetPreviewParameters,
      ConnectionGrantSetPreviewResult
    >;
    readonly registerProject: (input: {
      readonly commandId: string;
      readonly name: string;
      readonly path: string;
    }) => CliNodeEffect<ProjectRegisterResult>;
  };
  readonly io: { readonly cwd?: string };
  readonly node?: string;
};

/** A Node refusal during setup, with the next step the leaf names for it. */
export class SetupNodeError extends Data.TaggedError("SetupNodeError")<{
  readonly error: ProtocolError;
  readonly hint?: string;
}> {}

/** The value of a Node operation, or its refusal as a `SetupNodeError`. */
export const required = <TValue>(
  effect: CliNodeEffect<TValue> | undefined,
  hint?: string,
): Effect.Effect<
  TValue,
  CliArgumentError | SetupNodeError,
  SecureRandom.SecureRandom
> =>
  effect === undefined
    ? Effect.fail(new CliArgumentError("Connections are unavailable."))
    : Effect.flatMap(effect, (result: CliNodeResult<TValue>) =>
        result.ok
          ? Effect.succeed(result.value)
          : Effect.fail(
              new SetupNodeError({
                error: result.error,
                ...(hint === undefined ? {} : { hint }),
              }),
            ),
      );

/** Why a plan has no Project step. */
export const NO_PROJECT = {
  noAccount: "setup uses no installed CLI, so no account would reach it",
  optedOut: "'--no-project' asked for none",
  outside: "the working directory is not inside a Git repository",
  remote:
    "'--node' names a Node on another machine, which cannot see this working directory",
} as const;

/** The nearest folder holding `.git`, from `folder` up: the repository root the Node registers. */
const rootFrom = (
  fs: FileSystem.FileSystem,
  folder: string,
): Effect.Effect<Option.Option<string>, unknown> =>
  Effect.flatMap(fs.exists(join(folder, ".git")), (found) => {
    if (found) return Effect.succeed(Option.some(folder));
    const parent = dirname(folder);
    return parent === folder
      ? Effect.succeed(Option.none())
      : rootFrom(fs, parent);
  });

const repositoryRoot = (cwd: string | undefined) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const folder = yield* fs.realPath(cwd ?? process.cwd());
    return yield* rootFrom(fs, folder);
  }).pipe(
    Effect.catch(() => Effect.succeed(Option.none<string>())),
    Effect.provide(NodeFileSystem.layer),
  );

/** What a refused Project read names: the run that leaves the Project out. */
const READ_HINT = "Run it with '--no-project' to set up the accounts alone.";

/** The Project the Node registered at `path`; a match by that folder counts, a selected Workspace does not. */
const registeredAt = (context: CommandContext, path: string) =>
  Effect.gen(function* () {
    const { call } = context.dependencies;
    if (call === undefined)
      return yield* new CliArgumentError("Projects are unavailable.");
    const answer = yield* call("reference.resolve", { kind: "project", path });
    if (!answer.ok)
      return answer.error.code === "resource_not_found"
        ? Option.none()
        : yield* new SetupNodeError({ error: answer.error, hint: READ_HINT });
    const found = answer.value;
    return found.outcome === "resolved" && found.match === "path"
      ? Option.some(found)
      : Option.none();
  });

/** The accounts a Project grants now. */
const grantedTo = (context: CommandContext, projectId: string) =>
  Effect.map(
    required(
      context.dependencies.listConnectionGrants?.({
        limit: 100,
        scope: { id: projectId, kind: "project" },
        state: "active",
      }),
      READ_HINT,
    ),
    (grants) => grants.items.map((grant) => grant.connectionId),
  );

/**
 * What setup finds of the working directory, by reads alone: the Git
 * repository root it registers, with the accounts its Project grants once
 * the Node knows that Project, or why it registers none. `usable`: setup
 * uses an installed CLI, so an account would reach the Project.
 */
export const readProject = (
  context: CommandContext,
  {
    noProject,
    usable,
  }: { readonly noProject: boolean; readonly usable: boolean },
): Effect.Effect<
  SetupProject,
  CliArgumentError | SetupNodeError,
  SecureRandom.SecureRandom
> =>
  Effect.gen(function* () {
    if (noProject) return { skipped: NO_PROJECT.optedOut };
    if (context.node !== undefined && context.node !== LOCAL_NODE)
      return { skipped: NO_PROJECT.remote };
    if (!usable) return { skipped: NO_PROJECT.noAccount };
    const root = yield* repositoryRoot(context.io.cwd);
    if (Option.isNone(root)) return { skipped: NO_PROJECT.outside };
    const path = root.value;
    const known = yield* registeredAt(context, path);
    if (Option.isNone(known))
      return { granted: [], name: basename(path), path };
    const found = known.value;
    return {
      granted: yield* grantedTo(context, found.id),
      name: found.label ?? basename(path),
      path,
      projectId: found.id,
    };
  });

/** A sub-command ID derived from the setup command, so a retry replays it. */
const subCommand = (commandId: string, executor: string, step: string) =>
  `setup_${createHash("sha256")
    .update(`${commandId}\u0000${executor}\u0000${step}`)
    .digest("hex")
    .slice(0, 40)}`;

type Receipted = Pick<ProjectRegisterResult, "delivery" | "receipt">;

/** What the Project steps did, as `--json` prints it: the registration, when it ran, and each grant; never a path. */
export type ProjectApplied = {
  readonly grants: readonly (Receipted & {
    readonly connectionId: string;
    readonly executor: string;
    readonly grantId: string;
  })[];
  readonly projectId: string;
  readonly registered?: Receipted;
};

const stale = () =>
  new CliArgumentError(
    "The plan no longer matches the Node; preview again with '--dry-run'.",
  );

/** Before anything changes: the Project the plan read is still the one the Node knows at its root. */
export const recheckProject = (context: CommandContext, plan?: SetupPlan) =>
  plan?.project === undefined
    ? Effect.void
    : Effect.flatMap(registeredAt(context, plan.project.path), (found) =>
        Option.getOrUndefined(found)?.id === plan.project?.projectId
          ? Effect.void
          : Effect.fail(stale()),
      );

/** What the Project steps run with: the confirmed accounts, and the command a refusal names. */
type Run = {
  readonly confirmed: ConnectionSystemConfirmResult;
  readonly context: CommandContext;
  readonly hint: string;
};

/** Registers the repository root, under a command ID a retry repeats. */
const register = (
  { confirmed, context, hint }: Run,
  project: NonNullable<SetupPlan["project"]>,
) =>
  required(
    context.dependencies.registerProject({
      commandId: subCommand(confirmed.commandId, "", "project"),
      name: project.name,
      path: project.path,
    }),
    `${hint} When the repository is a Project under another folder already, a linked worktree for example, add '--no-project'.`,
  );

/** Grants one account to the Project alone, through the grant's own preview and confirmation. */
const grantTo = (run: Run, projectId: string, executor: string) =>
  Effect.gen(function* () {
    const { confirmed, context, hint } = run;
    const used = confirmed.items.find((item) => item.executor === executor);
    if (used === undefined) return yield* stale();
    const preview = yield* required(
      context.dependencies.previewConnectionGrant?.({
        commandId: subCommand(confirmed.commandId, executor, "grant"),
        connectionId: used.connection.connectionId,
        granted: true,
        scope: { id: projectId, kind: "project" },
      }),
      hint,
    );
    const parameters = yield* confirmParameters(
      connectionGrantSetConfirmParametersSchema,
      preview,
      ["current"],
    );
    const { delivery, grant, receipt } = yield* required(
      context.dependencies.confirmConnectionGrant?.(parameters),
      hint,
    );
    const { connectionId, grantId } = grant;
    return { connectionId, delivery, executor, grantId, receipt };
  });

/**
 * Runs the plan's Project steps once the accounts exist: registers the
 * repository root when the Node knows no Project there, then grants that
 * Project each account the plan names. A refusal names `run.hint`, the
 * command that runs the rest.
 */
export const applyProject = (
  run: Run,
  plan: SetupPlan,
): Effect.Effect<
  ProjectApplied | undefined,
  CliArgumentError | SetupNodeError,
  SecureRandom.SecureRandom
> =>
  Effect.gen(function* () {
    const { project, steps } = plan;
    if (project === undefined) return;
    const changes = steps.filter((step) => step.state === "change");
    const registered = changes.some((step) => step.step === "project")
      ? yield* register(run, project)
      : undefined;
    const projectId = registered?.project.id ?? project.projectId;
    if (projectId === undefined) return yield* stale();
    const grants = yield* Effect.forEach(
      changes.filter((step) => step.step === "grant"),
      (step) => grantTo(run, projectId, step.executor ?? ""),
    );
    if (registered === undefined) return { grants, projectId };
    const { delivery, receipt } = registered;
    return { grants, projectId, registered: { delivery, receipt } };
  });

/** The Project steps as a person reads them, each with its receipt. */
export const projectAppliedText = (
  plan: SetupPlan,
  applied: ProjectApplied,
): string => {
  const name = plan.project?.name ?? "";
  return `${
    applied.registered === undefined
      ? ""
      : `project: Project ${name} (${applied.projectId}) registered, receipt ${applied.registered.receipt.receiptId}\n`
  }${applied.grants
    .map(
      ({ connectionId, executor, receipt }) =>
        `${executor}: account ${connectionId} granted to Project ${name} (${applied.projectId}), receipt ${receipt.receiptId}\n`,
    )
    .join("")}`;
};
