import { describe, expect, it } from "vitest";

import { failureIdOf, failureText, reason } from "./failures.js";

describe("failureText", () => {
  it("names the offending path when the probe gave one", () => {
    expect(failureText({ at: "/usr/bin/codex", id: "unsafeFile" })).toBe(
      "/usr/bin/codex is writable by others or owned by another user",
    );
  });

  it("says a path it needs when none validated", () => {
    expect(failureText({ id: "unplain" })).toBe(
      "A path it needs has characters a unit cannot hold",
    );
  });

  it("keeps the words of a failure that names no path", () => {
    expect(failureText({ id: "notFound" })).toBe("not found");
  });
});

describe("failureIdOf", () => {
  it("reads the closed IDs the probe prints", () => {
    expect(failureIdOf("tooManyLinks")).toBe("tooManyLinks");
  });

  it("answers unrecognized for anything else", () => {
    expect(failureIdOf("rm -rf /")).toBe("unrecognized");
    expect(failureIdOf("")).toBe("unrecognized");
  });
});

describe("reason", () => {
  it("keeps a short reason as it is", () => {
    expect(reason("not found")).toBe("not found");
  });

  it("cuts a long reason to 512 characters and marks the cut", () => {
    const cut = reason("x".repeat(600));
    expect(cut).toHaveLength(512);
    expect(cut.endsWith("…")).toBe(true);
  });
});
