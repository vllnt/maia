import type {
  ProcessLaunchAuthorization,
  ProcessResourceLaunchRequest,
  RegisteredProcessResourceLaunchRequest,
} from "../../contract/index.js";
import type {
  DarwinVouchedAdapter,
  DarwinVouchedTargetExpectation,
} from "../../launch/index.js";
import type { NativeProcessHostArtifactLease } from "../artifact/index.js";

export type PosixNativeProcessHostOptions = {
  readonly targets: readonly DarwinVouchedTargetExpectation[];
};

/** What the helper's environment says about the tree it launches. */
export type HelperLaunch = Pick<
  ProcessResourceLaunchRequest,
  "darwinSeatbelt" | "filesystem" | "readDenials"
> & {
  /** The launch's vendor authorization, when the approved binary runs. */
  readonly authorization?: ProcessLaunchAuthorization;
  readonly owner: Pick<ProcessResourceLaunchRequest["owner"], "kind">;
  /** The adapter of the vouched target the helper launches. */
  readonly target?: DarwinVouchedAdapter;
};

export type SpawnHelperInput = {
  readonly artifact: NativeProcessHostArtifactLease;
  readonly attachmentDescriptor?: number;
  readonly detached: boolean;
  readonly launch: HelperLaunch;
  readonly targetDescriptor: number;
};

/** Whether the scope that releases the helper leaves it running. */
export type HelperKeep = { kept: boolean };

export type VouchedHelperInput = {
  readonly artifact: NativeProcessHostArtifactLease;
  readonly authorization?: ProcessLaunchAuthorization;
  readonly options: PosixNativeProcessHostOptions;
  /** The cgroup the helper joins before the Node sends it a frame. */
  readonly placement?: string;
  readonly request: RegisteredProcessResourceLaunchRequest;
};
