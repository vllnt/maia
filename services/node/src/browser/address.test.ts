import { describe, expect, it } from "vitest";

import { admitsAddresses, isPrivateAddress } from "./address.js";

describe("browser address policy", () => {
  it("names loopback, private, link-local and special addresses private", () => {
    [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "::1",
      "::",
      "fd00::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.1",
      "64:ff9b::192.168.0.1",
      "localhost",
      "not-an-address",
    ].forEach((address) => {
      expect(isPrivateAddress(address), address).toBe(true);
    });
  });

  it("names public addresses public", () => {
    [
      "203.0.113.10",
      "198.51.100.7",
      "2001:db8::1",
      "::ffff:203.0.113.10",
    ].forEach((address) => {
      expect(isPrivateAddress(address), address).toBe(false);
    });
  });

  it("admits a public scope only when every resolved address is public", () => {
    expect(admitsAddresses("public", ["203.0.113.10"])).toBe(true);
    expect(admitsAddresses("public", ["203.0.113.10", "127.0.0.1"])).toBe(
      false,
    );
    expect(admitsAddresses("public", [])).toBe(false);
    expect(admitsAddresses("private", ["127.0.0.1"])).toBe(true);
    expect(admitsAddresses("private", [])).toBe(false);
  });
});
