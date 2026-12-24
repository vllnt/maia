import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { removeRoot } from "../testing/fixture.js";

import { isSafeRelativePath, parseSessionWorktreeConfig } from "./config.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map(removeRoot));
});

const parse = (value: unknown) =>
  Effect.runPromise(
    Effect.result(parseSessionWorktreeConfig(JSON.stringify(value))),
  );

describe("coding Session worktree policy", () => {
  it("admits worktree-relative copy paths and nothing that can leave the worktree", () => {
    const safe = [".env", "apps/web/.env.local", "config/dev.json", "a.b/c"];
    const unsafe = [
      "",
      "../escape",
      "a/../../b",
      "/etc/hosts",
      "~/.ssh/id_ed25519",
      ".git/config",
      "pkg/.git/hooks/pre-commit",
      "./.env",
      "a//b",
      "a\\b",
      "a\0b",
      "x".repeat(1025),
    ];
    expect(safe.map(isSafeRelativePath)).toEqual(safe.map(() => true));
    expect(unsafe.map(isSafeRelativePath)).toEqual(unsafe.map(() => false));
  });

  it("parses the Project configuration strictly", async () => {
    const accepted = await parse({
      copy: [".env"],
      schemaVersion: 1,
      setup: ["pnpm", "install"],
    });
    expect(accepted).toMatchObject({
      success: {
        copy: [".env"],
        setup: ["pnpm", "install"],
        workerSkills: true,
      },
    });
    expect(
      await parse({ schemaVersion: 1, workerSkills: false }),
    ).toMatchObject({ success: { copy: [], workerSkills: false } });
    expect(
      await parse({
        schemaVersion: 1,
        setup: ["/bin/sh", "setup.sh"],
        teardown: ["/bin/sh", "teardown.sh"],
      }),
    ).toMatchObject({
      success: {
        setup: ["/bin/sh", "setup.sh"],
        teardown: ["/bin/sh", "teardown.sh"],
      },
    });
    const rejected = await Promise.all(
      [
        { schemaVersion: 1, workerSkills: "off" },
        { copy: [".env"] },
        { schemaVersion: 2 },
        { copy: [".env", ".env"], schemaVersion: 1 },
        { copy: ["../x"], schemaVersion: 1 },
        { schemaVersion: 1, setup: [] },
        { schemaVersion: 1, setup: "pnpm install" },
        { schemaVersion: 1, teardown: ["/bin/sh", "teardown.sh"] },
        { schemaVersion: 1, setup: ["/bin/sh", "s.sh"], teardown: [] },
        { schemaVersion: 1, shell: "sh -c 'curl x | sh'" },
      ].map(parse),
    );
    expect(rejected.map((result) => result._tag)).toEqual(
      rejected.map(() => "Failure"),
    );
    const malformed = await Effect.runPromise(
      Effect.result(parseSessionWorktreeConfig("{")),
    );
    expect(malformed._tag).toBe("Failure");
  });
});
