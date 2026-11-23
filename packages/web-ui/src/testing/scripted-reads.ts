import {
  type HostValue,
  makeHostClient,
  makeHostReads,
} from "../host/index.js";

import { type Reply, scriptedTransport } from "./scripted-transport.js";

/**
 * The host over a scripted Node: its reads, its SDK client and its request,
 * the methods and requests the Node received, and one `"skew"` entry per
 * refusal of the protocol version. `host` is the value a `HostProvider` takes.
 */
export const scriptedReads = (
  answer: (method: string, parameters: unknown) => Reply,
) => {
  const skews: string[] = [];
  const scripted = scriptedTransport(answer);
  const { client, request } = makeHostClient(scripted.transport, () => {
    skews.push("skew");
  });
  const reads = makeHostReads(client);
  const host: HostValue = {
    client,
    identity: { label: "Local Node" },
    reads,
    references: {},
    request,
    skewed: false,
  };
  return { ...scripted, client, host, reads, request, skews };
};
