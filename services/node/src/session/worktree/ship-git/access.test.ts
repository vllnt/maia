import { describe, expect, it } from "vitest";

import { TEMPLATE_PATHS } from "./access.js";

describe("TEMPLATE_PATHS", () => {
  it("names each template once", () => {
    expect(new Set(TEMPLATE_PATHS).size).toBe(TEMPLATE_PATHS.length);
  });

  it.each(TEMPLATE_PATHS)("%s stays inside the repository", (path) => {
    expect(path).toMatch(/pull_request_template\.md$/iu);
    expect(path.startsWith("/")).toBe(false);
    expect(path).not.toContain("..");
  });

  it("looks in the .github folder before the root and the docs folder", () => {
    expect(TEMPLATE_PATHS[0]).toBe(".github/pull_request_template.md");
  });
});
