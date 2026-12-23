import { describe, expect, it } from "vitest";

import {
  CONNECTION_SCHEMA_VERSION,
  isConnectionName,
  MAX_CONNECTION_PAGE_SIZE,
  MAX_CONNECTION_SESSIONS,
  MAX_CONNECTION_USAGE_WINDOWS,
} from "./contract.js";

describe("connection request contract", () => {
  it("versions the connection schema", () => {
    expect(CONNECTION_SCHEMA_VERSION).toBe("maia.connection/v1");
  });

  it("bounds a page, the Sessions of a connection and its usage windows", () => {
    [
      MAX_CONNECTION_PAGE_SIZE,
      MAX_CONNECTION_SESSIONS,
      MAX_CONNECTION_USAGE_WINDOWS,
    ].forEach((limit) => {
      expect(Number.isInteger(limit)).toBe(true);
      expect(limit).toBeGreaterThan(0);
    });
  });

  it("names a connection with a lowercase letter, then letters, digits or hyphens, up to 63 characters", () => {
    ["a", "gateway-1", "a".repeat(63)].forEach((name) => {
      expect(isConnectionName(name)).toBe(true);
    });
    ["Gateway", "1gw", "-gw", "", "a".repeat(64), "a_b"].forEach((name) => {
      expect(isConnectionName(name)).toBe(false);
    });
  });
});
