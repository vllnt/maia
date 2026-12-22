import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { GOOD, link, WITH_LINKS } from "../testing/archive-entries.js";
import { tarOf } from "../testing/tar.js";

import { readArchive } from "./reader.js";

describe("readArchive", () => {
  it("keeps only paths below package/", async () => {
    const entries = await Effect.runPromise(readArchive(tarOf(GOOD)));
    expect(entries.map(({ path }) => path)).toEqual([
      "",
      "dist",
      "dist/bin.mjs",
      "package.json",
    ]);
  });

  it("gives a link its target only when the link rule is on", async () => {
    const archive = tarOf([
      ...GOOD,
      link("package/dist/up", "../package.json"),
    ]);
    const entries = await Effect.runPromise(readArchive(archive, WITH_LINKS));
    expect(entries.map(({ link: target, path }) => [path, target])).toEqual([
      ["", undefined],
      ["dist", undefined],
      ["dist/bin.mjs", undefined],
      ["package.json", undefined],
      ["dist/up", "../package.json"],
    ]);
  });
});
