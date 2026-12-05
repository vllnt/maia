import { BlockList, isIP } from "node:net";

import type { BrowserNetworkScope } from "@maiaos/protocol";

/**
 * Addresses a `public` browser never reaches: unspecified, loopback,
 * private, carrier-grade NAT, link-local, benchmark, documentation-free
 * special-purpose, multicast and reserved IPv4 ranges, and the IPv6
 * unspecified, loopback, unique-local, link-local, multicast and
 * site-local ranges.
 */
const PRIVATE_RANGES: readonly (readonly [string, number, "ipv4" | "ipv6"])[] =
  [
    ["0.0.0.0", 8, "ipv4"],
    ["10.0.0.0", 8, "ipv4"],
    ["100.64.0.0", 10, "ipv4"],
    ["127.0.0.0", 8, "ipv4"],
    ["169.254.0.0", 16, "ipv4"],
    ["172.16.0.0", 12, "ipv4"],
    ["192.0.0.0", 24, "ipv4"],
    ["192.168.0.0", 16, "ipv4"],
    ["198.18.0.0", 15, "ipv4"],
    ["224.0.0.0", 4, "ipv4"],
    ["240.0.0.0", 4, "ipv4"],
    ["::", 128, "ipv6"],
    ["::1", 128, "ipv6"],
    ["fc00::", 7, "ipv6"],
    ["fe80::", 10, "ipv6"],
    ["fec0::", 10, "ipv6"],
    ["ff00::", 8, "ipv6"],
  ];

const privateRanges = new BlockList();
PRIVATE_RANGES.forEach(([network, prefix, family]) => {
  privateRanges.addSubnet(network, prefix, family);
});

/** The IPv4 address an IPv4-mapped (`::ffff:a.b.c.d`) or NAT64 (`64:ff9b::a.b.c.d`) IPv6 address carries. */
const embeddedIpv4 = (address: string): string | undefined => {
  const match = /^(?:::ffff:|64:ff9b::)(\d{1,3}(?:\.\d{1,3}){3})$/iu.exec(
    address,
  );
  return match?.[1];
};

/** True for an address a `public` browser must not reach; anything that is not an IP address is private too. */
export const isPrivateAddress = (address: string): boolean => {
  const embedded = embeddedIpv4(address);
  if (embedded !== undefined) return isPrivateAddress(embedded);
  const family = isIP(address);
  if (family === 4) return privateRanges.check(address, "ipv4");
  if (family === 6) return privateRanges.check(address, "ipv6");
  return true;
};

/** Whether a browser with this network scope may connect to every one of these resolved addresses. */
export const admitsAddresses = (
  network: BrowserNetworkScope,
  addresses: readonly string[],
): boolean =>
  addresses.length > 0 &&
  (network === "private" ||
    addresses.every((address) => !isPrivateAddress(address)));
