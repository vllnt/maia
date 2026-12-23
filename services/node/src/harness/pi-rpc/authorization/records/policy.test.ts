import { describe, expect, it } from "vitest";

import type { PiRpcOwnerKind } from "./contract.js";
import {
  PI_RPC_PERMIT_TTL_MS,
  PI_RPC_PLAN_TTL_MS,
  plusPiRpcMilliseconds,
  requirePiRpcCommandInput,
  requirePiRpcDigest,
  requirePiRpcFilesystemIdentity,
  requirePiRpcIdentifier,
  requirePiRpcOwnerKinds,
  requirePiRpcPath,
  requirePiRpcRevision,
  requirePiRpcTimestampMs,
} from "./policy.js";

const recordedAt = "2026-08-17T18:00:00.000Z";
const digest = "a1".repeat(32);
const invalid = (label: string): string => `${label} is invalid.`;

describe("Pi RPC authorization policy", () => {
  it("accepts a bounded identifier and revision", () => {
    expect(requirePiRpcIdentifier("command:1.a-b_c", "The value")).toBe(
      "command:1.a-b_c",
    );
    expect(requirePiRpcRevision("r1.2:a-b_c", "The value")).toBe("r1.2:a-b_c");
    expect(requirePiRpcIdentifier("x".repeat(128), "The value")).toHaveLength(
      128,
    );
    expect(requirePiRpcRevision("x".repeat(128), "The value")).toHaveLength(
      128,
    );
  });

  it.each(["", "has space", "slash/inside", "x".repeat(129)])(
    "rejects the identifier and revision %j",
    (value) => {
      expect(() => requirePiRpcIdentifier(value, "The value")).toThrow(
        invalid("The value"),
      );
      expect(() => requirePiRpcRevision(value, "The value")).toThrow(
        invalid("The value"),
      );
    },
  );

  it("accepts a lowercase SHA-256 digest", () => {
    expect(requirePiRpcDigest(digest, "The digest")).toBe(digest);
  });

  it.each([digest.toUpperCase(), digest.slice(1), `${digest}0`])(
    "rejects the digest %j",
    (value) => {
      expect(() => requirePiRpcDigest(value, "The digest")).toThrow(
        invalid("The digest"),
      );
    },
  );

  it("accepts an absolute path within the length limit", () => {
    expect(requirePiRpcPath("/opt/pi", "The path")).toBe("/opt/pi");
    expect(requirePiRpcPath(`/${"p".repeat(4095)}`, "The path")).toHaveLength(
      4096,
    );
  });

  it.each(["", "opt/pi", "/opt/\0pi", `/${"p".repeat(4096)}`])(
    "rejects the path %j",
    (value) => {
      expect(() => requirePiRpcPath(value, "The path")).toThrow(
        invalid("The path"),
      );
    },
  );

  it("accepts a non-negative safe integer filesystem identity", () => {
    expect(requirePiRpcFilesystemIdentity(0, "The inode")).toBe(0);
    expect(requirePiRpcFilesystemIdentity(42, "The inode")).toBe(42);
  });

  it.each([-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])(
    "rejects the filesystem identity %j",
    (value) => {
      expect(() => requirePiRpcFilesystemIdentity(value, "The inode")).toThrow(
        invalid("The inode"),
      );
    },
  );

  it("parses a canonical timestamp", () => {
    expect(requirePiRpcTimestampMs(recordedAt, "The time")).toBe(
      Date.UTC(2026, 7, 17, 18),
    );
  });

  it.each([
    "2026-08-17",
    "2026-08-17T18:00:00Z",
    "2026-08-17T18:00:00.000+00:00",
    "not a time",
  ])("rejects the timestamp %j", (value) => {
    expect(() => requirePiRpcTimestampMs(value, "The time")).toThrow(
      invalid("The time"),
    );
  });

  it("adds milliseconds to a timestamp and keeps the TTL values", () => {
    expect(PI_RPC_PERMIT_TTL_MS).toBe(2000);
    expect(PI_RPC_PLAN_TTL_MS).toBe(300_000);
    expect(plusPiRpcMilliseconds(recordedAt, PI_RPC_PERMIT_TTL_MS)).toBe(
      "2026-08-17T18:00:02.000Z",
    );
    expect(plusPiRpcMilliseconds(recordedAt, PI_RPC_PLAN_TTL_MS)).toBe(
      "2026-08-17T18:05:00.000Z",
    );
    expect(() => plusPiRpcMilliseconds("2026-08-17", 1)).toThrow(
      invalid("The timestamp"),
    );
  });

  it.each<{ readonly kinds: readonly PiRpcOwnerKind[] }>([
    { kinds: ["pi-rpc-probe"] },
    { kinds: ["pi-rpc-probe", "pi-rpc-session"] },
  ])("accepts the owner-kind set $kinds", ({ kinds }) => {
    expect(requirePiRpcOwnerKinds(kinds)).toEqual(kinds);
  });

  it.each<{ readonly kinds: readonly PiRpcOwnerKind[] }>([
    { kinds: [] },
    { kinds: ["pi-rpc-session"] },
    { kinds: ["pi-rpc-session", "pi-rpc-probe"] },
    { kinds: ["pi-rpc-probe", "pi-rpc-probe"] },
  ])("rejects the owner-kind set $kinds", ({ kinds }) => {
    expect(() => requirePiRpcOwnerKinds(kinds)).toThrow(
      "The Pi RPC owner-kind set is invalid.",
    );
  });

  it("checks the command identifier, request digest and timestamp", () => {
    const input = { commandId: "command-1", recordedAt, requestDigest: "r-1" };
    expect(() => {
      requirePiRpcCommandInput(input);
    }).not.toThrow();
    expect(() => {
      requirePiRpcCommandInput({ ...input, commandId: "bad id" });
    }).toThrow(invalid("The Pi RPC command identifier"));
    expect(() => {
      requirePiRpcCommandInput({ ...input, requestDigest: "" });
    }).toThrow(invalid("The Pi RPC request digest"));
    expect(() => {
      requirePiRpcCommandInput({ ...input, recordedAt: "yesterday" });
    }).toThrow(invalid("The Pi RPC command timestamp"));
  });
});
