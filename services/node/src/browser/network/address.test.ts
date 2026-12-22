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
      "255.255.255.255",
      "203.0.113.10",
      "2001:db8::1",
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

  it("sees an IPv4 address embedded in hex inside an IPv6 address", () => {
    [
      "64:ff9b::7f00:1",
      "64:ff9b::a00:1",
      "64:ff9b::a9fe:a9fe",
      "64:ff9b:1::a00:1",
      "64:ff9b:1::10.0.0.1",
      "::ffff:7f00:1",
      "::FFFF:A00:1",
      "::ffff:a9fe:a9fe",
      "::127.0.0.1",
      "::7f00:1",
      "::a00:1",
      "::ffff:0:7f00:1",
    ].forEach((address) => {
      expect(isPrivateAddress(address), address).toBe(true);
    });
  });

  it("names public addresses public", () => {
    [
      "8.8.8.8",
      "2606:4700:4700::1111",
      "::ffff:8.8.8.8",
      "::ffff:808:808",
    ].forEach((address) => {
      expect(isPrivateAddress(address), address).toBe(false);
    });
  });

  it("admits a public scope only when every resolved address is public", () => {
    expect(admitsAddresses("public", ["8.8.8.8"])).toBe(true);
    expect(admitsAddresses("public", ["8.8.8.8", "127.0.0.1"])).toBe(false);
    expect(admitsAddresses("public", ["8.8.8.8", "64:ff9b::7f00:1"])).toBe(
      false,
    );
    expect(admitsAddresses("public", [])).toBe(false);
    expect(admitsAddresses("private", ["127.0.0.1"])).toBe(true);
    expect(admitsAddresses("private", [])).toBe(false);
  });
});
