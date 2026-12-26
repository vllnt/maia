import type { EXECUTOR_IDS, LocalNodeRequestPayload } from "@maiaos/protocol";
import { Effect } from "effect";

import type { AgentDefinitionResolver } from "../../../../agent/index.js";
import type {
  ExecutorRegistry,
  PiManagedRuntimeService,
} from "../../../../harness/conversation/index.js";
import type { RepositoryInspector } from "../../../../project-workspace/repository/index.js";
import type { ProviderPoolService } from "../../../../provider/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../runtime/errors/index.js";
import type { NodeDatabaseOperations } from "../../../../storage/database/operations/index.js";
import type { HostPlacement } from "../../../admission/index.js";
import type {
  HostAuthoritySetting,
  LaunchCheckServices,
} from "../../../host-authority/index.js";
import type { SessionDelegation } from "../../../storage/index.js";
import type { SessionWorktreeService } from "../../../worktree/index.js";
import type { SessionActivationServices } from "../../activation/index.js";
import type {
  SessionListServices,
  SessionShowReads,
} from "../../observation/index.js";
import type { SessionSettingsServices } from "../../settings/index.js";

export type SessionRequest = Extract<
  LocalNodeRequestPayload,
  {
    readonly method:
      | "session.archive"
      | "session.create"
      | "session.defaults.show"
      | "session.diff"
      | "session.events.list"
      | "session.fork.confirm"
      | "session.fork.preview"
      | "session.git.status"
      | "session.list"
      | "session.observe"
      | "session.pin"
      | "session.placement.show"
      | "session.rename"
      | "session.resume"
      | "session.search"
      | "session.settings.set"
      | "session.setup.confirm"
      | "session.setup.preview"
      | "session.show"
      | "session.spawn.confirm"
      | "session.spawn.preview"
      | "session.start"
      | "session.stop"
      | "session.switch.confirm"
      | "session.switch.preview"
      | "session.unarchive"
      | "session.usage-limit.set"
      | "session.wait";
  }
>;

export const LOCAL_USER_ACTOR_ID = "actor_local_user";

export type SessionRequestServices = SessionSettingsServices &
  SessionShowReads & {
    /** The host-Session adoption check every activation runs; absent refuses host Sessions. */
    readonly adoptionGuard?: SessionActivationServices["adoptionGuard"];
    readonly database: NodeDatabaseOperations & {
      /** The Run ledger's attention read, which a Session read joins. */
      readonly runLedger: {
        readonly attention: NonNullable<SessionListServices["attention"]>;
      };
    };
    readonly definitions?: AgentDefinitionResolver["Service"];
    readonly executors?: ExecutorRegistry;
    readonly headroom?: Effect.Effect<void, NodeRuntimeError>;
    /** The Node's kill switch for host-authority Sessions; absent means disabled. */
    readonly hostAuthority?: HostAuthoritySetting;
    /** The host check a create passes, as an answer a placement read carries. */
    readonly hostPlacement?: Effect.Effect<HostPlacement>;
    readonly inferResumeParent?: boolean;
    readonly inspector: RepositoryInspector["Service"];
    readonly pi?: PiManagedRuntimeService;
    readonly providerPools?: ProviderPoolService;
    readonly queueWake?: SessionActivationServices["queueWake"];
    readonly runtime: {
      readonly maiaVersion: string;
      readonly runtimeDirectory: string;
      readonly stateDirectory?: string;
    };
    /** The synced Skills a Session launching now gets; absent without a skills sync. */
    readonly syncedSkills?: SessionActivationServices["syncedSkills"];
    readonly woken?: LaunchCheckServices["woken"];
    /** Coding Sessions; a Node without it refuses them. */
    readonly worktrees?: SessionWorktreeService;
  };

/** Who creates: the operator, or a Session's own credential creating a child. A spawn names its parent through `delegation`, which may live on another Node. */
export type SessionCreator = {
  readonly actorId: string;
  /** A write the create transaction commits with the Session, as a board delegation's claim. */
  readonly alongside?: Parameters<
    NodeDatabaseOperations["createSession"]
  >[0]["alongside"];
  readonly delegation?: SessionDelegation;
  readonly parentSessionId?: string;
};

export const OPERATOR_CREATOR: SessionCreator = {
  actorId: LOCAL_USER_ACTOR_ID,
};

export const codingSessionsUnavailable = () =>
  makeNodeRuntimeError(
    "command_not_implemented",
    "Coding Sessions are not enabled by this node.",
  );

export const requireWorktrees = (
  services: Pick<SessionRequestServices, "worktrees">,
): Effect.Effect<SessionWorktreeService, NodeRuntimeError> =>
  services.worktrees === undefined
    ? Effect.fail(codingSessionsUnavailable())
    : Effect.succeed(services.worktrees);

export const activationServices = (services: SessionRequestServices) => ({
  ...(services.adoptionGuard === undefined
    ? {}
    : { adoptionGuard: services.adoptionGuard }),
  database: services.database,
  ...(services.executors === undefined
    ? {}
    : { executors: services.executors }),
  ...(services.hostAuthority === undefined
    ? {}
    : { hostAuthority: services.hostAuthority }),
  inspector: services.inspector,
  ...(services.pi === undefined ? {} : { pi: services.pi }),
  ...(services.queueWake === undefined
    ? {}
    : { queueWake: services.queueWake }),
  runtime: services.runtime,
  ...(services.syncedSkills === undefined
    ? {}
    : { syncedSkills: services.syncedSkills }),
  ...(services.worktrees === undefined
    ? {}
    : { worktrees: services.worktrees }),
});

/** The runtime service hosting a Session, when this node runs one for it. */
export const runtimeFor = (
  services: Pick<SessionRequestServices, "executors" | typeof EXECUTOR_IDS.pi>,
  session: {
    readonly executor?: { readonly kind: string };
  },
) =>
  session.executor === undefined
    ? services.pi
    : services.executors?.registrations.find(
        ({ id }) => id === session.executor?.kind,
      )?.runtime;
