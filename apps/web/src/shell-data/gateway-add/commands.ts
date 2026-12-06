import { nextCompactId } from "@maiaos/client-core/id-generator";
import { Effect } from "effect";

import {
  type Connection,
  type WriteFailure,
  writeNode,
} from "../../connection";
import type { GatewayAsk } from "../../preview-shell/gateway-add";

/**
 * An add the Node never answered: the same values retry as the same
 * command, so the Node replays it. It holds the ask alone, never a key: a
 * keyed retry with another key is the Node's to refuse.
 */
export type UnansweredAdd = {
  readonly ask: GatewayAsk;
  readonly commandId: string;
};

/** Where the live hook keeps the unanswered add between runs: `remember` replaces it. */
export type AddMemory = {
  readonly held?: UnansweredAdd;
  readonly remember: (add?: UnansweredAdd) => void;
};

/** The unanswered add's command for the same values, or a new one. */
const commandFor = (ask: GatewayAsk, unanswered?: UnansweredAdd) =>
  unanswered?.ask.name === ask.name &&
  unanswered.ask.baseUrl === ask.baseUrl &&
  unanswered.ask.apiKeyEnv === ask.apiKeyEnv
    ? Effect.succeed(unanswered.commandId)
    : nextCompactId("command");

/** `connection.gateway.create` with the variable's name, or the key the page took (D-356). */
const send = (ask: GatewayAsk, commandId: string, apiKey?: string) =>
  writeNode(
    (client, call) =>
      client.createGatewayConnection(
        {
          ...(apiKey === undefined ? {} : { apiKey }),
          ...(ask.apiKeyEnv === undefined ? {} : { apiKeyEnv: ask.apiKeyEnv }),
          baseUrl: ask.baseUrl,
          commandId: call.commandId,
          name: ask.name,
        },
        call.options,
      ),
    commandId,
  );

/**
 * Adds a gateway by its key's variable, or by `apiKey` where the page took
 * the key, and gives the receipt's words. An unanswered add of the same
 * values keeps its command; `memory` gets the add when it goes unanswered
 * again, and nothing otherwise. `apiKey` is an argument alone: the program
 * keeps it in no state, and no failure or result carries it.
 */
export const createGateway = (
  ask: GatewayAsk,
  { held, remember }: AddMemory,
  apiKey?: string,
): Effect.Effect<string, WriteFailure, Connection> =>
  Effect.flatMap(commandFor(ask, held), (commandId) =>
    send(ask, commandId, apiKey).pipe(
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
