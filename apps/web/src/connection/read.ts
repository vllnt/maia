import { attemptRead, type ReadOptions } from "@maiaos/client-core/records";
import {
  classifyClientError,
  type LocalNodeClient,
  NO_REPLY_CODE,
} from "@maiaos/sdk";
import { Effect } from "effect";

import { Connection } from "./connection";
import { noRoomOf } from "./room";

/**
 * Why a read of the Node gave no answer a page can show: the Node refuses it
 * (`denied`), lacks it (`unavailable`), is busy with other requests and
 * turned it away (`busy`, HTTP 429), has no room an account or the machine
 * frees soon (`full`, see `room.ts`), answered with an error of its own
 * (`failed`), or did not answer (`offline`).
 */
export type Fault =
  "busy" | "denied" | "failed" | "full" | "offline" | "unavailable";

/** What a page tells a person about each fault, and what to do. */
export const FAULT_MESSAGES: Readonly<Record<Fault, string>> = {
  busy: "Refreshing…",
  denied: "The Node does not let this session read this.",
  failed: "The Node answered with an error. Try again.",
  full: "An account or this machine has no room for this now. Try again later.",
  offline: "The Node did not answer. Check that it is running.",
  unavailable: "This Node does not offer this read yet.",
};

/** The codes that say no Node answered: a bridge with no reply, a native confirmation already open, a deadline, or a gateway page that is no envelope. */
const NO_ANSWER = new Set([
  NO_REPLY_CODE,
  "confirmation_unavailable",
  "invalid_response",
  "outcome_unknown",
]);

/**
 * The page's word for the failure of a read, from the SDK's classified
 * error. A machine or an account with no room is `full`. Any other
 * `saturated` refusal is `busy`: the Node's request slots, a refusal of no
 * kind, or a request the SDK or the shell held back at its limit (D-398).
 * A native confirmation already open (`confirmation_unavailable`), a timed-out
 * read (`outcome_unknown`), and a non-envelope gateway reply (`invalid_response`)
 * count as no answer, as no reply does; any structured error envelope the Node
 * answered is `failed`, never `offline`.
 */
export const faultOf = (error: unknown): Fault => {
  const classified = classifyClientError(error, { mutation: false });
  if (noRoomOf(classified) !== undefined) return "full";
  if (classified.code === "saturated") return "busy";
  const { code = "", kind } = classified;
  if (kind === "denied" || kind === "unavailable") return kind;
  return kind === "offline" ||
    kind === "cancelled" ||
    kind === "outcome_unknown" ||
    NO_ANSWER.has(code)
    ? "offline"
    : "failed";
};

/**
 * One bounded read of the Node that fails with the raw error, so a page can
 * tell a Node that did not answer from a Node that refused. Other pages use
 * `readNode`.
 */
export const attemptNode = <TResult>(
  request: (client: LocalNodeClient, options: ReadOptions) => Promise<TResult>,
): Effect.Effect<TResult, unknown, Connection> =>
  Effect.flatMap(Effect.service(Connection), ({ reads }) =>
    attemptRead((options) => request(reads, options)),
  );

/**
 * One bounded read of the Node through the page's connection: a request
 * identifier and a deadline per read, and an abort when the program is
 * interrupted. Pass an SDK read and hand its options on:
 * `readNode((client, options) => client.listProjects({ limit: 20 }, options))`.
 */
export const readNode = <TResult>(
  request: (client: LocalNodeClient, options: ReadOptions) => Promise<TResult>,
): Effect.Effect<TResult, Fault, Connection> =>
  attemptNode(request).pipe(Effect.mapError(faultOf));
