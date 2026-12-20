import { describe, expect, it } from "vitest";

import * as extension from "./index.js";

describe("the extension entry, `@maiaos/protocol/extension`", () => {
  it("exports the manifest schema and the folder check, and nothing else", () => {
    expect(Object.keys(extension).toSorted()).toEqual([
      "extensionFindings",
      "extensionManifestSchema",
    ]);
    expect(typeof extension.extensionFindings).toBe("function");
    expect(Object.keys(extension.extensionManifestSchema).toSorted()).toEqual([
      "parse",
      "safeParse",
    ]);
  });
});
