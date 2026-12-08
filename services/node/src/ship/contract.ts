import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";
import type { Effect, Option } from "effect";

import type { GithubHostReader } from "../github/host/index.js";
import type { SessionShipGit } from "../session/worktree/index.js";

import type { ShipStore } from "./storage/index.js";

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
