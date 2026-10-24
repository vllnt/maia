import { describe, expect, it } from "vitest";

import {
  namesFit,
  openPayload,
  sealPayload,
  secretAccount,
  validStoreId,
} from "./payload.js";
import type { SecretRef } from "./service.js";

const STORE = "store_test";
const REF: SecretRef = {
  id: "connection_a",
  name: "gateway_key",
  scope: "connection",
};
const VALUE = Buffer.from("contract_key_0123456789");

/** Computed from the format alone, so a change to the encoding shows up here. */
const ACCOUNT =
  "WzEsInN0b3JlX3Rlc3QiLCJjb25uZWN0aW9uIiwiY29ubmVjdGlvbl9hIiwiZ2F0ZXdheV9rZXkiXQ";
const SEALED_HEX =
  "01643bd1ae81beee23284fb84c0fd1ee3999f3c8277190541030a4200dbb856b81636f6e74726163745f6b65795f30313233343536373839";

describe("secret payload", () => {
  it("keeps the stored format that existing Keychain items use", () => {
    expect(secretAccount(STORE, REF)).toBe(ACCOUNT);
    expect(sealPayload(ACCOUNT, VALUE).toString("hex")).toBe(SEALED_HEX);
  });

  it("opens a payload for the item that sealed it", () => {
    const opened = openPayload(ACCOUNT, Buffer.from(SEALED_HEX, "hex"));
    expect(opened?.toString("utf8")).toBe("contract_key_0123456789");
  });

  it("refuses a payload moved to another item", () => {
    const other = secretAccount(STORE, { ...REF, id: "connection_b" });
    expect(openPayload(other, sealPayload(ACCOUNT, VALUE))).toBeUndefined();
  });

  it("refuses an unknown version, a short header and a value-only blob", () => {
    const sealed = sealPayload(ACCOUNT, VALUE);
    const unknownVersion = Buffer.concat([
      Buffer.from([2]),
      sealed.subarray(1),
    ]);
    expect(openPayload(ACCOUNT, unknownVersion)).toBeUndefined();
    expect(openPayload(ACCOUNT, sealed.subarray(0, 20))).toBeUndefined();
    expect(openPayload(ACCOUNT, VALUE)).toBeUndefined();
    expect(openPayload(ACCOUNT, Buffer.alloc(0))).toBeUndefined();
  });

  it("opens an empty value and keeps every byte of a binary one", () => {
    const binary = Buffer.from([0, 255, 10, 0, 1]);
    expect(openPayload(ACCOUNT, sealPayload(ACCOUNT, binary))).toEqual(binary);
    expect(openPayload(ACCOUNT, sealPayload(ACCOUNT, Buffer.alloc(0)))).toEqual(
      Buffer.alloc(0),
    );
  });

  it("bounds store identities and names by bytes", () => {
    expect(validStoreId("a".repeat(64))).toBe(true);
    expect(validStoreId("a".repeat(65))).toBe(false);
    expect(validStoreId("has space")).toBe(false);
    expect(validStoreId("")).toBe(false);
    expect(namesFit({ ...REF, name: "n".repeat(128) })).toBe(true);
    expect(namesFit({ ...REF, name: "n".repeat(129) })).toBe(false);
    expect(namesFit({ ...REF, id: "" })).toBe(false);
    expect(namesFit({ ...REF, name: "é".repeat(65) })).toBe(false);
  });
});
