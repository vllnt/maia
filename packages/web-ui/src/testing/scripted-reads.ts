import { makeHostReads } from "../host/index.js";

import { type Reply, scriptedTransport } from "./scripted-transport.js";

/**
 * The host's reads over a scripted Node, with the methods the Node received
 * and one `"skew"` entry per refusal of the protocol version.
 */
export const scriptedReads = (
  answer: (method: string, parameters: unknown) => Reply,
) => {
  const skews: string[] = [];
  const scripted = scriptedTransport(answer);
  return {
    ...scripted,
    reads: makeHostReads(scripted.transport, () => {
      skews.push("skew");
    }),
    skews,
  };
};
