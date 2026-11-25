import { existsSync } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { platformLayer } from "../testing/host.js";

import { readArchive, unpackArchive } from "./archive.js";
import { paxRecord, type TarEntry, tarOf } from "./testing/tar.js";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "maia-archive-"));
});

afterEach(async () => {
  await rm(root, { force: true, recursive: true });
});

const failureOf = (
  archive: Buffer,
  limits?: Parameters<typeof unpackArchive>[2],
) =>
  Effect.runPromise(
    unpackArchive(archive, join(root, "out"), limits).pipe(
      Effect.provide(platformLayer),
      Effect.match({
        onFailure: (error) => error.message,
        onSuccess: () => "",
      }),
    ),
  );

const GOOD: readonly TarEntry[] = [
  { mode: 0o755, name: "package/", type: "5" },
  { mode: 0o755, name: "package/dist/", type: "5" },
  { data: "bundle", mode: 0o755, name: "package/dist/bin.mjs" },
  { data: "{}", name: "package/package.json" },
];

const withRecords = (count: number) =>
  tarOf([
    {
      data: [
        paxRecord("path", "package/file"),
        ...Array.from({ length: count - 1 }, (_, index) =>
          paxRecord(`key${String(index)}`, "v"),
        ),
      ].join(""),
      name: "pax",
      type: "x",
    },
    { data: "x", name: "package/other" },
  ]);

const globalHeader = (data: string) =>
  tarOf([
    { data, name: "pax_global_header", type: "g" },
    { data: "x", name: "package/file" },
  ]);

/** The limits of a caller that turns the symbolic-link rule on. */
const WITH_LINKS = {
  maximumBytes: 1024 * 1024,
  maximumEntries: 100,
  maximumLinks: 4,
} as const;

const link = (name: string, linkname: string): TarEntry => ({
  linkname,
  mode: 0o777,
  name,
  type: "2",
});

const LEAVES =
  "leaves the package or names no file or folder the archive holds";
const ASCII = "in ASCII alone";
const LOOP = "names a folder that holds it";

