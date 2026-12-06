import { describe, expect, it } from "vitest";

import {
  addManyPreviewOf,
  draftOf,
  matchingRepositories,
  MAX_PROJECT_PATH_CHARACTERS,
  nameOfPath,
  pathProblemOf,
  withCheckouts,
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

describe("found repositories", () => {
  const found = [
    {
      name: "web",
      path: "/srv/code/web",
      remote: { host: "example.com", repository: "team/web" },
    },
    { name: "notes", path: "/srv/code/notes" },
  ];

  it("keeps the repositories whose name, path or remote holds the query, ignoring case", () => {
    expect(matchingRepositories(found, "")).toEqual(found);
    expect(
      matchingRepositories(found, "TEAM/").map(({ name }) => name),
    ).toEqual(["web"]);
    expect(
      matchingRepositories(found, "notes").map(({ name }) => name),
    ).toEqual(["notes"]);
    expect(matchingRepositories(found, "absent")).toEqual([]);
  });

  it("says what one press adds", () => {
    expect(addManyPreviewOf([])).toBe("Pick the repositories to add.");
    expect(addManyPreviewOf(["web"])).toBe("Adds web as a Project.");
    expect(addManyPreviewOf(["a", "b", "c", "d", "e"])).toBe(
      "Adds 5 Projects: a, b, c and 2 more.",
    );
  });
});

describe("a GitHub repository's checkout", () => {
  it("maps a repository to the folder whose remote it is, whatever the case, and leaves the others without one", () => {
    const listed = [
      { host: "github.com", name: "example-org/app" },
      { host: "github.com", name: "example-org/site" },
    ];
    const found = [
      {
        path: "/srv/code/app",
        remote: { host: "GitHub.com", repository: "Example-Org/App" },
      },
      { path: "/srv/code/notes" },
      {
        path: "/srv/code/site-mirror",
        remote: { host: "example.com", repository: "example-org/site" },
      },
    ];
    expect(withCheckouts(listed, found)).toEqual([
      { host: "github.com", name: "example-org/app", path: "/srv/code/app" },
      { host: "github.com", name: "example-org/site" },
    ]);
  });
});
