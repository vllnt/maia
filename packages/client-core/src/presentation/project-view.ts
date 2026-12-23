import {
  type PresentationProjectListResult,
  presentationProjectListResultSchema,
} from "@maiaos/sdk";
import { Effect, Option } from "effect";

import {
  type CollectionState,
  makeCollectionView,
} from "./collection-view/index.js";
import {
  PresentationApi,
  PresentationError,
  type ProjectListRequest,
} from "./service/index.js";

export type PortfolioProject = {
  readonly containerId: string;
  readonly containerRevision: string;
  readonly membershipCursor?: string;
  readonly projectId: string;
  readonly projectRevision: string;
};
export type ProjectListState = CollectionState<PresentationProjectListResult>;
export type ProjectSelection = PortfolioProject & {
  readonly generation: number;
};
const admitPage = (raw: unknown, expected: ProjectListRequest) =>
  Effect.try({
    catch: () => new PresentationError("invalid"),
    try: () => {
      const page = presentationProjectListResultSchema.parse(raw);
      if (
        page.viewId !== expected.viewId ||
        page.generation !== expected.generation ||
        page.resources.container.id !== expected.containerId ||
        page.membershipCursor !== expected.afterCursor ||
        page.resources.projects.length > 20
      )
        throw new PresentationError("invalid");
      return page;
    },
  });
const selected = (
  page: PresentationProjectListResult,
  expected: ProjectSelection,
): PortfolioProject | undefined => {
  if (
    page.resources.container.id !== expected.containerId ||
    page.resources.container.revision !== expected.containerRevision ||
    page.membershipCursor !== expected.membershipCursor ||
    !page.resources.projects.some(
      (item) =>
        item.id === expected.projectId &&
        item.revision === expected.projectRevision,
    )
  )
    return undefined;
  return {
    containerId: page.resources.container.id,
    containerRevision: page.resources.container.revision,
    projectId: expected.projectId,
    projectRevision: expected.projectRevision,
    ...(page.membershipCursor === undefined
      ? {}
      : { membershipCursor: page.membershipCursor }),
  };
};
export const makeProjectListView = (
  containerId: string,
  emit: (state: ProjectListState) => void,
) =>
  Effect.gen(function* () {
    const api = yield* PresentationApi;
    return yield* makeCollectionView<
      PresentationProjectListResult,
      ProjectSelection,
      PortfolioProject
    >(
      {
        identifier: api.identifier,
        read: (input) => {
          const expected = { ...input, containerId };
          return api
            .projects(expected)
            .pipe(Effect.flatMap((raw) => admitPage(raw, expected)));
        },
        selected: (page, expected) =>
          Option.fromUndefinedOr(selected(page, expected)),
      },
      emit,
    );
  });
export type ProjectListView = Effect.Success<
  ReturnType<typeof makeProjectListView>
>;
