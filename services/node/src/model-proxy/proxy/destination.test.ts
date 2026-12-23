import * as NetAddress from "effect/net/NetAddress";
import { describe, expect, it } from "vitest";

import { isBlockedAddress } from "./destination.js";

const blocked = (value: string): boolean =>
  isBlockedAddress(NetAddress.ipFromStringUnsafe(value));

describe("isBlockedAddress", () => {
  it.each([
    "0.0.0.1",
    "10.1.2.3",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "192.168.1.1",
    "224.0.0.1",
    "::1",
    "fe80::1",
  ])("blocks %s", (address) => {
    expect(blocked(address)).toBe(true);
  });

  it.each(["8.8.8.8", "93.184.216.34", "2606:4700:4700::1111"])(
    "allows the public address %s",
    (address) => {
      expect(blocked(address)).toBe(false);
    },
  );

  it("counts an IPv4-mapped address as its IPv4 address", () => {
    expect(blocked("::ffff:10.0.0.1")).toBe(true);
    expect(blocked("::ffff:8.8.8.8")).toBe(false);
  });
});
