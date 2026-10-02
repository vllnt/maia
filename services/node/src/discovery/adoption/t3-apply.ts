import { createHash } from "node:crypto";

import {
  type ImportT3ConfirmParameters,
  type ImportT3ConfirmResult,
  importT3ConfirmResultSchema,
  type ImportT3PreviewResult,
  importT3PreviewResultSchema,
  type ProjectRegisterParameters,
  type ProjectRegisterResult,
  type T3ImportProject,
} from "@maiaos/protocol";
import { Effect } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type { DiscoveryServices } from "../sessions/index.js";
import { locateSession } from "../sources/index.js";
import type { MaiaKnowledge } from "../storage/index.js";

import {
  confirmationOf,
  readStoredPreview,
  replayConfirmation,
  requireUnexpired,
} from "./stored-preview.js";

/** Registers one Project through the same path as `project.register`. */
export type RegisterProject<TRequirements> = (
  parameters: ProjectRegisterParameters,
) => Effect.Effect<ProjectRegisterResult, NodeRuntimeError, TRequirements>;

type Outcome = ImportT3ConfirmResult["projects"][number];

const METHOD = "import.t3.confirm";

const parseResult = (value: unknown) =>
  importT3ConfirmResultSchema.parse(value);

/** A stable, bounded command ID for one previewed project's registration. */
const registrationCommandId = (commandId: string, index: number): string =>
  `t3import.${createHash("sha256").update(commandId).digest("hex").slice(0, 32)}.${String(index)}`;

/** The Project that already owns this root's repository, if one does. */
const existingProject = (
  services: DiscoveryServices,
  knowledge: MaiaKnowledge,
  rootPath: string,
) =>
  locateSession(services.fileSystem, rootPath).pipe(
    Effect.map((location) => {
      const common = location.repository?.gitCommonDirectory;
      return common === undefined
        ? undefined
        : knowledge.projectsByCommonDirectory.get(common);
    }),
  );

type ApplyServices<TRequirements> = DiscoveryServices & {
  readonly register: RegisterProject<TRequirements>;
};

const register = <TRequirements>(
  services: ApplyServices<TRequirements>,
  commandId: string,
  project: T3ImportProject & { readonly index: number },
): Effect.Effect<Outcome, NodeRuntimeError, TRequirements> => {
  const { index, name, rootPath, t3ProjectId } = project;
  return services
    .register({
      commandId: registrationCommandId(commandId, index),
      expectedRevision: "0",
      name,
      rootPath,
    })
    .pipe(
      Effect.map((registered) => ({
        outcome: "registered" as const,
        projectId: registered.project.id,
        t3ProjectId,
      })),
    );
};

/** A project T3 and Maia both know keeps its Project; a new root registers. */
const registerUnlessKnown = <TRequirements>(
  services: ApplyServices<TRequirements>,
  input: { readonly commandId: string; readonly knowledge: MaiaKnowledge },
  project: T3ImportProject & { readonly index: number },
): Effect.Effect<Outcome, NodeRuntimeError, TRequirements> => {
  const { action, rootPath, t3ProjectId } = project;
  return existingProject(services, input.knowledge, rootPath).pipe(
    Effect.flatMap(
      (existing): Effect.Effect<Outcome, NodeRuntimeError, TRequirements> => {
        if (existing !== undefined)
          return Effect.succeed({
            outcome: "existing",
            projectId: existing,
            t3ProjectId,
          });
        return action === "register"
          ? register(services, input.commandId, project)
          : Effect.succeed({ outcome: "skipped", t3ProjectId });
      },
    ),
  );
};

/**
 * Reads Maia's Projects again for each project, so two T3 projects of one
 * repository register it once.
 */
const applyProject =
  <TRequirements>(services: ApplyServices<TRequirements>, commandId: string) =>
  (
    project: T3ImportProject,
    index: number,
  ): Effect.Effect<Outcome, NodeRuntimeError, TRequirements> =>
    project.action === "unavailable"
      ? Effect.succeed({
          outcome: "skipped",
          t3ProjectId: project.t3ProjectId,
        })
      : services.database.readDiscoveryKnowledge.pipe(
          Effect.flatMap((knowledge) =>
            registerUnlessKnown(
              services,
              { commandId, knowledge },
              { ...project, index },
            ),
          ),
        );

const commit = (
  services: DiscoveryServices,
  preview: ImportT3PreviewResult,
  projects: readonly Outcome[],
) =>
  services.database
    .confirmT3Import({
      actorId: preview.actorId,
      commandId: preview.commandId,
      previewId: preview.previewId,
      requestDigest: preview.inputDigest.slice("sha256:".length),
      resultJson: JSON.stringify({
        actorId: preview.actorId,
        commandId: preview.commandId,
        inputDigest: preview.inputDigest,
        projects,
      }),
    })
    .pipe(
      Effect.flatMap((persisted) =>
        confirmationOf(persisted, {
          commandId: preview.commandId,
          method: METHOD,
          parse: parseResult,
        }),
      ),
    );

const readPreview = (
  services: DiscoveryServices,
  actorId: string,
  previewId: string,
) =>
  readStoredPreview(services, {
    actorId,
    kind: "t3import",
    parse: (value) => importT3PreviewResultSchema.parse(value),
    previewId,
  });

/**
 * Registers each previewed project through `project.register`, one receipt
 * per Project, then commits the import's own receipt. A retry with the same
 * preview ID replays finished registrations and the receipt.
 */
export const confirmT3Import = <TRequirements>(
  services: ApplyServices<TRequirements>,
  actorId: string,
  parameters: ImportT3ConfirmParameters,
): Effect.Effect<ImportT3ConfirmResult, NodeRuntimeError, TRequirements> =>
  Effect.gen(function* () {
    const { preview, state } = yield* readPreview(
      services,
      actorId,
      parameters.previewId,
    );
    if (state === "confirmed") {
      const replayed = yield* replayConfirmation(services, {
        ...preview,
        method: METHOD,
        parse: parseResult,
      });
      if (replayed !== undefined) return replayed;
    }
    yield* requireUnexpired(preview.expiresAt);
    const projects = yield* Effect.forEach(
      preview.projects,
      applyProject(services, preview.commandId),
    );
    return yield* commit(services, preview, projects);
  });
