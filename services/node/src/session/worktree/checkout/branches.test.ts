import { describe, expect, it } from "vitest";

import { branchPage, parseBranchReferences } from "./branches.js";

const A = "a".repeat(40);
const B = "b".repeat(40);
const line = (...fields: readonly string[]) => fields.join("\0");
const OUTPUT = [
  line("refs/remotes/origin/main", B, "1700000000", "", "", " ", ""),
  line("refs/heads/main", A, "1700000000", "origin/main", "origin", "*", ""),
  line(
    "refs/remotes/origin/HEAD",
    B,
    "1700000000",
    "",
    "",
    " ",
    "refs/remotes/origin/main",
  ),
  line("refs/heads/Feature/Login", A, "", "", "", " ", ""),
  line("refs/heads/broken", "not-a-revision", "1", "", "", " ", ""),
  "",
].join("\n");

describe("a for-each-ref branch listing", () => {
  const branches = parseBranchReferences(OUTPUT);

  it("reads each branch in ref order, a symbolic ref and an unreadable revision skipped", () => {
    expect(branches.map(({ ref }) => ref)).toEqual([
      "refs/heads/Feature/Login",
      "refs/heads/main",
      "refs/remotes/origin/main",
    ]);
    expect(branches[1]).toEqual({
      committedAt: "2023-11-14T22:13:20.000Z",
      current: true,
      headRevision: A,
      kind: "local",
      name: "main",
      ref: "refs/heads/main",
      upstream: "origin/main",
      upstreamRemote: "origin",
    });
    expect(branches[0]).not.toHaveProperty("committedAt");
    expect(branches[2]).toMatchObject({ kind: "remote", name: "origin/main" });
  });

  it("pages after the cursor with the page's last ref as the next cursor", () => {
    const first = branchPage(branches, { limit: 2 });
    expect(first.items.map(({ name }) => name)).toEqual([
      "Feature/Login",
      "main",
    ]);
    expect(first.nextCursor).toBe("refs/heads/main");
    expect(first.items[1]).not.toHaveProperty("ref");
    expect(first.items[1]).not.toHaveProperty("upstreamRemote");
    const second = branchPage(branches, {
      afterCursor: first.nextCursor ?? "",
      limit: 2,
    });
    expect(second.items.map(({ name }) => name)).toEqual(["origin/main"]);
    expect(second).not.toHaveProperty("nextCursor");
  });

  it("filters by kind and by a case-insensitive query", () => {
    const names = (page: ReturnType<typeof branchPage>) =>
      page.items.map(({ name }) => name);
    expect(names(branchPage(branches, { kind: "remote", limit: 10 }))).toEqual([
      "origin/main",
    ]);
    expect(names(branchPage(branches, { kind: "local", limit: 10 }))).toEqual([
      "Feature/Login",
      "main",
    ]);
    expect(
      names(branchPage(branches, { kind: "all", limit: 10, query: "LOG" })),
    ).toEqual(["Feature/Login"]);
    expect(branchPage(branches, { limit: 10, query: "nothing" }).items).toEqual(
      [],
    );
  });
});
