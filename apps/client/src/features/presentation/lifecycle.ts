import type {
  CollectionState,
  CollectionView,
  DirectorySelection,
  PresentationDirectoryResult,
} from "@maiaos/client-core/presentation";
import type { Dispatch, SetStateAction } from "react";

export type Snapshot<
  TPage = PresentationDirectoryResult,
  TSelection extends { readonly generation: number } = DirectorySelection,
  TTarget = string,
> = {
  readonly mount: Mount<TPage, TSelection, TTarget>;
  readonly state: CollectionState<TPage>;
};
export type Mount<
  TPage = PresentationDirectoryResult,
  TSelection extends { readonly generation: number } = DirectorySelection,
  TTarget = string,
> = {
  active: boolean;
  readonly binding: object;
  readonly emit: Dispatch<
    SetStateAction<Snapshot<TPage, TSelection, TTarget> | undefined>
  >;
  view?: CollectionView<TPage, TSelection, TTarget>;
};
export const publish = <
  TPage,
  TSelection extends { readonly generation: number },
  TTarget,
>(
  mount: Mount<TPage, TSelection, TTarget>,
  state: CollectionState<TPage>,
) => {
  if (mount.active)
    mount.emit((prior) =>
      !mount.active ||
      (prior?.mount === mount && prior.state.generation > state.generation)
        ? prior
        : { mount, state },
    );
};
export const fault = <
  TPage,
  TSelection extends { readonly generation: number },
  TTarget,
>(
  owned?: Snapshot<TPage, TSelection, TTarget>,
) => {
  if (!owned?.mount.active) return;
  const { mount, state } = owned;
  mount.active = false;
  mount.view?.run(mount.view.revoke);
  mount.emit({
    mount,
    state: { generation: state.generation, reason: "invalid", status: "error" },
  });
};
