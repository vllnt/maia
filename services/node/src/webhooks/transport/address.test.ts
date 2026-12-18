import { describe, expect, it } from "vitest";

import { canonicalAddress, classifyAddress, refusalOf } from "./address.js";

describe("classifyAddress", () => {
  it.each([
    ["93.184.216.34", "public"],
    ["127.0.0.1", "loopback"],
    ["::1", "loopback"],
    ["10.1.2.3", "private"],
    ["172.16.0.1", "private"],
    ["172.32.0.1", "public"],
    ["192.168.1.1", "private"],
    ["100.64.0.1", "private"],
    ["169.254.1.1", "metadata"],
    ["169.254.170.2", "metadata"],
    ["169.254.170.23", "metadata"],
    ["::ffff:169.254.170.2", "metadata"],
    ["fec0::1", "private"],
    ["169.254.169.254", "metadata"],
    ["100.100.100.200", "metadata"],
    ["fd00:ec2::254", "metadata"],
    ["fe80::1", "metadata"],
    ["fc00::1", "private"],
    ["2606:4700:4700::1111", "public"],
    ["0.0.0.0", "reserved"],
    ["::", "reserved"],
    ["224.0.0.1", "reserved"],
    ["255.255.255.255", "reserved"],
    ["2001:db8::1", "reserved"],
    ["100::1", "reserved"],
    ["2001:2::1", "reserved"],
    ["4000::1", "reserved"],
    ["2002::1", "reserved"],
    ["64:ff9b::7f00:1", "reserved"],
    ["not an address", "reserved"],
  ])("puts %s in %s", (address, expected) => {
    expect(classifyAddress(address)).toBe(expected);
  });

  it("sees an IPv4 address inside an IPv6 literal", () => {
    expect(classifyAddress("::ffff:127.0.0.1")).toBe("loopback");
    expect(classifyAddress("::ffff:7f00:1")).toBe("loopback");
    expect(classifyAddress("::ffff:10.0.0.1")).toBe("private");
    expect(classifyAddress("::ffff:169.254.169.254")).toBe("metadata");
    expect(classifyAddress("::ffff:a9fe:a9fe")).toBe("metadata");
    expect(classifyAddress("::ffff:8.8.8.8")).toBe("public");
  });
});

describe("canonicalAddress", () => {
  it("writes each address one way, an IPv4-mapped one as its IPv4", () => {
    expect(canonicalAddress("93.184.216.34")).toBe("93.184.216.34");
    expect(canonicalAddress("::ffff:93.184.216.34")).toBe("93.184.216.34");
    expect(canonicalAddress("::ffff:5db8:d822")).toBe("93.184.216.34");
    expect(canonicalAddress("2606:4700:4700::1111")).toBe(
      "2606:4700:4700:0:0:0:0:1111",
    );
    expect(canonicalAddress("2606:4700:4700:0::01111")).toBeUndefined();
    expect(canonicalAddress("fe80::1%eth0")).toBe("fe80:0:0:0:0:0:0:1");
    expect(canonicalAddress("receiver.example")).toBeUndefined();
  });
});

describe("refusalOf", () => {
  const strict = { allowPrivate: false, secure: true };
  it("allows public addresses over HTTPS", () => {
    expect(refusalOf(["93.184.216.34"], strict)).toBeUndefined();
  });
  it("refuses private addresses unless the hook allows them", () => {
    expect(refusalOf(["10.0.0.1"], strict)).toBe("address_refused");
    expect(
      refusalOf(["10.0.0.1"], { allowPrivate: true, secure: true }),
    ).toBeUndefined();
  });
  it("refuses metadata and reserved addresses even when private is allowed", () => {
    const open = { allowPrivate: true, secure: true };
    expect(refusalOf(["169.254.169.254"], open)).toBe("address_refused");
    [
      "169.254.170.2",
      "169.254.170.23",
      "fe80::1",
      "::ffff:169.254.169.254",
    ].forEach((link) => {
      expect(refusalOf([link], open)).toBe("address_refused");
    });
    expect(refusalOf(["0.0.0.0"], open)).toBe("address_refused");
  });
  it("refuses an answer that mixes a refused address with a public one", () => {
    expect(refusalOf(["93.184.216.34", "10.0.0.1"], strict)).toBe(
      "address_refused",
    );
  });
  it("refuses the Node's loopback unless the hook allows private addresses", () => {
    ["127.0.0.1", "127.8.9.10", "::1", "::ffff:127.0.0.1"].forEach(
      (address) => {
        expect(refusalOf([address], strict)).toBe("address_refused");
        expect(
          refusalOf([address], { allowPrivate: true, secure: true }),
        ).toBeUndefined();
      },
    );
  });
  it("counts a public address of the Node's own interfaces as private", () => {
    const own = new Set(["93.184.216.34"]);
    expect(refusalOf(["93.184.216.34"], { ...strict, own })).toBe(
      "address_refused",
    );
    expect(refusalOf(["::ffff:93.184.216.34"], { ...strict, own })).toBe(
      "address_refused",
    );
    expect(
      refusalOf(["93.184.216.34"], { allowPrivate: true, own, secure: true }),
    ).toBeUndefined();
  });
  it("sends plain HTTP to no own interface address but loopback", () => {
    const own = new Set(["93.184.216.34", "10.0.0.7"]);
    const plain = { allowPrivate: true, own, secure: false };
    expect(refusalOf(["93.184.216.34"], plain)).toBe("insecure_destination");
    expect(refusalOf(["10.0.0.7"], plain)).toBe("insecure_destination");
    expect(refusalOf(["127.0.0.1"], plain)).toBeUndefined();
  });
  it("keeps an own link-local, metadata or reserved address refused when the hook allows private addresses", () => {
    const own = new Set(["fe80:0:0:0:0:0:0:1", "169.254.10.20", "0.0.0.0"]);
    const open = { allowPrivate: true, own, secure: true };
    ["fe80::1", "169.254.10.20", "0.0.0.0"].forEach((address) => {
      expect(refusalOf([address], open)).toBe("address_refused");
    });
  });
  it("refuses an empty answer", () => {
    expect(refusalOf([], strict)).toBe("address_refused");
  });
  it("allows plain HTTP only to loopback", () => {
    const plain = { allowPrivate: true, secure: false };
    expect(refusalOf(["127.0.0.1"], plain)).toBeUndefined();
    expect(refusalOf(["93.184.216.34"], plain)).toBe("insecure_destination");
    expect(refusalOf(["10.0.0.1"], plain)).toBe("insecure_destination");
  });
});
