import { describe, expect, it } from "vitest";

import { isPrivateAddress, isReachBind } from "./address.js";

const bind = (address: string, port = 8443) => isReachBind({ address, port });

describe("the private-network reach address policy", () => {
  it.each([
    "10.0.0.1",
    "10.255.255.255",
    "100.64.0.0",
    "100.127.255.255",
    "127.0.0.2",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.0.1",
    "192.168.255.255",
  ])("accepts the private address %s", (address) => {
    expect(bind(address)).toBe(true);
  });

  it.each([
    ["the wildcard", "0.0.0.0"],
    ["the broadcast address", "255.255.255.255"],
    ["a public address", "8.8.8.8"],
    ["a documentation address", "192.0.2.1"],
    ["the address below the shared range", "100.63.255.255"],
    ["the address above the shared range", "100.128.0.0"],
    ["the address below the 172 range", "172.15.255.255"],
    ["the address above the 172 range", "172.32.0.0"],
    ["a link-local address", "169.254.1.1"],
    ["a multicast address", "224.0.0.1"],
    ["an octet with a leading zero", "010.0.0.1"],
    ["an octet above 255", "10.0.0.256"],
    ["a short address", "10.1"],
    ["a name", "localhost"],
    ["the IPv6 wildcard", "::"],
    ["a private IPv6 address", "fd00::1"],
    ["an empty address", ""],
    ["an address with a port", "10.0.0.1:8443"],
    ["an IPv4-mapped IPv6 address", "::ffff:10.0.0.1"],
    ["a bracketed IPv6 loopback", "[::1]"],
    ["a hexadecimal address", "0x0a000001"],
    ["a single-number address", "167772161"],
    ["an address with a trailing newline", "10.0.0.1\n"],
  ])("refuses %s", (_label, address) => {
    expect(bind(address)).toBe(false);
  });

  it.each([
    ["the first unprivileged port", 1024, true],
    ["the last port", 65_535, true],
    ["port zero", 0, false],
    ["a privileged port", 1023, false],
    ["a port above the range", 65_536, false],
    ["a fractional port", 1.5, false],
    ["a negative port", -1, false],
    ["no number", Number.NaN, false],
  ])("treats %s", (_label, port, accepted) => {
    expect(bind("10.0.0.1", port)).toBe(accepted);
  });

  it("judges a peer address by range alone, with no port", () => {
    expect(
      [
        "127.0.0.1",
        "10.1.2.3",
        "100.64.0.9",
        "8.8.8.8",
        "::1",
        "::ffff:10.0.0.1",
      ].map(isPrivateAddress),
    ).toEqual([true, true, true, false, false, false]);
  });
});
