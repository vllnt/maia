import { Effect, Option, Result } from "effect";

import { readNode, writeNode } from "../../connection";
import type {
  AddedMany,
  AddedProject,
  ProjectDraft,
} from "../../preview-shell/new-project";

/** Registers a Git repository as a Project (`project.register`); the Node answers with its receipt and primary Workspace. */
export const registerRepository = (input: {
  readonly name: string;
  readonly path: string;
}) =>
  writeNode((client, call) =>
    client.registerProject(
      {
        commandId: call.commandId,
        expectedRevision: "0",
        name: input.name,
        rootPath: input.path,
      },
      call.options,
    ),
  );

/** The rows of `container.index.list` the shell reads, as its snapshot does. */
const INDEX_PAGE_ROWS = 500;

/** The container that groups `projectId`, from the Node's index; none when the read fails or lists it in none. */
const homeOf = (projectId: string) =>
  readNode((client, options) =>
    client.listContainerIndex({ limit: INDEX_PAGE_ROWS }, options),
  ).pipe(
    Effect.map(({ items }) =>
      Option.fromNullishOr(
        items.find(({ projects }) =>
          projects.some(({ id }) => id === projectId),
        )?.container.id,
      ),
    ),
    Effect.orElseSucceed(Option.none<string>),
  );

/**
 * Adds a Project: the Node registers the folder, which makes the Project
 * its own Workspace, then the page reads which one, so it can open the
 * Project there. A failed read of the index still adds the Project.
 */
export const addProject = (input: {
  readonly name: string;
  readonly path: string;
}) =>
  registerRepository(input).pipe(
    Effect.flatMap(({ project }) =>
      Effect.map(
        homeOf(project.id),
        Option.match({
          onNone: (): AddedProject => ({ projectId: project.id }),
          onSome: (workspaceId): AddedProject => ({
            projectId: project.id,
            workspaceId,
          }),
        }),
      ),
    ),
  );

/** The Git repositories the Node finds on its machine that are no Project yet (`project.discover`). */
export const discoverRepositories = readNode((client, options) =>
  client.call("project.discover", {}, options),
);

/**
 * Adds each picked repository as its own Project, one after another, each
 * with its own command and receipt. A refusal names the repository and
 * keeps the Node's words; the others still go ahead.
 */
export const addProjects = (drafts: readonly ProjectDraft[]) =>
  Effect.forEach(drafts, (draft) => Effect.result(addProject(draft)), {
    concurrency: 1,
  }).pipe(
    Effect.map((results): AddedMany => ({
      added: results.flatMap((result) =>
        Result.isSuccess(result) ? [result.success] : [],
      ),
      refused: results.flatMap((result, index) =>
        Result.isFailure(result)
          ? [{ name: drafts[index]?.name ?? "", text: result.failure.text }]
          : [],
      ),
    })),
  );
