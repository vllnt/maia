import { attemptRead, type ReadOptions } from "@maiaos/client-core/records";
import { classifyClientError, type LocalNodeClient } from "@maiaos/sdk";
import { Effect } from "effect";

import { Connection } from "./connection";

/**
 * Why a read of the Node gave no answer a page can show: the Node refuses it
 * (`denied`), lacks it (`unavailable`), or did not answer (`offline`).
 */
export type Fault = "denied" | "offline" | "unavailable";

/** What a page tells a person about each fault, and what to do. */
export const FAULT_MESSAGES: Readonly<Record<Fault, string>> = {
  denied: "The Node does not let this session read this.",
  offline: "The Node did not answer. Check that it is running.",
  unavailable: "This Node does not offer this read yet.",
};

/** The page's word for the failure of a read. */
export const faultOf = (error: unknown): Fault => {
  const { kind } = classifyClientError(error, { mutation: false });
  return kind === "denied" || kind === "unavailable" ? kind : "offline";
};

/**
 * One bounded read of the Node that fails with the raw error, so a page can
 * tell a Node that did not answer from a Node that refused. Other pages use
 * `readNode`.
 */
export const attemptNode = <TResult>(
  request: (client: LocalNodeClient, options: ReadOptions) => Promise<TResult>,
): Effect.Effect<TResult, unknown, Connection> =>
  Effect.flatMap(Effect.service(Connection), ({ client }) =>
    attemptRead((options) => request(client, options)),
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