describe("unpackArchive", () => {
  it("writes regular files and directories below package/ with normalized modes", async () => {
    expect(await failureOf(tarOf(GOOD))).toBe("");
    expect(await readFile(join(root, "out/dist/bin.mjs"), "utf8")).toBe(
      "bundle",
    );
    const modes = await Promise.all(
      ["out/dist/bin.mjs", "out/package.json"].map(async (path) => {
        const info = await stat(join(root, path));
        return info.mode & 0o777;
      }),
    );
    expect(modes).toEqual([0o755, 0o644]);
  });

  it("names no path when the staging directory cannot be created", async () => {
    await writeFile(join(root, "out"), "a file where the directory belongs");
    const message = await failureOf(tarOf(GOOD));
    expect(message).toBe(
      "Could not unpack the release into its staging directory.",
    );
    expect(message).not.toContain(root);
  });

  it("reads a path from a pax extended header", async () => {
    const long = `package/${"deep/".repeat(30)}file.txt`;
    const archive = tarOf([
      { data: paxRecord("path", long), name: "pax", type: "x" },
      { data: "x", name: "package/short" },
    ]);
    expect(await failureOf(archive)).toBe("");
    expect(existsSync(join(root, "out", "deep/".repeat(30), "file.txt"))).toBe(
      true,
    );
  });

  it.each([
    [
      "a symbolic link",
      { linkname: "/etc/passwd", name: "package/dist/bin.mjs", type: "2" },
    ],
    [
      "a hard link",
      { linkname: "package/package.json", name: "package/copy", type: "1" },
    ],
    ["a device", { name: "package/dev", type: "3" }],
    ["a FIFO", { name: "package/pipe", type: "6" }],
    ["a parent segment", { data: "x", name: "package/../escape" }],
    ["a nested parent segment", { data: "x", name: "package/a/../../escape" }],
    ["an absolute path", { data: "x", name: "/etc/escape" }],
    ["a path outside package/", { data: "x", name: "other/file" }],
    ["a set-id mode", { data: "x", mode: 0o4755, name: "package/suid" }],
  ] satisfies readonly [string, TarEntry][])(
    "refuses %s and writes nothing",
    async (_label, entry) => {
      const message = await failureOf(tarOf([...GOOD, entry]));
      expect(message).not.toBe("");
      expect(existsSync(join(root, "out"))).toBe(false);
      expect(existsSync(join(root, "escape"))).toBe(false);
    },
  );

  it("refuses an extended header that carries a link target", async () => {
    const archive = tarOf([
      { data: paxRecord("linkpath", "/etc/passwd"), name: "pax", type: "x" },
      { data: "x", name: "package/file" },
    ]);
    expect(await failureOf(archive)).toContain("extended header");
  });

  it("refuses more entries than the limit", async () => {
    const message = await failureOf(tarOf(GOOD), {
      maximumBytes: 1024 * 1024,
      maximumEntries: 3,
    });
    expect(message).toContain("too many entries");
    expect(existsSync(join(root, "out"))).toBe(false);
  });

  it("counts the parent directories a deep file implies", async () => {
    const message = await failureOf(
      tarOf([{ data: "x", name: "package/a/b/c/d/e/f.txt" }]),
      { maximumBytes: 1024 * 1024, maximumEntries: 5 },
    );
    expect(message).toContain("too many entries");
    expect(existsSync(join(root, "out"))).toBe(false);
  });

  it("refuses a path deeper than 64 segments", async () => {
    const deep = `package/${Array.from({ length: 65 }, () => "d").join("/")}/f`;
    const archive = tarOf([
      { data: paxRecord("path", deep), name: "pax", type: "x" },
      { data: "x", name: "package/f" },
    ]);
    expect(await failureOf(archive)).toContain("outside package/");
  });

  it("counts extended headers as entries", async () => {
    const pair: readonly TarEntry[] = [
      { data: paxRecord("path", "package/a"), name: "pax", type: "x" },
      { data: "x", name: "package/a" },
    ];
    const message = await failureOf(tarOf([...pair, ...pair]), {
      maximumBytes: 1024 * 1024,
      maximumEntries: 3,
    });
    expect(message).toContain("too many entries");
  });

  it("reads extended records by their declared length", async () => {
    const hidden = paxRecord("path", "package/ok\nlinkpath=/etc/passwd");
    const message = await failureOf(
      tarOf([
        { data: hidden, name: "pax", type: "x" },
        { data: "x", name: "package/file" },
      ]),
    );
    expect(message).toContain("outside package/");
  });

  it.each([
    ["a length longer than the header", "999 path=package/a\n"],
    ["no length", "path=package/a\n"],
  ])("refuses an extended header with %s", async (_label, data) => {
    const message = await failureOf(
      tarOf([
        { data, name: "pax", type: "x" },
        { data: "x", name: "package/file" },
      ]),
    );
    expect(message).toContain("extended header");
  });

  it("accepts 64 extended records and refuses 65", async () => {
    expect(await failureOf(withRecords(64))).toBe("");
    expect(await failureOf(withRecords(65))).toContain("extended header");
  });

  it("holds a global header to the same metadata limits", async () => {
    expect(await failureOf(globalHeader(paxRecord("comment", "ok")))).toBe("");
    expect(
      await failureOf(
        globalHeader(paxRecord("comment", "x".repeat(70 * 1024))),
      ),
    ).toContain("extended header");
    expect(await failureOf(globalHeader("garbage"))).toContain(
      "extended header",
    );
  });

  it("refuses an extended header over the metadata size bound", async () => {
    const data = paxRecord("comment", "x".repeat(70 * 1024));
    const message = await failureOf(
      tarOf([
        { data, name: "pax", type: "x" },
        { data: "x", name: "package/file" },
      ]),
    );
    expect(message).toContain("extended header");
  });

  it("refuses an archive that expands past the byte limit before writing", async () => {
    const bomb = tarOf([{ data: "0".repeat(64 * 1024), name: "package/big" }]);
    expect(bomb.length).toBeLessThan(2048);
    const message = await failureOf(bomb, {
      maximumBytes: 16 * 1024,
      maximumEntries: 10,
    });
    expect(message).toContain("expands too far");
    expect(existsSync(join(root, "out"))).toBe(false);
  });

  it("refuses bytes that are not gzip and a truncated archive", async () => {
    expect(await failureOf(Buffer.from("not an archive"))).toContain("gzip");
    expect(await failureOf(gzipSync(Buffer.alloc(100)))).toContain("truncated");
  });
});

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

