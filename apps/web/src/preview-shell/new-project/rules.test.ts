import { describe, expect, it } from "vitest";

import {
  draftOf,
  MAX_PROJECT_PATH_CHARACTERS,
  nameOfPath,
  pathProblemOf,
} from "./rules";

describe("a New Project's folder and name", () => {
  it("names a Project after its folder", () => {
    expect(nameOfPath("/code/web")).toBe("web");
    expect(nameOfPath("/code/web/")).toBe("web");
    expect(nameOfPath("/")).toBe("");
  });

  it("says nothing for an empty field and asks for an absolute path otherwise", () => {
    expect(pathProblemOf("")).toBeUndefined();
    expect(pathProblemOf("   ")).toBeUndefined();
    expect(pathProblemOf("code/web")).toBe(
      "Enter an absolute path, starting with /.",
    );
    expect(pathProblemOf("~/code/web")).toBe(
      "Enter an absolute path, starting with /.",
    );
    expect(pathProblemOf(" /code/web ")).toBeUndefined();
  });

  it("refuses a path longer than the Node takes", () => {
    const longest = `/${"a".repeat(MAX_PROJECT_PATH_CHARACTERS - 1)}`;
    expect(pathProblemOf(longest)).toBeUndefined();
    expect(pathProblemOf(`${longest}a`)).toBe(
      "That path is longer than the Node takes.",
    );
  });

  it("sends the trimmed path and the typed name, else the folder's", () => {
    expect(draftOf(" /code/web ", "")).toStrictEqual({
      name: "web",
      path: "/code/web",
    });
    expect(draftOf("/code/web", "  Web app ")).toStrictEqual({
      name: "Web app",
      path: "/code/web",
    });
  });

  it("sends nothing while the path is empty, relative or names no folder", () => {
    expect(draftOf("", "Web")).toBeUndefined();
    expect(draftOf("code/web", "Web")).toBeUndefined();
    expect(draftOf("/", "")).toBeUndefined();
  });
});
