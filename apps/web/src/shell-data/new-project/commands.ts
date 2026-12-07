import { Effect, Option, Result } from "effect";

import { readNode, writeNode } from "../../connection";
import type {
  AddedMany,
  AddedProject,
  ProjectDraft,
} from "../../preview-shell/new-project";

import { listContainers } from "..";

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

/** The container that groups `projectId`, from every page of the Node's index, as the snapshot reads it; none when the read fails or lists it in none. */
const homeOf = (projectId: string) =>
  listContainers.pipe(
    Effect.map((containers) =>
      Option.fromNullishOr(
        containers.find(({ projectIds }) => projectIds.includes(projectId))?.id,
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

/**
 * The GitHub repositories the host's signed-in `gh` reaches
 * (`source-control.repositories.list`): the account's own without text,
 * and the ones whose name holds `query` with it.
 */
export const listGithubRepositories = (query: string) =>
  readNode((client, options) =>
    client.call(
      "source-control.repositories.list",
      query === "" ? {} : { query },
      options,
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
