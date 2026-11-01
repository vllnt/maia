import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Fake `claude` and `codex` that print a version, and a home with one Claude Skill. */
export const installDetectFakes = async (root: string) => {
  const bin = join(root, "bin");
  const home = join(root, "home");
  await mkdir(bin, { mode: 0o700 });
  await mkdir(home, { mode: 0o700 });
  const skill = join(home, ".claude/skills/alpha");
  await mkdir(skill, { recursive: true });
  await writeFile(
    join(skill, "SKILL.md"),
    "---\nname: alpha\ndescription: A test Skill.\n---\nBody\n",
  );
  await Promise.all(
    ["claude", "codex"].map((name) =>
      writeFile(
        join(bin, name),
        ["#!/bin/sh", `[ "$1" = "--version" ] && echo '2.1.0'`, ""].join("\n"),
        { mode: 0o755 },
      ),
    ),
  );
  return { bin, home };
};
