import { expect, it } from "vitest";

import { boundedVendorText } from "./rejection.js";

it("keeps a readable vendor sentence and its paths", () => {
  expect(
    boundedVendorText(
      "execvp of /opt/codex/bin/codex failed: No such file or directory",
    ),
  ).toBe("execvp of /opt/codex/bin/codex failed: No such file or directory");
});

it("replaces control characters, line breaks and terminal color codes with spaces", () => {
  expect(
    boundedVendorText("a\u0000b\r\nc\u001B[31md\u001B[0m\u202Ee\u0085f"),
  ).toBe("a b c d e f");
});

it("replaces secret-looking text of each shape", () => {
  const secrets = [
    "Authorization: Bearer abc.def.ghi",
    "Bearer abcdefgh",
    "api_key=sk-live-1234",
    "OPENAI_API_KEY: hunter2",
    "password=hunter2",
    "sk-test-1234",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln",
    "c".repeat(43),
    "0123456789abcdef0123456789abcdef",
  ];
  secrets.forEach((secret) => {
    const text = boundedVendorText(`failed ${secret} afterwards`);
    expect(text).toBe("failed [redacted] afterwards");
  });
});

it("cuts long text so a secret split at the input bound does not survive", () => {
  const long = `${"word ".repeat(500)}sk-${"a".repeat(40)}`;
  const text = boundedVendorText(long);
  expect(text.length).toBeLessThanOrEqual(403);
  expect(text.endsWith("...")).toBe(true);
  expect(
    boundedVendorText(`${"x ".repeat(1020)}${"k".repeat(31)}`),
  ).not.toContain("kkkk");
});
