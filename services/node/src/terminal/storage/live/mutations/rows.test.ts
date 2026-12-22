import { describe, expect, it } from "vitest";

import { preparedRestartSql } from "./restart.js";
import { validateLiveTerminalRecordedAt } from "./rows.js";

describe("validateLiveTerminalRecordedAt", () => {
  it("returns a UTC timestamp with its fraction unchanged", () => {
    expect(validateLiveTerminalRecordedAt("2026-01-01T00:00:00.123Z")).toBe(
      "2026-01-01T00:00:00.123Z",
    );
    expect(validateLiveTerminalRecordedAt("2026-01-01T00:00:00Z")).toBe(
      "2026-01-01T00:00:00Z",
    );
  });

  it.each([
    "2026-01-01",
    "2026-01-01T00:00:00+01:00",
    "2026-13-01T00:00:00.000Z",
    "",
  ])("refuses %j", (recordedAt) => {
    expect(() => validateLiveTerminalRecordedAt(recordedAt)).toThrow();
  });
});

describe("preparedRestartSql", () => {
  it("binds thirteen values and fixes the method and the first states", () => {
    expect(preparedRestartSql.match(/\?/gu)).toHaveLength(13);
    expect(preparedRestartSql).toContain("'terminal.session.restart'");
    expect(preparedRestartSql).toContain("'prepared', 'not-attempted'");
  });
});