const REFUSED_LINKS = [
  ["an absolute target", [link("package/l", "/etc/passwd")], LEAVES],
  [
    "a target above package/",
    [{ data: "x", name: "package/x" }, link("package/l", "../x")],
    LEAVES,
  ],
  [
    "a target that climbs past package/ from a folder",
    [...GOOD, link("package/dist/l", "../../package.json")],
    LEAVES,
  ],
  [
    "a .. after a name",
    [...GOOD, link("package/l", "dist/../package.json")],
    LEAVES,
  ],
  ["a . segment", [...GOOD, link("package/l", "./package.json")], LEAVES],
  ["an empty target", [...GOOD, link("package/l", "")], LEAVES],
  ["a target of .. alone", [...GOOD, link("package/dist/l", "..")], LEAVES],
  [
    "a backslash in the target",
    [...GOOD, link("package/l", "dist\\bin.mjs")],
    LEAVES,
  ],
  [
    "a control byte in the target",
    [...GOOD, link("package/l", "dist/bin\u0001.mjs")],
    LEAVES,
  ],
  [
    "a target the archive does not hold",
    [...GOOD, link("package/l", "missing")],
    LEAVES,
  ],
  [
    "a link to a link",
    [...GOOD, link("package/a", "package.json"), link("package/b", "a")],
    LEAVES,
  ],
  [
    "a chain whose last link would end outside package/",
    [...GOOD, link("package/a", "b"), link("package/b", "../x")],
    LEAVES,
  ],
  [
    "a target through a link folder",
    [...GOOD, link("package/a", "."), link("package/b", "a/..")],
    LEAVES,
  ],
  [
    "a link path outside package/",
    [...GOOD, link("other/l", "package.json")],
    "outside package/",
  ],
  [
    "a link at the package root",
    [{ data: "x", name: "package/x" }, link("package/", "x")],
    LEAVES,
  ],
  [
    "a link repeated",
    [
      ...GOOD,
      link("package/l", "package.json"),
      link("package/l", "dist/bin.mjs"),
    ],
    "holds a path twice",
  ],
  [
    "a file below a link",
    [
      ...GOOD,
      link("package/shortcut", "dist"),
      { data: "x", name: "package/shortcut/evil" },
    ],
    "passes through a link",
  ],
  [
    "a folder below a link",
    [
      ...GOOD,
      link("package/shortcut", "dist"),
      { name: "package/shortcut/sub/", type: "5" },
    ],
    "passes through a link",
  ],
  [
    "a file below a link spelled in another case",
    [
      ...GOOD,
      link("package/shortcut", "dist"),
      { data: "x", name: "package/SHORTCUT/evil" },
    ],
    "passes through a link",
  ],
  [
    "a file below a link spelled in another Unicode form",
    [
      ...GOOD,
      link("package/café", "dist"),
      { data: "x", name: "package/café/evil" },
    ],
    ASCII,
  ],
  [
    "a path outside ASCII beside a link",
    [
      ...GOOD,
      { data: "x", name: "package/x\u03C3" },
      link("package/l", "package.json"),
    ],
    ASCII,
  ],
  [
    "a link target outside ASCII",
    [...GOOD, { data: "x", name: "package/s" }, link("package/l", "\u017F")],
    ASCII,
  ],
  [
    "a link to the folder that holds it",
    [...GOOD, link("package/dist/l", "../dist")],
    LOOP,
  ],
  [
    "a link to a folder two levels above it",
    [
      ...GOOD,
      { name: "package/dist/sub/", type: "5" },
      link("package/dist/sub/l", "../../dist"),
    ],
    LOOP,
  ],
  [
    "a link to a folder above it spelled in another case",
    [
      ...GOOD,
      { name: "package/DIST/", type: "5" },
      link("package/dist/l", "../DIST"),
    ],
    LOOP,
  ],
  [
    "a link over a file",
    [...GOOD, link("package/package.json", "dist/bin.mjs")],
    "holds a path twice",
  ],
  [
    "more links than the limit",
    [
      ...GOOD,
      ...["a", "b", "c", "d", "e"].map((name) =>
        link(`package/${name}`, "package.json"),
      ),
    ],
    "too many links",
  ],
] satisfies readonly [string, readonly TarEntry[], string][];

