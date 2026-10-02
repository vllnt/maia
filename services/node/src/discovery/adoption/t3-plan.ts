import { basename, join } from "node:path";

import {
  type ImportT3PreviewParameters,
  type ImportT3PreviewResult,
  importT3PreviewResultSchema,
  MAX_T3_IMPORT_PROJECTS,
  T3_SUPPORTED_SCHEMA_VERSION,
  type T3ImportProject,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { DiscoveryServices } from "../sessions/index.js";
import {
  locateSession,
  readT3Keybindings,
  readT3Snapshot,
  type SessionLocation,
  type T3Project,
  type T3Snapshot,
} from "../sources/index.js";
import type { MaiaKnowledge } from "../storage/index.js";

import { inputDigest, issuePreview, storePreview } from "./stored-preview.js";

const MAXIMUM_NAME_CHARACTERS = 128;

const withoutControls = (text: string): string =>
  Array.from(text, (character) => {
    const point = character.codePointAt(0) ?? 0;
    return point < 32 || (point >= 127 && point <= 159) ? " " : character;
  }).join("");

/** A Maia display name from a T3 title: no controls, bounded, never empty. */
const displayName = (title: string, rootPath: string): string => {
  const clean = withoutControls(title)
    .replaceAll(/\s+/gu, " ")
    .trim()
    .slice(0, MAXIMUM_NAME_CHARACTERS)
    .trim();
  if (clean.length > 0) return clean;
  const fallback = basename(rootPath).slice(0, MAXIMUM_NAME_CHARACTERS).trim();
  return fallback.length > 0 ? fallback : "Imported project";
};

export const requireT3Snapshot = (
  services: DiscoveryServices,
): Effect.Effect<T3Snapshot, NodeRuntimeError> =>
  services.t3Home === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "resource_not_found",
          "The Node knows no home directory for Tool3.",
        ),
      )
    : readT3Snapshot(services.t3Home).pipe(
        Effect.mapError((failure) =>
          makeNodeRuntimeError(
            failure.code === "schema_unsupported"
              ? "configuration_invalid"
              : "resource_not_found",
            failure.message,
          ),
        ),
      );

const selectProjects = (
  snapshot: T3Snapshot,
  projectIds: readonly string[] | undefined,
): Effect.Effect<readonly T3Project[], NodeRuntimeError> => {
  if (projectIds === undefined)
    return Effect.succeed(snapshot.projects.slice(0, MAX_T3_IMPORT_PROJECTS));
  const known = new Map(
    snapshot.projects.map((project) => [project.id, project]),
  );
  const selected = projectIds.flatMap((id) => {
    const project = known.get(id);
    return project === undefined ? [] : [project];
  });
  return selected.length === projectIds.length
    ? Effect.succeed(selected)
    : Effect.fail(
        makeNodeRuntimeError(
          "resource_not_found",
          "A T3 project was not found.",
        ),
      );
};

/** Register a repository root nobody registered; report everything else. */
const actionOf = (
  location: SessionLocation,
  knowledge: MaiaKnowledge,
): Pick<T3ImportProject, "action" | "existingProjectId" | "reason"> => {
  if (location.orphaned) return { action: "unavailable", reason: "missing" };
  const { directory, repository } = location;
  if (repository === undefined)
    return { action: "unavailable", reason: "not_repository" };
  const existing = knowledge.projectsByCommonDirectory.get(
    repository.gitCommonDirectory,
  );
  if (existing !== undefined)
    return { action: "existing", existingProjectId: existing };
  return repository.rootPath === directory &&
    repository.gitCommonDirectory === join(directory, ".git")
    ? { action: "register" }
    : { action: "unavailable", reason: "not_repository_root" };
};

const planProject = (
  services: DiscoveryServices,
  context: { readonly knowledge: MaiaKnowledge; readonly snapshot: T3Snapshot },
  project: T3Project,
): Effect.Effect<T3ImportProject> =>
  locateSession(services.fileSystem, project.rootPath).pipe(
    Effect.map((location) => {
      const threads = context.snapshot.threads.filter(
        (thread) => thread.projectId === project.id,
      );
      return {
        ...actionOf(location, context.knowledge),
        archivedThreadCount: threads.filter((thread) => thread.archived).length,
        name: displayName(project.title, project.rootPath),
        pinnedThreadCount: threads.filter((thread) => thread.pinned).length,
        rootPath: location.directory ?? project.rootPath,
        scripts: project.scripts,
        scriptsTruncated: project.scriptsTruncated,
        t3ProjectId: project.id,
        threadCount: threads.length,
      };
    }),
  );

const planProjects = Effect.fn("Discovery.planT3Projects")(function* (
  services: DiscoveryServices,
  parameters: ImportT3PreviewParameters,
) {
  const snapshot = yield* requireT3Snapshot(services);
  const selected = yield* selectProjects(snapshot, parameters.projectIds);
  const knowledge = yield* services.database.readDiscoveryKnowledge;
  return yield* Effect.forEach(
    selected,
    (project) => planProject(services, { knowledge, snapshot }, project),
    { concurrency: 4 },
  );
});

const keybindingsOf = (services: DiscoveryServices) =>
  services.t3Home === undefined
    ? Effect.succeed({ entries: [], present: false, total: 0 })
    : readT3Keybindings(services.fileSystem, services.t3Home);

/**
 * The stored preview keeps what confirmation needs: script commands and
 * keybindings, which may embed secrets, go to the caller and nowhere else.
 */
const withoutUntrustedText = (preview: ImportT3PreviewResult) => ({
  ...preview,
  keybindings: { ...preview.keybindings, entries: [] },
  projects: preview.projects.map((project) => ({
    ...project,
    scripts: [],
    scriptsTruncated: false,
  })),
});

/** What a T3 import confirmation commits: the actor, command and plan. */
const importDigest = (
  actorId: string,
  commandId: string,
  projects: readonly T3ImportProject[],
) =>
  inputDigest({
    actorId,
    commandId,
    method: "import.t3.confirm",
    projects: projects.map(({ action, name, rootPath, t3ProjectId }) => ({
      action,
      name,
      rootPath,
      t3ProjectId,
    })),
  });

/**
 * Plans a T3 import from metadata: each project becomes a Project to
 * register, an existing one, or an unavailable one. Scripts and keybindings
 * come back as untrusted text for a person to read; nothing runs them.
 */
export const previewT3Import = Effect.fn("Discovery.previewT3Import")(
  function* (
    services: DiscoveryServices,
    actorId: string,
    parameters: ImportT3PreviewParameters,
  ): Effect.fn.Return<ImportT3PreviewResult, NodeRuntimeError> {
    const issued = yield* issuePreview("t3import");
    const projects = yield* planProjects(services, parameters);
    const preview = importT3PreviewResultSchema.parse({
      actorId,
      commandId: parameters.commandId,
      expiresAt: issued.expiresAt,
      inputDigest: importDigest(actorId, parameters.commandId, projects),
      issuedAt: issued.issuedAt,
      keybindings: yield* keybindingsOf(services),
      method: "import.t3.preview",
      previewId: issued.previewId,
      projects,
      t3SchemaVersion: T3_SUPPORTED_SCHEMA_VERSION,
    });
    yield* storePreview(services, {
      actorId,
      kind: "t3import",
      preview: withoutUntrustedText(preview),
    });
    return preview;
  },
);
