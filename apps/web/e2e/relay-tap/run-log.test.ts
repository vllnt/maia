import { describe, expect, it } from "vitest";

import { lineSplitter, redacted } from "./run-log.ts";

/** The lines a stream of chunks leaves in the record, redacted as the record takes them. */
const recorded = (chunks: readonly string[]) => {
  const lines: string[] = [];
  const splitter = lineSplitter((line) => {
    lines.push(redacted(line));
  });
  chunks.forEach((chunk) => {
    splitter.push(Buffer.from(chunk));
  });
  splitter.end();
  return lines;
};

describe("the run's record", () => {
  it("redacts a ticket that a chunk boundary splits", () => {
    const lines = recorded([
      "upgrade /panel/api/observations?ticket=AbC1-",
      "dEf2_gH3 refused\nnext",
    ]);
    expect(lines).toStrictEqual([
      "upgrade /panel/api/observations?ticket=<redacted> refused",
      "next",
    ]);
    expect(lines.join("\n")).not.toContain("dEf2");
  });

  it("redacts the JSON ticket and sign-in code fields, split or not", () => {
    const code = "fake0Sign1In2Code3NeverLeaks4AbCdEfGhIjK_x-Y";
    const lines = recorded([
      `{"ticket":"tk-12`,
      `34","url":"https://front/#code=${code}"}\n{"code": "${code.slice(0, 9)}`,
      `${code.slice(9)}"}\n`,
    ]);
    expect(lines).toStrictEqual([
      '{"ticket":"<redacted>","url":"https://front/#code=<redacted>"}',
      '{"code":"<redacted>"}',
    ]);
    expect(lines.join("\n")).not.toContain(code.slice(9, 20));
  });

  it("keeps a refusal's error code, so the record names the cause", () => {
    expect(
      recorded(['{"error":{"code":"saturated","saturation":"admission"}}']),
    ).toStrictEqual([
      '{"error":{"code":"saturated","saturation":"admission"}}',
    ]);
  });
});
