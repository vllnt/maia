import { nextCompactId } from "@maiaos/client-core/id-generator";
import { Effect } from "effect";

import {
  type Connection,
  type WriteFailure,
  writeNode,
} from "../../connection";
import type { GatewayAsk } from "../../preview-shell/gateway-add";

/** An add the Node never answered: the same values retry as the same command, so the Node replays it. */
export type UnansweredAdd = {
  readonly ask: GatewayAsk;
  readonly commandId: string;
};

/** The unanswered add's command for the same values, or a new one. */
const commandFor = (ask: GatewayAsk, unanswered?: UnansweredAdd) =>
  unanswered?.ask.name === ask.name &&
  unanswered.ask.baseUrl === ask.baseUrl &&
  unanswered.ask.apiKeyEnv === ask.apiKeyEnv
    ? Effect.succeed(unanswered.commandId)
    : nextCompactId("command");

/** `connection.gateway.create` with the variable's name, never a key (D-356). */
const send = (ask: GatewayAsk, commandId: string) =>
  writeNode(
    (client, call) =>
      client.createGatewayConnection(
        {
          apiKeyEnv: ask.apiKeyEnv,
          baseUrl: ask.baseUrl,
          commandId: call.commandId,
          name: ask.name,
        },
        call.options,
      ),
    commandId,
  );

/**
 * Adds a gateway by its key's variable and gives the receipt's words. An
 * unanswered add of the same values keeps its command; `remember` gets the
 * add when it goes unanswered again, and nothing otherwise.
 */
export const createGateway = (
  ask: GatewayAsk,
  unanswered: UnansweredAdd | undefined,
  remember: (add?: UnansweredAdd) => void,
): Effect.Effect<string, WriteFailure, Connection> =>
  Effect.flatMap(commandFor(ask, unanswered), (commandId) =>
    send(ask, commandId).pipe(
      Effect.tapError(({ unanswered: lost }) =>
        Effect.sync(() => {
          remember(lost === true ? { ask, commandId } : undefined);
        }),
      ),
      Effect.tap(() =>
        Effect.sync(() => {
          remember();
        }),
      ),
    ),
  ).pipe(
    Effect.map(
      ({ connection, receipt }) =>
        `Added gateway ${connection.name}. Receipt ${receipt.receiptId}.`,
    ),
  );
