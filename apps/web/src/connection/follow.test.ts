import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

const SRC = resolve(import.meta.dirname, "..");

/**
 * The reads that still follow every change of every record. The shell's
 * snapshot reads ten kinds of record, and the Node's change types for some
 * of them (usage, gateway models, results) are not yet one list the page
 * can name, so it stays open until they are.
 */
const EVERY_CHANGE_ALLOWED = new Set(["shell-data/live-shell/reads/reads.ts"]);

/** Every source file under `src`, tests left out. */
const sourcesIn = (folder: string): readonly string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return sourcesIn(path);
    return /\.tsx?$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name)
      ? [path]
      : [];
  });

describe("a live read that follows the Node's changes", () => {
  it("names the record types it shows, so a change of any other record does not read it again", () => {
    expect(
      sourcesIn(SRC)
        .map((file) => relative(SRC, file))
        .filter((file) => !EVERY_CHANGE_ALLOWED.has(file))
        .filter((file) =>
          /followChanges\(\s*\{\s*\}/u.test(
            readFileSync(join(SRC, file), "utf8"),
          ),
        )
        .map(
          (file) =>
            `src/${file} follows every change: pass followChanges the record types the read shows ({ types: [...] }).`,
        ),
    ).toStrictEqual([]);
  });
});
