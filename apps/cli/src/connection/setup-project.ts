import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  connectionGrantSetConfirmParametersSchema,
  type ConnectionGrantSetConfirmResult,
  type ConnectionSystemConfirmResult,
  type ProjectRegisterResult,
  type ProtocolError,
} from "@maiaos/sdk";
import type * as Crypto from "effect/Crypto";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import {
  CliArgumentError,
  type CommandContext,
  confirmParameters,
} from "../command-line/index.js";
import type { CliNodeEffect, CliNodeResult } from "../local-node/index.js";

import type { SetupPlan, SetupProject } from "./setup-file.js";

/** A Node refusal during setup, with the next step the leaf names for it. */
export class SetupNodeError extends Data.TaggedError("SetupNodeError")<{
  readonly error: ProtocolError;
  readonly hint?: string;
}> {}

/** The value of a Node operation, or its refusal as a `SetupNodeError`. */
export const required = <TValue>(
  effect: CliNodeEffect<TValue> | undefined,
  hint?: string,
): Effect.Effect<TValue, CliArgumentError | SetupNodeError, Crypto.Crypto> =>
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
  optedOut: "'--no-project' asked for none",
  outside: "the working directory is not inside a Git repository",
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
        : yield* new SetupNodeError({ error: answer.error });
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
    ),
    (grants) => grants.items.map((grant) => grant.connectionId),
  );

/**
 * What setup finds of the working directory, by reads alone: the Git
 * repository root it registers, with the accounts its Project grants once
 * the Node knows that Project, or why it registers none.
 */
export const readProject = (
  context: CommandContext,
  noProject: boolean,
): Effect.Effect<
  SetupProject,
  CliArgumentError | SetupNodeError,
  Crypto.Crypto
> =>
  Effect.gen(function* () {
    if (noProject) return { skipped: NO_PROJECT.optedOut };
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

/** What the Project steps did: the registration, when it ran, and each grant. */
export type ProjectApplied = {
  readonly grants: readonly {
    readonly executor: string;
    readonly result: ConnectionGrantSetConfirmResult;
  }[];
  readonly projectId: string;
  readonly registered?: ProjectRegisterResult;
};

const stale = () =>
  new CliArgumentError(
    "The plan no longer matches the Node; preview again with '--dry-run'.",
  );

/** What the Project steps run with: the confirmed accounts, and the command a refusal names. */
type Run = {
  readonly confirmed: ConnectionSystemConfirmResult;
  readonly context: CommandContext;
  readonly hint: string;
};

type Failure = CliArgumentError | SetupNodeError;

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
    hint,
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
    const result = yield* required(
      context.dependencies.confirmConnectionGrant?.(parameters),
      hint,
    );
    return { executor, result };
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
): Effect.Effect<ProjectApplied | undefined, Failure, Crypto.Crypto> =>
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
    return {
      grants,
      projectId,
      ...(registered === undefined ? {} : { registered }),
    };
  });

/** The receipts of the Project steps, in `--json`: never a path. */
export const projectAppliedOutput = (applied: ProjectApplied) => ({
  grants: applied.grants.map(({ executor, result }) => ({
    connectionId: result.grant.connectionId,
    delivery: result.delivery,
    executor,
    grantId: result.grant.grantId,
    receipt: result.receipt,
  })),
  projectId: applied.projectId,
  ...(applied.registered === undefined
    ? {}
    : {
        registered: {
          delivery: applied.registered.delivery,
          receipt: applied.registered.receipt,
        },
      }),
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
      ({ executor, result }) =>
        `${executor}: account ${result.grant.connectionId} granted to Project ${name}, receipt ${result.receipt.receiptId}\n`,
    )
    .join("")}`;
};
