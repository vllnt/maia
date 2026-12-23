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
  accessKeyId: ["AK", "IA", "X".repeat(16)].join(""),
  chatToken: ["xo", "xb-", "x".repeat(12)].join(""),
  codeHostToken: ["gh", "p_", "x".repeat(36)].join(""),
  registryToken: ["np", "m_", "x".repeat(36)].join(""),
};

const GUARD = new URL(
  "../../../../../scripts/hooks/staged-files/staged-guard.mjs",
  import.meta.url,
);

/** A plainly fake credential part: one character, repeated. */
const part = (length: number, fill = "x") => fill.repeat(length);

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
    const text = `token ${FAKE.codeHostToken} key ${FAKE.accessKeyId} registry ${FAKE.registryToken} chat ${FAKE.chatToken} secret ***`;
    const masked = maskCredentials(text);
    Object.values(FAKE).forEach((value) => {
      expect(masked).not.toContain(value);
    });
    expect(masked).toBe(
      `token ${CREDENTIAL_MASK} key ${CREDENTIAL_MASK} registry ${CREDENTIAL_MASK} chat ${CREDENTIAL_MASK} secret ***`,
    );
  });

  it("masks a whole private key block, and one a cut left open", () => {
    const begin = ["-----BEGIN", "RSA", "PRIVATE", "KEY-----"].join(" ");
    const end = ["-----END", "RSA", "PRIVATE", "KEY-----"].join(" ");
    const body = ["FAKE", "x".repeat(60), "FAKE", "y".repeat(60)].join("\n");
    expect(maskCredentials(`before\n${begin}\n${body}\n${end}\nafter`)).toBe(
      `before\n${CREDENTIAL_MASK}\nafter`,
    );
    expect(maskCredentials(`before\n${begin}\n${body}`)).toBe(
      `before\n${CREDENTIAL_MASK}`,
    );
    expect(maskCredentials(`${body}\n${end}\nafter`)).toBe(
      `${CREDENTIAL_MASK}\nafter`,
    );
  });

  it("masks the credential shapes a CI log prints, keeping the words around them", () => {
    const jwt = ["ey", "J", part(20), ".ey", "J", part(20), ".", part(20)].join(
      "",
    );
    const cases: readonly (readonly [string, string])[] = [
      [
        `Authorization: Bearer ${part(32)}`,
        `Authorization: ${CREDENTIAL_MASK}`,
      ],
      [
        `authorization: Basic ${part(24, "Q")}==`,
        `authorization: ${CREDENTIAL_MASK}`,
      ],
      [
        `curl -H "Authorization: token ${part(40)}"`,
        `curl -H "Authorization: ${CREDENTIAL_MASK}"`,
      ],
      [`Bearer ${part(40)} sent`, `Bearer ${CREDENTIAL_MASK} sent`],
      [`id_token=${jwt}`, `id_token=${CREDENTIAL_MASK}`],
      [`jwt ${jwt} end`, `jwt ${CREDENTIAL_MASK} end`],
      [
        "git clone https://user:" + part(20) + "@git.example.com/a/b.git",
        `git clone https://${CREDENTIAL_MASK}@git.example.com/a/b.git`,
      ],
      [["AS", "IA", part(16, "X")].join(""), CREDENTIAL_MASK],
      [
        `secret_access_key = ${part(40, "S")}`,
        `secret_access_key = ${CREDENTIAL_MASK}`,
      ],
      [`DB_PASSWORD=${part(12, "p")}`, `DB_PASSWORD=${CREDENTIAL_MASK}`],
      [
        `GET https://bucket.example.com/a?Signature=${part(64, "a")}&x=1`,
        `GET https://bucket.example.com/a?Signature=${CREDENTIAL_MASK}&x=1`,
      ],
      [
        `https://store.example.com/b?sv=2024&sig=${part(30, "Z")}`,
        `https://store.example.com/b?sv=2024&sig=${CREDENTIAL_MASK}`,
      ],
      [["gl", "pat-", part(20)].join(""), CREDENTIAL_MASK],
      [["hf", "_", part(34, "h")].join(""), CREDENTIAL_MASK],
      [["sk", "_test_", part(24)].join(""), CREDENTIAL_MASK],
      [["ya", "29.", part(30)].join(""), CREDENTIAL_MASK],
      [["py", "pi-AgEI", part(60)].join(""), CREDENTIAL_MASK],
      [`AccountKey=${part(44, "K")}==;`, `AccountKey=${CREDENTIAL_MASK};`],
    ];
    cases.forEach(([raw, masked]) => {
      expect(maskCredentials(raw)).toBe(masked);
    });
  });

  it("leaves ordinary log lines alone", () => {
    const lines = [
      "Basic setup done in 3s",
      "Cache restored from key: node-cache-linux-x64-0123abcd",
      "token expired; retrying",
      "https://example.com/path?page=2",
      "error: boom",
    ];
    lines.forEach((line) => {
      expect(maskCredentials(line)).toBe(line);
    });
  });

  it("strips terminal sequences before masking, so an escape cannot split a credential", () => {
    const [head, tail] = [
      FAKE.codeHostToken.slice(0, 10),
      FAKE.codeHostToken.slice(10),
    ];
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
