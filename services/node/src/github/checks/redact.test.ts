import { readFileSync } from "node:fs";

import { MAX_PR_CHECK_LOG_TAIL_BYTES } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import {
  cleanLogTail,
  CREDENTIAL_MASK,
  CREDENTIAL_PATTERNS,
  maskCredentials,
} from "./redact.js";

/** Fake credentials, joined at runtime from plainly fake parts. */
const FAKE = {
  aws: ["AK", "IA", "X".repeat(16)].join(""),
  github: ["gh", "p_", "x".repeat(36)].join(""),
  npm: ["np", "m_", "x".repeat(36)].join(""),
  slack: ["xo", "xb-", "x".repeat(12)].join(""),
};

const GUARD = new URL(
  "../../../../../scripts/hooks/staged-guard.mjs",
  import.meta.url,
);

describe("check log redaction", () => {
  it("masks the pre-commit guard's credential formats, the same list", () => {
    const guarded = [
      ...readFileSync(GUARD, "utf8").matchAll(/pattern: (\/.+\/)u[\s,}]*$/gmu),
    ].map(([, source]) => source);
    expect(guarded.length).toBeGreaterThan(0);
    expect(CREDENTIAL_PATTERNS.map((pattern) => `/${pattern.source}/`)).toEqual(
      guarded,
    );
  });

  it("masks each fake credential and keeps GitHub's own mask", () => {
    const text = `token ${FAKE.github} key ${FAKE.aws} npm ${FAKE.npm} slack ${FAKE.slack} secret ***`;
    const masked = maskCredentials(text);
    Object.values(FAKE).forEach((value) => {
      expect(masked).not.toContain(value);
    });
    expect(masked).toBe(
      `token ${CREDENTIAL_MASK} key ${CREDENTIAL_MASK} npm ${CREDENTIAL_MASK} slack ${CREDENTIAL_MASK} secret ***`,
    );
  });

  it("strips terminal sequences before masking, so an escape cannot split a credential", () => {
    const [head, tail] = [FAKE.github.slice(0, 10), FAKE.github.slice(10)];
    const { text } = cleanLogTail(
      `\u001B[31merror\u001B[0m ${head}\u001B[0m${tail}\n`,
    );
    expect(text).toBe(`error ${CREDENTIAL_MASK}\n`);
  });

  it("keeps the last 16 KiB and says it cut", () => {
    const { cut, text } = cleanLogTail(
      `${"a".repeat(MAX_PR_CHECK_LOG_TAIL_BYTES)}end`,
    );
    expect(cut).toBe(true);
    expect(text.endsWith("end")).toBe(true);
    expect(Buffer.byteLength(text)).toBe(MAX_PR_CHECK_LOG_TAIL_BYTES);
    expect(cleanLogTail("short").cut).toBe(false);
  });
});