describe("unpackArchive with the link rule on", () => {
  it("writes the links of an archive as it names them, whatever their order", async () => {
    const archive = tarOf([
      link("package/dist/alias.mjs", "bin.mjs"),
      ...GOOD,
      link("package/shortcut", "dist"),
      link("package/dist/config.json", "../package.json"),
    ]);
    expect(await failureOf(archive, WITH_LINKS)).toBe("");
    expect(await readdir(root)).toEqual(["out"]);
    const links = await Promise.all(
      ["out/dist/alias.mjs", "out/shortcut", "out/dist/config.json"].map(
        async (path) => {
          const info = await lstat(join(root, path));
          return [info.isSymbolicLink(), await readlink(join(root, path))];
        },
      ),
    );
    expect(links).toEqual([
      [true, "bin.mjs"],
      [true, "dist"],
      [true, "../package.json"],
    ]);
    expect(await readFile(join(root, "out/shortcut/bin.mjs"), "utf8")).toBe(
      "bundle",
    );
    expect(await readFile(join(root, "out/dist/config.json"), "utf8")).toBe(
      "{}",
    );
  });

  it("takes a link target longer than the header field from an extended header", async () => {
    const target = ["a", "b", "c", "d"]
      .map((name) => name.repeat(30))
      .join("/");
    const archive = tarOf([
      { data: paxRecord("path", `package/${target}`), name: "pax", type: "x" },
      { data: "x", name: "package/file" },
      { data: paxRecord("linkpath", target), name: "pax", type: "x" },
      link("package/l", ""),
    ]);
    expect(await failureOf(archive, WITH_LINKS)).toBe("");
    expect(await readlink(join(root, "out/l"))).toBe(target);
    expect(await readFile(join(root, "out/l"), "utf8")).toBe("x");
  });

  it("gives an extended link target to the next entry only", async () => {
    const archive = tarOf([
      ...GOOD,
      { data: paxRecord("linkpath", "package.json"), name: "pax", type: "x" },
      link("package/a", ""),
      link("package/b", ""),
    ]);
    expect(await failureOf(archive, WITH_LINKS)).toContain(LEAVES);
  });

  it.each([
    ["a file", { data: "x", name: "package/file" }],
    ["a folder", { name: "package/dir/", type: "5" }],
  ] satisfies readonly [string, TarEntry][])(
    "refuses an extended link target given to %s",
    async (_label, entry) => {
      const archive = tarOf([
        { data: paxRecord("linkpath", "package.json"), name: "pax", type: "x" },
        entry,
      ]);
      expect(await failureOf(archive, WITH_LINKS)).toContain("is no link");
      expect(await failureOf(archive)).toContain("extended header");
    },
  );

  it.each(REFUSED_LINKS)(
    "refuses %s, writes nothing, and the default rule refuses the link anyway",
    async (_label, entries, message) => {
      const archive = tarOf(entries);
      expect(await failureOf(archive, WITH_LINKS)).toContain(message);
      expect(await readdir(root)).toEqual([]);
      expect(await failureOf(archive)).toContain("link, device");
      expect(await readdir(root)).toEqual([]);
    },
  );

  it.each([
    [
      "a hard link",
      { linkname: "package/package.json", name: "package/h", type: "1" },
    ],
    ["a device", { name: "package/dev", type: "3" }],
    ["a FIFO", { name: "package/pipe", type: "6" }],
  ] satisfies readonly [string, TarEntry][])(
    "refuses %s with the rule on and off",
    async (_label, entry) => {
      const archive = tarOf([...GOOD, entry]);
      expect(await failureOf(archive, WITH_LINKS)).toContain("special entry");
      expect(await failureOf(archive)).toContain("special entry");
      expect(await readdir(root)).toEqual([]);
    },
  );

  it("leaves nothing outside the destination when a hostile archive tries to plant a file", async () => {
    await writeFile(join(root, "escape"), "kept");
    const throughLink = tarOf([
      ...GOOD,
      link("package/up", "dist"),
      { data: "owned", name: "package/up/payload" },
    ]);
    const climbing = tarOf([
      ...GOOD,
      { data: "owned", name: "package/escape" },
      link("package/dist/up", "../../escape"),
    ]);
    expect(await failureOf(throughLink, WITH_LINKS)).toContain(
      "passes through a link",
    );
    expect(await failureOf(climbing, WITH_LINKS)).toContain(LEAVES);
    expect(await readdir(root)).toEqual(["escape"]);
    expect(await readFile(join(root, "escape"), "utf8")).toBe("kept");
  });

  it("refuses a path held twice and, with the rule off, keeps the last", async () => {
    const archive = tarOf([
      ...GOOD,
      { data: "second", name: "package/package.json" },
    ]);
    expect(await failureOf(archive, WITH_LINKS)).toContain(
      "holds a path twice",
    );
    expect(await readdir(root)).toEqual([]);
    expect(await failureOf(archive)).toBe("");
    expect(await readFile(join(root, "out/package.json"), "utf8")).toBe(
      "second",
    );
  });

  it("keeps unpacking a path outside ASCII with the link rule off", async () => {
    const archive = tarOf([...GOOD, { data: "x", name: "package/caf\u00E9" }]);
    expect(await failureOf(archive)).toBe("");
    expect(await readFile(join(root, "out/caf\u00E9"), "utf8")).toBe("x");
  });

  it("refuses a link whose folder resolves through a link on the disk", async () => {
    await mkdir(join(root, "elsewhere"));
    await mkdir(join(root, "out"));
    await symlink(join(root, "elsewhere"), join(root, "out/lib"));
    const archive = tarOf([
      { data: "x", name: "package/a" },
      link("package/lib/b", "../a"),
    ]);
    expect(await failureOf(archive, WITH_LINKS)).toBe(
      "An archive link would resolve through a link on the disk.",
    );
    expect(await readdir(join(root, "elsewhere"))).toEqual([]);
  });

  it("refuses a link whose target resolves through a link on the disk", async () => {
    await mkdir(join(root, "elsewhere"));
    await mkdir(join(root, "out"));
    await symlink(join(root, "elsewhere"), join(root, "out/d"));
    const archive = tarOf([
      { data: "x", name: "package/d/f" },
      link("package/l", "d/f"),
    ]);
    expect(await failureOf(archive, WITH_LINKS)).toBe(
      "An archive link would resolve through a link on the disk.",
    );
    expect(existsSync(join(root, "out/l"))).toBe(false);
  });

  it("counts links as entries", async () => {
    const archive = tarOf([...GOOD, link("package/l", "package.json")]);
    expect(
      await failureOf(archive, { ...WITH_LINKS, maximumEntries: 4 }),
    ).toContain("too many entries");
  });
});
