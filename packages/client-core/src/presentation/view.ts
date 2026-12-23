import {
  type PresentationDirectoryResult,
  presentationDirectoryResultSchema,
} from "@maiaos/sdk";
import { Effect, Option } from "effect";

import {
  type CollectionState,
  makeCollectionView,
} from "./collection-view/index.js";
import {
  type DirectoryRequest,
  PresentationApi,
  PresentationError,
} from "./service/index.js";

export type DirectoryState = CollectionState<PresentationDirectoryResult>;
export type DirectorySelection = {
  readonly containerId: string;
  readonly generation: number;
  readonly revision: string;
};
const admitPage = (raw: unknown, expected: DirectoryRequest) =>
  Effect.try({
    catch: () => new PresentationError("invalid"),
    try: () => {
      const page = presentationDirectoryResultSchema.parse(raw);
      if (
        page.viewId !== expected.viewId ||
        page.generation !== expected.generation ||
        page.resources.items.length > 20
      )
        throw new PresentationError("invalid");
      return page;
    },
  });
export const makeDirectoryView = (emit: (state: DirectoryState) => void) =>
  Effect.gen(function* () {
    const api = yield* PresentationApi;
    return yield* makeCollectionView<
      PresentationDirectoryResult,
      DirectorySelection,
      string
    >(
      {
        identifier: api.identifier,
        read: (input) =>
          api
            .directory(input)
            .pipe(Effect.flatMap((raw) => admitPage(raw, input))),
        selected: (page, expected) =>
          page.resources.items.some(
            (item) =>
              item.id === expected.containerId &&
              item.revision === expected.revision,
          )
            ? Option.some(expected.containerId)
            : Option.none(),
      },
      emit,
    );
  });
export type DirectoryView = Effect.Success<
  ReturnType<typeof makeDirectoryView>
>;
