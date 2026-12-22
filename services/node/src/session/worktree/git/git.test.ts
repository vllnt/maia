import { describe, expect, it } from "vitest";

import { parseNameStatus, parseNumstat } from "./index.js";

describe("coding Session diff parsing", () => {
  it("reads name-status and numstat output, renames and binaries included", () => {
    const names = parseNameStatus(
      ["M", "src/app.ts", "R100", "old.md", "new.md", "A", "logo.png", ""].join(
        "\0",
      ),
    );
    expect(names).toEqual([
      { path: "src/app.ts", status: "modified" },
      { path: "new.md", previousPath: "old.md", status: "renamed" },
      { path: "logo.png", status: "added" },
    ]);
    const counts = parseNumstat(
      [
        "3\t1\tsrc/app.ts",
        "0\t0\t",
        "old.md",
        "new.md",
        "-\t-\tlogo.png",
        "",
      ].join("\0"),
    );
    expect([...counts]).toEqual([
      ["src/app.ts", { deletions: 1, insertions: 3 }],
      ["new.md", { deletions: 0, insertions: 0 }],
      ["logo.png", {}],
    ]);
  });
});
