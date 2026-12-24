import { symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { makeRoot, removeRoot } from "../testing/fixture.js";
import {
  createCoding,
  exists,
  fixtureWith,
  releases,
  roots,
} from "../testing/worktree-fixture.js";

afterEach(async () => {
  await Promise.all(releases.splice(0).map((release) => release()));
  await Promise.all(roots.splice(0).map(removeRoot));
});

describe("coding Session worktrees", () => {
  it("refuses copies that are tracked, missing or reached through a link", async () => {
    const outside = await makeRoot();
    roots.push(outside);
    await writeFile(join(outside, "key"), "outside\n", "utf8");
    const copies = ["README.md", "secrets/absent", "secrets/key"];
    const outcomes = await Promise.all(
      copies.map(async (copy) => {
        const fixture = await fixtureWith({
          config: { copy: [copy], schemaVersion: 1 },
        });
        if (copy === "secrets/key")
          await symlink(outside, join(fixture.repository, "secrets"));
        const failure = await createCoding(fixture).then(
          () => "created",
          (error: unknown) => (error as { readonly code?: string }).code,
        );
        return [failure, await exists(join(fixture.root, ".maia-worktrees"))];
      }),
    );
    expect(outcomes).toEqual(
      copies.map(() => ["configuration_invalid", false]),
    );
  });

  it("rejects a configuration that names a path outside the worktree", async () => {
    const copies = ["../escape", "/etc/hosts", ".git/config", "a/../../b"];
    const failures = await Promise.all(
      copies.map(async (copy) => {
        const fixture = await fixtureWith({
          config: { copy: [copy], schemaVersion: 1 },
        });
        return createCoding(fixture).then(
          () => "created",
          (error: unknown) => (error as { readonly code?: string }).code,
        );
      }),
    );
    expect(failures).toEqual(copies.map(() => "configuration_invalid"));
  });
});
