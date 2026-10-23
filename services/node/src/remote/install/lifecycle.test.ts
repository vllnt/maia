import { describe, expect, it } from "vitest";

import { uninstallReport } from "./lifecycle.js";

const SECRET = "sk-live-SECRET";
const PLANNED = new Set([
  "/home/u/.config/systemd/user/maia-node-dev.service",
  "versions/0.0.0-0123456789ab",
  "runtime/node-0123456789ab",
]);

describe("uninstall report", () => {
  it("lists the removals the plan names and drops any other", () => {
    const stdout = [
      "removed=versions/0.0.0-0123456789ab",
      `removed=${SECRET}`,
      "removed=runtime/node-0123456789ab",
      "remaining= install.json profiles",
      "other=0",
      "",
    ].join("\n");
    expect(uninstallReport(stdout, PLANNED)).toEqual({
      remaining: ["install.json", "profiles"],
      removed: ["versions/0.0.0-0123456789ab", "runtime/node-0123456789ab"],
    });
  });

  it.each([
    ["no entry", "0", []],
    ["one entry", "1", ["1 other item"]],
    ["two entries", "2", ["2 other items"]],
  ])(
    "counts %s Maia did not leave instead of naming it",
    (_label, count, text) => {
      const report = uninstallReport(
        `remaining= install.json versions\nother=${count}\n`,
        PLANNED,
      );
      expect(report.remaining).toEqual(["install.json", "versions", ...text]);
    },
  );

  it("names no text the host printed in place of a count or an entry", () => {
    const report = uninstallReport(
      `remaining= install.json ${SECRET} backup\nother=${SECRET}\n`,
      PLANNED,
    );
    expect(report.remaining).toEqual(["install.json"]);
    expect(JSON.stringify(report)).not.toContain(SECRET);
  });

  it("reports nothing left when the host printed no leftovers", () => {
    expect(uninstallReport("", PLANNED)).toEqual({
      remaining: [],
      removed: [],
    });
  });
});
