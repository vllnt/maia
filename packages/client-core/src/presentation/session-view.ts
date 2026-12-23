import {
  type PresentationSessionListResult,
  presentationSessionListResultSchema,
} from "@maiaos/sdk";
import { Effect, Option } from "effect";

import {
  type CollectionState,
  makeCollectionView,
} from "./collection-view/index.js";
import type { PortfolioProject } from "./project-view.js";
import {
  PresentationApi,
  PresentationError,
  type SessionListRequest,
} from "./service/index.js";

export type SessionListState = CollectionState<PresentationSessionListResult>;
export type SessionTarget = {
  readonly sessionId: string;
  readonly target: PortfolioProject;
};
export type SessionSelection = SessionTarget & {
  readonly generation: number;
  readonly revision: string;
};
const sameTarget = (left: PortfolioProject, right: PortfolioProject) =>
  left.containerId === right.containerId &&
  left.containerRevision === right.containerRevision &&
  left.projectId === right.projectId &&
  left.projectRevision === right.projectRevision &&
  left.membershipCursor === right.membershipCursor;
const admitPage = (raw: unknown, expected: SessionListRequest) =>
  Effect.try({
    catch: () => new PresentationError("invalid"),
    try: () => {
      const page = presentationSessionListResultSchema.parse(raw);
      if (
        page.viewId !== expected.viewId ||
        page.generation !== expected.generation ||
        !sameTarget(page.target, expected.target) ||
        page.resources.items.length > 20
      )
        throw new PresentationError("invalid");
      return page;
    },
  });
const selected = (
  page: PresentationSessionListResult,
  expected: SessionSelection,
): Option.Option<SessionTarget> => {
  if (
    !sameTarget(page.target, expected.target) ||
    !page.resources.items.some(
      (item) =>
        item.id === expected.sessionId && item.revision === expected.revision,
    )
  )
    return Option.none();
  return Option.some({
    sessionId: expected.sessionId,
    target: { ...page.target },
  });
};
export const makeSessionListView = (
  target: PortfolioProject,
  emit: (state: SessionListState) => void,
) => {
  const boundTarget = { ...target };
  return Effect.gen(function* () {
    const api = yield* PresentationApi;
    return yield* makeCollectionView<
      PresentationSessionListResult,
      SessionSelection,
      SessionTarget
    >(
      {
        identifier: api.identifier,
        read: (input) => {
          const expected = { ...input, target: { ...boundTarget } };
          return api
            .sessions(expected)
            .pipe(Effect.flatMap((raw) => admitPage(raw, expected)));
        },
        selected,
      },
      emit,
    );
  });
};
export type SessionListView = Effect.Success<
  ReturnType<typeof makeSessionListView>
>;
