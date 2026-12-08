import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";
import type { Effect, Option } from "effect";

import type { GithubHostReader } from "../github/host/index.js";
import type { NodeRuntimeError } from "../runtime/errors/index.js";
import type { PreviewProofs } from "../session/preview-proof/index.js";
import type { SessionShipGit } from "../session/worktree/index.js";
import type {
  PersistedCommand,
  PersistedCommandResult,
} from "../storage/journal/index.js";

const SHIP_METHODS = [
  "pr.merge.confirm",
  "pr.merge.preview",
  "session.git.ship.confirm",
  "session.git.ship.preview",
] as const;

export type ShipRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: (typeof SHIP_METHODS)[number] }
>;
export type ShipResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: (typeof SHIP_METHODS)[number] }
>;
export type ShipInput<TMethod extends ShipRequest["method"]> = Extract<
  ShipRequest,
  { readonly method: TMethod }
>["parameters"];

/** Each ship and each merge journals under its own stream, named by its command. */
export const SESSION_SHIP_AGGREGATE = "session-ship";
export const PR_MERGE_AGGREGATE = "pr-merge";

/** Who a receipt names and what makes a retry of the same command the same. */
export type ShipIdentity = Pick<
  PersistedCommand,
  "actorId" | "commandId" | "method" | "requestDigest"
>;

/** A receipt to journal once a ship or a merge took effect on the code host. */
export type ShipRecord = ShipIdentity &
  Pick<
    PersistedCommand,
    | "aggregateType"
    | "eventPayloadJson"
    | "eventType"
    | "resultJson"
    | "targetId"
    | "targetType"
  >;

/** What a ship and a merge keep in the Node's store: receipts alone, no table of their own. */
export type ShipStore = {
  /** A command's first receipt, which a retry answers with. */
  readonly findReceipt: (
    identity: ShipIdentity,
  ) => Effect.Effect<PersistedCommandResult | undefined, NodeRuntimeError>;
  /** The Node's one set of preview proofs. */
  readonly previewProofs: PreviewProofs;
  readonly record: (
    record: ShipRecord,
  ) => Effect.Effect<PersistedCommandResult, NodeRuntimeError>;
  /** The Session's title, the default commit subject, or none. */
  readonly sessionTitle: (
    sessionId: string,
  ) => Effect.Effect<string | undefined, NodeRuntimeError>;
};

/** Links the shipped pull request to its Session (`pr.link`), answering the link, or none when it could not. */
export type ShipLink = (input: {
  readonly actorId: string;
  readonly commandId: string;
  readonly number: number;
  readonly repository: string;
  readonly sessionId: string;
}) => Effect.Effect<Option.Option<string>>;

export type ShipServices = {
  readonly host: Pick<GithubHostReader, "pushAccess" | "rest">;
  readonly link?: ShipLink;
  readonly store: ShipStore;
  readonly worktrees: SessionShipGit;
};

const SHIP_METHOD_SET: ReadonlySet<string> = new Set(SHIP_METHODS);

export const isShipRequest = (
  request: LocalNodeRequestPayload,
): request is ShipRequest => SHIP_METHOD_SET.has(request.method);
