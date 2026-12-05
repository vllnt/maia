import console from "node:console";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import { renderRoadmap, ROADMAP_FILE, writtenIndex } from "../lib/roadmap.mjs";

import { isDirectRun, repositoryRoot } from "./environment.mjs";

/**
 * `pnpm roadmap` prints the whole roadmap, joined from ROADMAP.md and the
 * parts under roadmap/ (scripts/lib/roadmap.mjs). `pnpm roadmap --write`
 * rewrites the contents list at the end of ROADMAP.md from the section
 * folders, after you add, rename or move a section.
 */
if (isDirectRun(import.meta.url)) {
  const [option, ...rest] = process.argv.slice(2);
  if (rest.length > 0 || (option !== undefined && option !== "--write")) {
    console.error("Usage: pnpm roadmap [--write]");
    process.exitCode = 2;
  } else if (option === "--write") {
    writeFileSync(
      join(repositoryRoot, ROADMAP_FILE),
      writtenIndex(repositoryRoot),
    );
  } else {
    process.stdout.write(renderRoadmap(repositoryRoot).text);
  }
}
