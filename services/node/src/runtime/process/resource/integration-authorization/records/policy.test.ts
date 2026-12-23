import { describe, expect, it } from "vitest";

import {
  integrationAuthorizationStoragePolicy,
  integrationLabel,
  isVendorIntegration,
  normalizeOwnerKinds,
  parseAuthorizationRevision,
  parseJson,
  parseNodeClockRecordedAtMs,
  parseOwnerKindsJson,
  PERMIT_EXPIRY_MS,
  PLAN_TTL_MS,
  plusMilliseconds,
  requireBoundedIdentifier,
  requireBoundedPath,
  requireBoundedRequestDigest,
  requireBoundedRevision,
  requireCommandInput,
  requireHexDigest,
  requireMonotonicTimestamp,
  requireVendorIntegration,
} from "./policy.js";

const recordedAt = "2026-08-17T18:00:00.000Z";
const hexDigest = "a1".repeat(32);
const textBound = (label: string, bytes: number): string =>
  `${label} must be non-empty UTF-8 text <= ${String(bytes)} bytes.`;
const invalidCharacters = (label: string): string =>
  `${label} has invalid characters.`;

describe("integration authorization policy", () => {
  it("accepts a bounded identifier and revision", () => {
    expect(requireBoundedIdentifier("command:1.a-b_c", "The value")).toBe(
      "command:1.a-b_c",
    );
    expect(requireBoundedRevision("r1.2:a-b_c", "The value")).toBe(
      "r1.2:a-b_c",
    );
    expect(requireBoundedIdentifier("x".repeat(128), "The value")).toHaveLength(
      128,
    );
    expect(requireBoundedRevision("x".repeat(128), "The value")).toHaveLength(
      128,
    );
  });

  it.each([
    { message: textBound("The value", 128), value: "" },
    { message: textBound("The value", 128), value: "x".repeat(129) },
    { message: textBound("The value", 128), value: "a\0b" },
    { message: invalidCharacters("The value"), value: "has space" },
    { message: invalidCharacters("The value"), value: "slash/inside" },
    { message: invalidCharacters("The value"), value: "-leading" },
  ])("rejects the identifier and revision $value", ({ message, value }) => {
    expect(() => requireBoundedIdentifier(value, "The value")).toThrow(message);
    expect(() => requireBoundedRevision(value, "The value")).toThrow(message);
  });

  it("accepts a canonical absolute path within the length limit", () => {
    expect(requireBoundedPath("/opt/tool", "The path")).toBe("/opt/tool");
    expect(requireBoundedPath(`/${"p".repeat(4095)}`, "The path")).toHaveLength(
      4096,
    );
  });

  it.each([
    { message: textBound("The path", 4096), value: "" },
    { message: textBound("The path", 4096), value: `/${"p".repeat(4096)}` },
    { message: textBound("The path", 4096), value: "/opt/\0tool" },
    {
      message: "The path must be an absolute canonical path.",
      value: "opt/tool",
    },
    {
      message: "The path must be normalized without dot segments.",
      value: "/opt/../tool",
    },
    {
      message: "The path must be normalized without dot segments.",
      value: "/opt//tool",
    },
  ])("rejects the path $value", ({ message, value }) => {
    expect(() => requireBoundedPath(value, "The path")).toThrow(message);
  });

  it("accepts a request digest and a lowercase SHA-256 hex digest", () => {
    expect(requireBoundedRequestDigest("digest:1.a-b_c")).toBe(
      "digest:1.a-b_c",
    );
    expect(requireHexDigest(hexDigest, "The digest")).toBe(hexDigest);
  });

  it.each([
    {
      message: textBound("The integration command request digest", 128),
      value: "",
    },
    {
      message: invalidCharacters("The integration command request digest"),
      value: "bad digest",
    },
  ])("rejects the request digest $value", ({ message, value }) => {
    expect(() => requireBoundedRequestDigest(value)).toThrow(message);
  });

  it.each([hexDigest.toUpperCase(), hexDigest.slice(1), `${hexDigest}0`])(
    "rejects the hex digest %j",
    (value) => {
      expect(() => requireHexDigest(value, "The digest")).toThrow(
        "The digest must be a lowercase SHA-256 hex digest.",
      );
    },
  );

  it("parses valid JSON and rejects the rest", () => {
    expect(parseJson('{"a":[1]}', "The text")).toEqual({ a: [1] });
    expect(() => parseJson("{", "The text")).toThrow(
      "The text is not valid JSON.",
    );
  });

  it("knows the vendor integrations and their labels", () => {
    expect(isVendorIntegration("codex")).toBe(true);
    expect(isVendorIntegration("unknown")).toBe(false);
    expect(requireVendorIntegration("codex", "storage_failed")).toBe("codex");
    expect(integrationLabel("codex")).toBe("Codex");
    expect(() =>
      requireVendorIntegration("unknown", "storage_corrupt"),
    ).toThrow("The integration authorization targets an unknown integration.");
  });

  it("sorts an allowed owner-kind set", () => {
    expect(
      normalizeOwnerKinds(["codex-session", "codex-probe"], "codex"),
    ).toEqual(["codex-probe", "codex-session"]);
  });

  it.each([
    {
      kinds: ["codex-probe", "codex-probe"],
      message: "The Codex target owner-kind allowlist contains duplicates.",
    },
    {
      kinds: [],
      message: "The Codex target owner-kind allowlist is invalid.",
    },
    {
      kinds: ["pi-session"],
      message: "The Codex target owner-kind allowlist is invalid.",
    },
  ])("rejects the owner-kind set $kinds", ({ kinds, message }) => {
    expect(() => normalizeOwnerKinds(kinds, "codex")).toThrow(message);
  });

  it("parses stored owner kinds", () => {
    expect(
      parseOwnerKindsJson('["codex-session","codex-probe"]', "codex"),
    ).toEqual(["codex-probe", "codex-session"]);
  });

  it.each([
    { json: "{", message: "The owner kinds JSON is not valid JSON." },
    {
      json: '{"a":1}',
      message: "The owner kinds JSON must decode to an array.",
    },
    {
      json: "[1]",
      message: "The owner kinds JSON array must contain strings only.",
    },
    {
      json: '[""]',
      message: "The owner kinds JSON contains an invalid entry.",
    },
    {
      json: '["pi-session"]',
      message: "The Codex target owner-kind allowlist is invalid.",
    },
  ])("rejects the stored owner kinds $json", ({ json, message }) => {
    expect(() => parseOwnerKindsJson(json, "codex")).toThrow(message);
  });

  it("checks the command identifier, request digest and timestamp", () => {
    const input = { commandId: "command-1", recordedAt, requestDigest: "r-1" };
    expect(() => {
      requireCommandInput(input);
    }).not.toThrow();
    expect(() => {
      requireCommandInput({ ...input, commandId: "bad id" });
    }).toThrow(invalidCharacters("The integration command identifier"));
    expect(() => {
      requireCommandInput({ ...input, requestDigest: "" });
    }).toThrow(textBound("The integration command request digest", 128));
    expect(() => {
      requireCommandInput({ ...input, recordedAt: "yesterday" });
    }).toThrow("The integration command timestamp must be ISO-8601.");
  });

  it("parses a node-clock timestamp and adds milliseconds to it", () => {
    expect(parseNodeClockRecordedAtMs(recordedAt, "The time")).toBe(
      Date.UTC(2026, 7, 17, 18),
    );
    expect(() => parseNodeClockRecordedAtMs("not a time", "The time")).toThrow(
      "The time must be ISO-8601.",
    );
    expect(plusMilliseconds(recordedAt, PERMIT_EXPIRY_MS)).toBe(
      "2026-08-17T18:00:15.000Z",
    );
    expect(plusMilliseconds(recordedAt, PLAN_TTL_MS)).toBe(
      "2026-08-17T18:05:00.000Z",
    );
  });

  it("refuses a lifecycle step that moves backward in time", () => {
    expect(() => {
      requireMonotonicTimestamp(2000, 2000, "The permit");
    }).not.toThrow();
    expect(() => {
      requireMonotonicTimestamp(1999, 2000, "The permit");
    }).toThrow("The permit cannot move backward in time.");
  });

  it.each([
    { expected: 1, value: "1" },
    { expected: 42, value: "42" },
  ])("parses the authorization revision $value", ({ expected, value }) => {
    expect(parseAuthorizationRevision(value)).toBe(expected);
  });

  it.each(["", "0", "01", "-1", "1.5", "9007199254740993"])(
    "rejects the authorization revision %j",
    (value) => {
      expect(() => parseAuthorizationRevision(value)).toThrow(
        "The authorization revision is invalid.",
      );
    },
  );

  it("keeps the storage limits", () => {
    expect(integrationAuthorizationStoragePolicy).toMatchObject({
      maxIdentifierBytes: 128,
      maxPlanBytes: 8192,
      maxUnsettledPermitsPerAuthorization: 16,
      maxUnsettledPermitsPerOwnerKind: 8,
      permitExpiryMs: 15_000,
      planTtlMs: 300_000,
    });
  });
});
