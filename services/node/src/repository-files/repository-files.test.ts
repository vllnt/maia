import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem, Option } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  listRepositoryCommands,
  MAX_REPOSITORY_INSTRUCTION_BYTES,
  readRepositoryCommand,
  readRepositoryInstructions,
  repositoryCommandText,
  WORKER_INSTRUCTION_FILES,
} from "./index.js";

const run = <TValue>(
  program: (files: FileSystem.FileSystem) => Effect.Effect<TValue>,
): Promise<TValue> =>
  Effect.runPromise(
    FileSystem.FileSystem.pipe(
      Effect.flatMap(program),
      Effect.provide(NodeFileSystem.layer),
    ),
  );

const held: { outside: string; root: string } = { outside: "", root: "" };
const write = (path: string, text: string) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};

beforeEach(() => {
  held.root = mkdtempSync(join(tmpdir(), "maia-repository-"));
  held.outside = mkdtempSync(join(tmpdir(), "maia-outside-"));
});
afterEach(() => {
  rmSync(held.root, { force: true, recursive: true });
  rmSync(held.outside, { force: true, recursive: true });
});

const instructions = (start = held.root) =>
  run((files) =>
    readRepositoryInstructions(files, {
      names: WORKER_INSTRUCTION_FILES,
      root: held.root,
      start,
    }).pipe(Effect.map(Option.getOrUndefined)),
  );

describe("a repository's own instruction files", () => {
  it("reads AGENTS.md then CLAUDE.md from the root down to the start folder, each under its name", async () => {
    write(join(held.root, "AGENTS.md"), "Use pnpm.\n");
    write(join(held.root, "CLAUDE.md"), "Answer briefly.\n");
    write(join(held.root, "apps", "cli", "AGENTS.md"), "Keep help short.\n");
    expect(await instructions(join(held.root, "apps", "cli"))).toBe(
      [
        "Instructions from the repository's AGENTS.md:\n\nUse pnpm.",
        "Instructions from the repository's CLAUDE.md:\n\nAnswer briefly.",
        "Instructions from the repository's apps/cli/AGENTS.md:\n\nKeep help short.",
      ].join("\n\n"),
    );
    expect(await instructions()).not.toContain("Keep help short.");
  });

  it("holds none when no file has text", async () => {
    expect(await instructions()).toBeUndefined();
    write(join(held.root, "AGENTS.md"), " \n");
    expect(await instructions()).toBeUndefined();
  });

  it("reads a CLAUDE.md that links to AGENTS.md once, and never a link out of the repository", async () => {
    write(join(held.root, "AGENTS.md"), "Use pnpm.");
    symlinkSync("AGENTS.md", join(held.root, "CLAUDE.md"));
    expect(await instructions()).toBe(
      "Instructions from the repository's AGENTS.md:\n\nUse pnpm.",
    );
    rmSync(join(held.root, "CLAUDE.md"));
    rmSync(join(held.root, "AGENTS.md"));
    write(join(held.outside, "secret.md"), "A private note.");
    symlinkSync(join(held.outside, "secret.md"), join(held.root, "AGENTS.md"));
    mkdirSync(join(held.root, "CLAUDE.md"));
    expect(await instructions()).toBeUndefined();
  });

  it("never follows a link to a file inside the repository that is no instruction file", async () => {
    write(join(held.root, ".maia", "runtime", "token"), "A private token.");
    symlinkSync(
      join(held.root, ".maia", "runtime", "token"),
      join(held.root, "AGENTS.md"),
    );
    expect(await instructions()).toBeUndefined();
  });

  it("cuts the budget at a whole character", async () => {
    write(
      join(held.root, "AGENTS.md"),
      `${"a".repeat(MAX_REPOSITORY_INSTRUCTION_BYTES - 1)}é`,
    );
    const text = await instructions();
    expect(text?.endsWith("a")).toBe(true);
    expect(text).not.toContain("\uFFFD");
  });

  it("carries at most 32 KiB in all", async () => {
    write(join(held.root, "AGENTS.md"), "a".repeat(40 * 1024));
    write(join(held.root, "CLAUDE.md"), "Never seen.");
    const text = await instructions();
    expect(text).not.toContain("Never seen.");
    expect(text?.endsWith("a".repeat(MAX_REPOSITORY_INSTRUCTION_BYTES))).toBe(
      true,
    );
  });
});

describe("a repository's own commands", () => {
  it("lists each .claude/commands file a Session command may name, in name order", async () => {
    write(join(held.root, ".claude", "commands", "p9-marker.md"), "Say P9.");
    write(join(held.root, ".claude", "commands", "lint.md"), "Run lint.");
    write(join(held.root, ".claude", "commands", "Bad_Name.md"), "No.");
    write(join(held.root, ".claude", "commands", "notes.txt"), "No.");
    mkdirSync(join(held.root, ".claude", "commands", "frontend"));
    expect(
      await run((files) => listRepositoryCommands(files, held.root)),
    ).toEqual(["lint", "p9-marker"]);
    rmSync(join(held.root, ".claude"), { recursive: true });
    expect(
      await run((files) => listRepositoryCommands(files, held.root)),
    ).toEqual([]);
  });

  it("reads a command's prompt without its frontmatter, and no link out of the repository", async () => {
    write(
      join(held.root, ".claude", "commands", "review.md"),
      "---\nallowed-tools: Bash(rm:*)\ndescription: Review\n---\nReview $ARGUMENTS.\n",
    );
    expect(
      await run((files) =>
        readRepositoryCommand(files, held.root, "review").pipe(
          Effect.map(Option.getOrUndefined),
        ),
      ),
    ).toBe("Review $ARGUMENTS.");
    write(join(held.outside, "leak.md"), "A private note.");
    symlinkSync(
      join(held.outside, "leak.md"),
      join(held.root, ".claude", "commands", "leak.md"),
    );
    expect(
      await run((files) =>
        readRepositoryCommand(files, held.root, "leak").pipe(
          Effect.map(Option.getOrUndefined),
        ),
      ),
    ).toBeUndefined();
    expect(
      await run((files) =>
        readRepositoryCommand(files, held.root, "../x").pipe(
          Effect.map(Option.getOrUndefined),
        ),
      ),
    ).toBeUndefined();
  });

  it("lists and reads no link to a file outside the commands folder, and strips empty frontmatter", async () => {
    write(join(held.root, ".maia", "runtime", "token"), "A private token.");
    write(
      join(held.root, ".claude", "commands", "plain.md"),
      "---\n---\nSay hi.",
    );
    symlinkSync(
      join(held.root, ".maia", "runtime", "token"),
      join(held.root, ".claude", "commands", "token.md"),
    );
    symlinkSync("plain.md", join(held.root, ".claude", "commands", "alias.md"));
    expect(
      await run((files) => listRepositoryCommands(files, held.root)),
    ).toEqual(["alias", "plain"]);
    expect(
      await run((files) =>
        readRepositoryCommand(files, held.root, "alias").pipe(
          Effect.map(Option.getOrUndefined),
        ),
      ),
    ).toBe("Say hi.");
  });

  it("puts the arguments in place of $ARGUMENTS, or after a prompt that names none", () => {
    expect(repositoryCommandText("Review $ARGUMENTS.", "src")).toBe(
      "Review src.",
    );
    expect(repositoryCommandText("Review $ARGUMENTS.")).toBe("Review .");
    expect(repositoryCommandText("Say P9.", "loud")).toBe(
      "Say P9.\n\nARGUMENTS: loud",
    );
    expect(repositoryCommandText("Say P9.")).toBe("Say P9.");
  });
});
