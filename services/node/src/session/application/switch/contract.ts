import type { Session, SessionResult } from "@maiaos/protocol";
import type { Effect } from "effect";

import type { ExecutorRegistry } from "../../../harness/registry/index.js";
import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import type { HostAuthoritySetting } from "../../host-authority/index.js";

import type { SwitchConfirmation, SwitchedExecutor } from "./binding.js";

type Fx<T> = Effect.Effect<T, NodeRuntimeError>;

export type SwitchConfirmResult = Extract<
  SessionResult,
  { readonly method: "session.switch.confirm" }
>;
type SwitchExecutors = ExecutorRegistry<{
  readonly requireUsable?: (access: "host" | "read" | "write") => Fx<void>;
}>;
type PiPool = {
  readonly availableCredentialCount: number;
  readonly default: boolean;
  readonly model: string;
  readonly poolId: string;
  readonly providerId: string;
};
export type SwitchProviderPools = {
  readonly list: Fx<{ readonly pools: readonly PiPool[] }>;
};
type InPlacePlanInput = {
  readonly expectedRevision?: string;
  readonly isSourceCommand?: (text: string) => boolean;
  readonly isTargetCommand?: (text: string) => boolean;
  readonly provider?: Pick<PiPool, "model" | "poolId" | "providerId">;
  readonly sessionId: string;
  readonly target: SwitchedExecutor;
  readonly targetSupportsAttachments: boolean;
};
export type InPlaceCommitInput = InPlacePlanInput & {
  readonly actorId: string;
  readonly commandId: string;
  readonly expectedRevision: string;
  readonly requestDigest: string;
};
type FenceTarget = {
  readonly commandId: string;
  readonly sessionId: string;
  readonly stopRevision: string;
};
export type SwitchDatabase = {
  readonly inPlaceSwitch: {
    readonly commit: (
      input: InPlaceCommitInput & Pick<FenceTarget, "stopRevision">,
    ) => Fx<SwitchConfirmResult>;
    readonly fence: (
      input: InPlacePlanInput & Pick<FenceTarget, "commandId">,
    ) => Fx<{ readonly stopRevision: string }>;
    readonly holds: (target: FenceTarget) => Fx<boolean>;
    readonly markStopped: (target: FenceTarget) => Fx<void>;
    readonly preview: (
      input: InPlacePlanInput,
    ) => Fx<{ readonly goalCarried: boolean }>;
    readonly replay: (
      input: Pick<
        InPlaceCommitInput,
        "actorId" | "commandId" | "requestDigest" | "sessionId"
      >,
    ) => Fx<SwitchConfirmResult | undefined>;
  };
  readonly launches: {
    readonly cancel: (
      sessionId: string,
      stillWanted: Fx<boolean>,
    ) => Fx<number>;
  };
  readonly readConnection: (
    connectionId: string,
  ) => Fx<{ readonly executor?: string }>;
  readonly showSession: (
    sessionId: string,
  ) => Fx<{ readonly session: Session }>;
};

export type InPlaceSwitchServices = {
  readonly actorId: string;
  readonly database: SwitchDatabase;
  readonly executors?: SwitchExecutors;
  readonly hostAuthority?: HostAuthoritySetting;
  readonly pi?: unknown;
  readonly providerPools?: SwitchProviderPools;
  readonly requireConfirmation: (
    source: Session,
    input: { readonly digest: string; readonly parameters: SwitchConfirmation },
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly scheduleActivation: (
    sessionId: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly stopRuntime: (
    source: Session,
    stillWanted: Effect.Effect<boolean, NodeRuntimeError>,
  ) => Effect.Effect<boolean, NodeRuntimeError>;
};
