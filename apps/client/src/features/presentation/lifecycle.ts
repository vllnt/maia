import type {
  DirectoryState,
  DirectoryView,
} from "@maiaos/client-core/presentation";
import type { Dispatch, SetStateAction } from "react";

export type Snapshot = {
  readonly mount: Mount;
  readonly state: DirectoryState;
};
export type Mount = {
  active: boolean;
  readonly binding: object;
  readonly emit: Dispatch<SetStateAction<Snapshot | undefined>>;
  view?: DirectoryView;
};
export const fault = (owned?: Snapshot) => {
  if (!owned?.mount.active) return;
  const { mount, state } = owned;
  mount.active = false;
  mount.view?.run(mount.view.revoke);
  mount.emit({
    mount,
    state: { generation: state.generation, reason: "invalid", status: "error" },
  });
};
