import { Effect } from "effect";

import {
  type Connection,
  type WriteFailure,
  writeNode,
} from "../../connection";
import type { GatewayAsk } from "../../preview-shell/gateway-add";

/**
 * Adds a gateway account (`connection.gateway.create`) that names the
 * Node's environment variable holding its key, so the key never crosses the
 * page (D-356). The Node checks the base URL and the variable's name again
 * and refuses a paired request that carries a key. Gives the receipt's words.
 */
export const createGateway = ({
  apiKeyEnv,
  baseUrl,
  name,
}: GatewayAsk): Effect.Effect<string, WriteFailure, Connection> =>
  writeNode((client, call) =>
    client.createGatewayConnection(
      { apiKeyEnv, baseUrl, commandId: call.commandId, name },
      call.options,
    ),
  ).pipe(
    Effect.map(
      ({ connection, receipt }) =>
        `Added gateway ${connection.name}. Receipt ${receipt.receiptId}.`,
    ),
  );
