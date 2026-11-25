import { describe, expect, it } from "vitest";

import { EXECUTOR_IDS, VENDOR_EXECUTOR_IDS } from "../executor/index.js";

import {
  SESSION_PERMISSION_MODES,
  SESSION_PERMISSION_TIERS,
  SESSION_SPAWN_HARNESSES,
  type SessionGrant,
  sessionGrantWithin,
} from "./policy.js";

describe("executor ids", () => {
  it("draws the spawn list on the executor names", () => {
    expect(SESSION_SPAWN_HARNESSES).toEqual([
      EXECUTOR_IDS.maiaAgent,
      EXECUTOR_IDS.pi,
    ]);
  });

  it("keys each vendor permission table by a vendor id", () => {
    expect(Object.keys(SESSION_PERMISSION_MODES).toSorted()).toEqual(
      [...VENDOR_EXECUTOR_IDS].toSorted(),
    );
  });
});

describe("permission tiers", () => {
  it("rank every mode either vendor defines exactly once", () => {
    expect(SESSION_PERMISSION_TIERS.flat().toSorted()).toEqual(
      Object.values(SESSION_PERMISSION_MODES).flat().toSorted(),
    );
  });
});

describe("a delegated child's grant", () => {
  const sandboxed: SessionGrant = { hostAuthority: false };
  const host = (permission?: SessionGrant["permission"]): SessionGrant => ({
    hostAuthority: true,
    ...(permission === undefined ? {} : { permission }),
  });

  it("is inside any parent's when the child stays in the sandbox", () => {
    expect(sessionGrantWithin(sandboxed, sandboxed)).toBe(true);
    expect(sessionGrantWithin(sandboxed, host("plan"))).toBe(true);
  });

  it("needs host authority in the parent when the child has it", () => {
    expect(sessionGrantWithin(host("plan"), sandboxed)).toBe(false);
    expect(sessionGrantWithin(host("plan"), host("bypassPermissions"))).toBe(
      true,
    );
  });

  it("is refused when its mode ranks above the parent's, across executors", () => {
    expect(sessionGrantWithin(host("never"), host("default"))).toBe(false);
    expect(sessionGrantWithin(host("on-request"), host("default"))).toBe(false);
    expect(sessionGrantWithin(host("bypassPermissions"), host("never"))).toBe(
      false,
    );
  });

  it("is allowed at the parent's tier or below, across executors", () => {
    expect(sessionGrantWithin(host("untrusted"), host("default"))).toBe(true);
    expect(sessionGrantWithin(host("default"), host("untrusted"))).toBe(true);
    expect(sessionGrantWithin(host("plan"), host("default"))).toBe(true);
    expect(sessionGrantWithin(host("never"), host("dontAsk"))).toBe(true);
  });

  it("counts an unnamed mode as the highest in the child and the lowest in the parent", () => {
    expect(sessionGrantWithin(host(), host("bypassPermissions"))).toBe(true);
    expect(sessionGrantWithin(host(), host("never"))).toBe(false);
    expect(sessionGrantWithin(host("plan"), host())).toBe(true);
    expect(sessionGrantWithin(host("default"), host())).toBe(false);
  });
});
