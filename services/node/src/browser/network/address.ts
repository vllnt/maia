import type { BrowserNetworkScope } from "@maiaos/protocol";

import { classifyAddress } from "../../webhooks/transport/index.js";

/**
 * True for an address a `public` browser must not reach. It shares the
 * webhook classifier, so both refuse the same loopback, private, metadata
 * and reserved targets, including an IPv4 address carried inside IPv6;
 * anything that is not an IP address is private too.
 */
export const isPrivateAddress = (address: string): boolean =>
  classifyAddress(address) !== "public";

/** Whether a browser with this network scope may connect to every one of these resolved addresses. */
export const admitsAddresses = (
  network: BrowserNetworkScope,
  addresses: readonly string[],
): boolean =>
  addresses.length > 0 &&
  (network === "private" ||
    addresses.every((address) => !isPrivateAddress(address)));
