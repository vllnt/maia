import {
  COCKPIT_CLIENT_METHODS,
  type CockpitClient,
} from "@maiaos/client-core/cockpit";
import { classifyClientError, type LocalNodeRequestOptions } from "@maiaos/sdk";
import type { LocalNodeEffectClient } from "@maiaos/sdk/node/effect";
import type * as Context from "effect/Context";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import {
  type CliNodeConnection,
  newCliIdentifier,
  retryBriefSaturation,
} from "../../local-node/index.js";

import { type HeldConnection, noConnection } from "./node-connection.js";

type Operation = (
  parameters: unknown,
  options: LocalNodeRequestOptions,
) => Effect.Effect<unknown, unknown>;

/** The Node rejected the credential the connection holds. */
const rejectsCredential = (error: unknown): boolean => {
  const { code } = classifyClientError(error, { mutation: false });
  return code === "authentication_failed" || code === "credential_invalid";
};

/**
 * The Node did not answer, or rejected the credential. The Node's other
 * refusals, and the client's own full transport, leave the connection sound.
 */
const connectionLost = (error: unknown): boolean => {
  const { code, kind } = classifyClientError(error, { mutation: false });
  return (
    (kind === "offline" && code !== "saturated") ||
    kind === "outcome_unknown" ||
    code === "node_unavailable" ||
    rejectsCredential(error)
  );
};

/**
 * Hands a lost connection back to the holder to reopen. A rejected credential
 * may be one the held connection kept after the Node's token changed, so the
 * call fails as connecting, never as `auth`, while the holder opens a
 * connection with the current one.
 */
const failedOn =
  (held: HeldConnection, connection: CliNodeConnection) => (error: unknown) =>
    Effect.andThen(
      connectionLost(error) ? held.lose(connection) : Effect.void,
      Effect.fail(
        rejectsCredential(error) ? noConnection("node_connecting") : error,
      ),
    );

const operationOf = (client: LocalNodeEffectClient, name: string): Operation =>
  Reflect.get(client, name) as Operation;

/**
 * The cockpit's client over a Node's held connection. Each call runs in
 * `context`, the one the dashboard's scope captured, so the retry reads the
 * same `Clock` as client-core's deadline; the deadline travels in the request
 * options. A call rejects with the SDK's error, and one that finds its
 * connection lost hands it back to the holder. A call the deadline
 * interrupts got no answer, which the holder counts.
 */
export const makeCockpitClient = (
  held: HeldConnection,
  context: Context.Context<SecureRandom.SecureRandom>,
): CockpitClient =>
  Object.fromEntries(
    COCKPIT_CLIENT_METHODS.map((name) => [
      name,
      (parameters: unknown, options?: LocalNodeRequestOptions) =>
        Effect.runPromiseWith(context)(
          Effect.flatMap(held.current, (connection) =>
            retryBriefSaturation(
              Effect.flatMap(newCliIdentifier("request"), (messageId) =>
                operationOf(connection.client, name)(parameters, {
                  ...options,
                  messageId,
                }),
              ),
              options?.deadlineAt,
            ).pipe(
              Effect.onExit((exit) =>
                held.heard(connection, !Exit.hasInterrupts(exit)),
              ),
              Effect.catch(failedOn(held, connection)),
            ),
          ),
          options?.signal === undefined ? {} : { signal: options.signal },
        ),
    ]),
  ) as CockpitClient;
