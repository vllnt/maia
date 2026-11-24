import type { IncomingMessage } from "node:http";

import {
  MAX_NODE_API_HEADER_BYTES,
  MAX_NODE_API_HEADER_COUNT,
} from "@maiaos/protocol";

/** A header's value when the request carries it once, else `undefined`. */
export const singleHeader = (
  request: IncomingMessage,
  name: string,
): string | undefined => {
  const values = request.headersDistinct[name];
  return values?.length === 1 ? values[0] : undefined;
};

const headerBudget = (request: IncomingMessage): number =>
  request.rawHeaders.reduce(
    (total, value) => total + Buffer.byteLength(value, "utf8"),
    0,
  );

/** The request's header count and bytes are within the Node API's limits. */
export const hasSafeHeaders = (request: IncomingMessage): boolean =>
  request.rawHeaders.length / 2 <= MAX_NODE_API_HEADER_COUNT &&
  headerBudget(request) <= MAX_NODE_API_HEADER_BYTES;
