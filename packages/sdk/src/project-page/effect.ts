import {
  type ProjectPage,
  type ProjectPageArchiveParameters,
  projectPageArchiveResultSchema,
  type ProjectPageCreateParameters,
  projectPageCreateResultSchema,
  type ProjectPageHistoryParameters,
  projectPageHistoryResultSchema,
  type ProjectPageListParameters,
  projectPageListResultSchema,
  type ProjectPagePatchParameters,
  projectPagePatchResultSchema,
  type ProjectPageReorderParameters,
  projectPageReorderResultSchema,
  type ProjectPageRestoreParameters,
  projectPageRestoreResultSchema,
  type ProjectPageShowParameters,
  projectPageShowResultSchema,
} from "@maiaos/protocol";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { ProjectPageClient } from "./project-page.js";

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The Project page response did not match the request.",
    );
};

const nextRevision = (revision: string): string =>
  (BigInt(revision) + 1n).toString();

const samePage = (
  page: Pick<ProjectPage, "id" | "projectId">,
  input: { readonly pageId: string; readonly projectId: string },
): boolean => page.id === input.pageId && page.projectId === input.projectId;

const parseList = (value: unknown, input: ProjectPageListParameters) => {
  const result = projectPageListResultSchema.parse(value);
  requireMatch(
    result.projectId === input.projectId &&
      result.pages.every(
        (page) =>
          page.projectId === input.projectId &&
          (input.includeArchived === true || page.state === "active"),
      ),
  );
  return result;
};
const parseShow = (value: unknown, input: ProjectPageShowParameters) => {
  const result = projectPageShowResultSchema.parse(value);
  const { page } = result;
  requireMatch(
    page.projectId === input.projectId &&
      (input.pageId === undefined || page.id === input.pageId) &&
      (input.slug === undefined || page.slug === input.slug) &&
      (input.revision === undefined || page.revision === input.revision),
  );
  return result;
};
const parseHistory = (value: unknown, input: ProjectPageHistoryParameters) => {
  const result = projectPageHistoryResultSchema.parse(value);
  requireMatch(
    result.pageId === input.pageId &&
      (input.limit === undefined || result.entries.length <= input.limit),
  );
  return result;
};
const parseCreate = (value: unknown, input: ProjectPageCreateParameters) => {
  const result = projectPageCreateResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.page.projectId === input.projectId &&
      result.page.slug === input.slug,
  );
  return result;
};
const parsePatch = (value: unknown, input: ProjectPagePatchParameters) => {
  const result = projectPagePatchResultSchema.parse(value);
  requireMatch(
    result.outcome === "conflict"
      ? result.pageId === input.pageId
      : result.commandId === input.commandId && samePage(result.page, input),
  );
  return result;
};
const parseReorder = (value: unknown, input: ProjectPageReorderParameters) => {
  const result = projectPageReorderResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.projectId === input.projectId &&
      result.pageIds.join("\n") === input.pageIds.join("\n"),
  );
  return result;
};
const parseArchive = (value: unknown, input: ProjectPageArchiveParameters) => {
  const result = projectPageArchiveResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      samePage(result.page, input) &&
      result.page.revision === nextRevision(input.expectedRevision),
  );
  return result;
};
const parseRestore = (value: unknown, input: ProjectPageRestoreParameters) => {
  const result = projectPageRestoreResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      samePage(result.page, input) &&
      result.page.revision === nextRevision(input.expectedRevision),
  );
  return result;
};

type PageOperations<TError, TName extends keyof ProjectPageClient> = Pick<
  EffectClient<ProjectPageClient, MaiaClientError | TError>,
  TName
>;

const makeReadOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): PageOperations<
  TError,
  "listProjectPageHistory" | "listProjectPages" | "showProjectPage"
> => ({
  listProjectPageHistory: (parameters, options) =>
    request(
      { method: "project.page.history", parameters },
      { parse: (value) => parseHistory(value, parameters) },
      options,
    ),
  listProjectPages: (parameters, options) =>
    request(
      { method: "project.page.list", parameters },
      { parse: (value) => parseList(value, parameters) },
      options,
    ),
  showProjectPage: (parameters, options) =>
    request(
      { method: "project.page.show", parameters },
      { parse: (value) => parseShow(value, parameters) },
      options,
    ),
});

const verified =
  <TError>(request: LocalNodeEffectRequester<TError>) =>
  <TOutput>(
    payload: Parameters<typeof request>[0],
    parse: (value: unknown) => TOutput,
    options: Parameters<typeof request>[2],
  ) =>
    verifiedMutation(request(payload, { parse }, options), options);

/** The writes that add a Page, change its blocks and order the Pages. */
const makeContentWrites = <TError>(
  request: LocalNodeEffectRequester<TError>,
): PageOperations<
  TError,
  "createProjectPage" | "patchProjectPage" | "reorderProjectPages"
> => {
  const mutate = verified(request);
  return {
    createProjectPage: (parameters, options) =>
      mutate(
        { method: "project.page.create", parameters },
        (value) => parseCreate(value, parameters),
        options,
      ),
    patchProjectPage: (parameters, options) =>
      mutate(
        { method: "project.page.patch", parameters },
        (value) => parsePatch(value, parameters),
        options,
      ),
    reorderProjectPages: (parameters, options) =>
      mutate(
        { method: "project.page.reorder", parameters },
        (value) => parseReorder(value, parameters),
        options,
      ),
  };
};

/** The writes that archive a Page and restore an earlier revision. */
const makeLifecycleWrites = <TError>(
  request: LocalNodeEffectRequester<TError>,
): PageOperations<TError, "archiveProjectPage" | "restoreProjectPage"> => {
  const mutate = verified(request);
  return {
    archiveProjectPage: (parameters, options) =>
      mutate(
        { method: "project.page.archive", parameters },
        (value) => parseArchive(value, parameters),
        options,
      ),
    restoreProjectPage: (parameters, options) =>
      mutate(
        { method: "project.page.restore", parameters },
        (value) => parseRestore(value, parameters),
        options,
      ),
  };
};

/**
 * Project Pages. A write whose acknowledgement fails verification reports
 * `outcome_unknown`: reconcile the original command ID, because the Node may
 * have recorded the receipt. A patch conflict is a typed result, not an error.
 */
export const makeProjectPageOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<ProjectPageClient, MaiaClientError | TError> => ({
  ...makeReadOperations(request),
  ...makeContentWrites(request),
  ...makeLifecycleWrites(request),
});
