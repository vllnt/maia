import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";
import { gunzipSync } from "node:zlib";

import {
  archiveOf,
  DIGEST_FILE,
  NODE_DIGEST_PATH,
  packWebRelease,
  RELEASE_FILE,
  verifyWebRelease,
} from "./web-release.mjs";

/**
 * @typedef {Readonly<{ body: Buffer; checksum: boolean; extended: ReadonlyArray<string>; gid: number; group: string; link: string; mode: number; mtime: number; owner: string; path: string; type: string; uid: number }>} TarItem
 */

const VERSION = "0.1.0-canary.9";
const ASSET = `maia-web-${VERSION}.tgz`;
const BLOCK = 512;
/** Gzip magic (31, 139), deflate (8), no flags, no time. */
const GZIP_HEADER = [31, 139, 8, 0, 0, 0, 0, 0];
const script = fileURLToPath(new URL("web-release.mjs", import.meta.url));
/** A folder name too long for a 100-byte tar name, as in a pnpm store. */
const LONG = `${"deep-folder-".repeat(10)}end`;
const PACKAGE = `node_modules/.pnpm/${LONG}/node_modules/pkg`;
const LONG_TARGET = `.pnpm/${LONG}/node_modules/pkg`;
/** The app's own link to the package, as a pnpm store has it: straight to the real folder. */
const APP_TARGET = `../../../${PACKAGE}`;
const UNPACKER_RULE = "is not a path the Node unpacker takes";
const NO_DIGEST =
  "The Node package holds no dist/bin/maia-web.release.digest.json.";

/** @template T @param {number} mask @param {() => T} action @returns {T} */
const withUmask = (mask, action) => {
  const previous = process.umask(mask);
  try {
    return action();
  } finally {
    process.umask(previous);
  }
};

/** @template T @param {(work: string) => T} action @returns {T} */
const inWorkFolder = (action) => {
  const work = mkdtempSync(join(tmpdir(), "maia-web-release-"));
  try {
    return action(work);
  } finally {
    rmSync(work, { force: true, recursive: true });
  }
};

/** @param {string} root @param {string} path @param {string} content */
const put = (root, path, content) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
};

/**
 * A small built standalone folder with what a real one has: the server, the
 * browser assets, a pnpm store with a long folder name, an executable, a
 * non-ASCII name, a link that climbs to the root of the folder and a link
 * whose target needs a PAX record.
 * @param {string} root
 */
const makeStandalone = (root) => {
  put(root, "package.json", "{}");
  put(root, "apps/web/server.js", "server");
  put(root, "apps/web/package.json", '{"name":"web"}');
  put(root, "apps/web/.next/static/chunks/main.js", "main");
  put(root, "docs/caf\u00E9.txt", "accent");
  put(root, `${PACKAGE}/index.js`, "index");
  put(root, "node_modules/.bin/tool", "#!/bin/sh\n");
  chmodSync(join(root, "node_modules/.bin/tool"), 0o755);
  mkdirSync(join(root, "apps/web/node_modules"), { recursive: true });
  symlinkSync(APP_TARGET, join(root, "apps/web/node_modules/pkg"));
  symlinkSync(LONG_TARGET, join(root, "node_modules/pkg"));
};

/** @param {string} standalone @param {string} directory @param {string} [version] */
const pack = (standalone, directory, version = VERSION) =>
  packWebRelease({
    args: [
      "--standalone",
      standalone,
      "--version",
      version,
      "--directory",
      directory,
    ],
  });

/** Packs the standard fixture into `<work>/out` and returns its digest file text. @param {string} work */
const packedFixture = (work) => {
  const standalone = join(work, "standalone");
  makeStandalone(standalone);
  return pack(standalone, join(work, "out"));
};

/** @template T @param {(work: string, digest: string) => T} action @returns {T} */
const withPacked = (action) =>
  inWorkFolder((work) => action(work, packedFixture(work)));

/** @param {string} path @param {string} [content] @param {number} [mode] */
const fileEntry = (path, content = "x", mode = 0o644) => ({
  content: Buffer.from(content),
  mode,
  path,
  type: /** @type {const} */ ("file"),
});

/** @param {string} path */
const directoryEntry = (path) => ({
  mode: 0o755,
  path,
  type: /** @type {const} */ ("directory"),
});

/**
 * Writes a Node package tarball as the build leaves it. It carries the digest
 * file text given, or none when `digest` stays out. Returns the tarball path.
 * @param {string} work @param {string} [digest]
 */
const nodeTarball = (work, digest) => {
  const path = join(work, "maiaos-node.tgz");
  writeFileSync(
    path,
    archiveOf([
      directoryEntry("package/dist"),
      directoryEntry("package/dist/bin"),
      fileEntry("package/package.json", "{}"),
      fileEntry("package/dist/bin/maia-node.mjs", "node"),
      ...(digest === undefined ? [] : [fileEntry(NODE_DIGEST_PATH, digest)]),
    ]),
  );
  return path;
};

/** @param {string} work @param {string} tarball @param {string} [version] */
const verify = (work, tarball, version = VERSION) => {
  verifyWebRelease({
    args: [
      "--directory",
      join(work, "out"),
      "--node-tarball",
      tarball,
      "--version",
      version,
    ],
  });
};

/** @param {string} path */
const sha256 = (path) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");

/**
 * The PAX records of one extended header, read one by one.
 * @param {Buffer} body @param {Map<string, string>} [found]
 * @returns {Map<string, string>}
 */
const recordsOf = (body, found = new Map()) => {
  if (body.length === 0) return found;
  const space = body.indexOf(0x20);
  const length = Number(body.toString("utf8", 0, space));
  assert.equal(body[length - 1], 10, "a record ends with a line feed");
  const record = body.toString("utf8", space + 1, length - 1);
  const equals = record.indexOf("=");
  return recordsOf(
    body.subarray(length),
    new Map([...found, [record.slice(0, equals), record.slice(equals + 1)]]),
  );
};

/** @param {Buffer} block @param {number} start @param {number} length */
const fieldOf = (block, start, length) => {
  const bytes = block.subarray(start, start + length);
  const end = bytes.indexOf(0);
  return bytes.toString("utf8", 0, end === -1 ? length : end);
};

/** @param {Buffer} block @param {number} start @param {number} length */
const numberOf = (block, start, length) =>
  Number.parseInt(fieldOf(block, start, length), 8);

/** @param {Buffer} block */
const checksumHolds = (block) =>
  numberOf(block, 148, 8) ===
  block.reduce(
    (total, byte, index) => total + (index >= 148 && index < 156 ? 0x20 : byte),
    0,
  );

/**
 * @param {Buffer} block @param {Buffer} body @param {Map<string, string>} extended
 * @returns {TarItem}
 */
const itemOf = (block, body, extended) => ({
  body,
  checksum: checksumHolds(block),
  extended: [...extended.keys()],
  gid: numberOf(block, 116, 8),
  group: fieldOf(block, 297, 32),
  link: extended.get("linkpath") ?? fieldOf(block, 157, 100),
  mode: numberOf(block, 100, 8),
  mtime: numberOf(block, 136, 12),
  owner: fieldOf(block, 265, 32),
  path: extended.get("path") ?? fieldOf(block, 0, 100),
  type: fieldOf(block, 156, 1),
  uid: numberOf(block, 108, 8),
});

/**
 * @param {Buffer} tar @param {number} offset
 * @param {{ extended: Map<string, string>; items: ReadonlyArray<TarItem> }} state
 * @returns {ReadonlyArray<TarItem>}
 */
const itemsFrom = (tar, offset, { extended, items }) => {
  const block = tar.subarray(offset, offset + BLOCK);
  if (block.every((byte) => byte === 0)) {
    assert.ok(
      tar.subarray(offset).equals(Buffer.alloc(2 * BLOCK)),
      "two empty blocks end the archive",
    );
    return items;
  }
  const size = numberOf(block, 124, 12);
  const body = tar.subarray(offset + BLOCK, offset + BLOCK + size);
  const next = offset + BLOCK + Math.ceil(size / BLOCK) * BLOCK;
  if (fieldOf(block, 156, 1) === "x")
    return itemsFrom(tar, next, { extended: recordsOf(body), items });
  return itemsFrom(tar, next, {
    extended: new Map(),
    items: [...items, itemOf(block, body, extended)],
  });
};

/**
 * Reads a tar from the format alone, as `tar -t` would, so the tests do not
 * lean on the writer they check: 512-byte headers, a checksum over the header
 * with its own field read as spaces, PAX records for what does not fit, and
 * two empty blocks at the end.
 * @param {Buffer} tar
 */
const readTar = (tar) => itemsFrom(tar, 0, { extended: new Map(), items: [] });

/** @param {string} work */
const itemsIn = (work) =>
  readTar(gunzipSync(readFileSync(join(work, "out", ASSET))));

const TYPE_LETTERS = new Map([
  ["0", "f"],
  ["2", "l"],
  ["5", "d"],
]);

/** @param {TarItem} item */
const summary = (item) =>
  `${TYPE_LETTERS.get(item.type) ?? item.type} ${item.mode.toString(8)} ${item.path}${item.link === "" ? "" : ` -> ${item.link}`}`;

const EXPECTED_LISTING = [
  "d 755 package/apps/",
  "d 755 package/apps/web/",
  "d 755 package/apps/web/.next/",
  "d 755 package/apps/web/.next/static/",
  "d 755 package/apps/web/.next/static/chunks/",
  "f 644 package/apps/web/.next/static/chunks/main.js",
  "d 755 package/apps/web/node_modules/",
  `l 777 package/apps/web/node_modules/pkg -> ${APP_TARGET}`,
  "f 644 package/apps/web/package.json",
  "f 644 package/apps/web/server.js",
  "d 755 package/docs/",
  "f 644 package/docs/caf\u00E9.txt",
  "f 644 package/maia-web.release.json",
  "d 755 package/node_modules/",
  "d 755 package/node_modules/.bin/",
  "f 755 package/node_modules/.bin/tool",
  "d 755 package/node_modules/.pnpm/",
  `d 755 package/node_modules/.pnpm/${LONG}/`,
  `d 755 package/node_modules/.pnpm/${LONG}/node_modules/`,
  `d 755 package/${PACKAGE}/`,
  `f 644 package/${PACKAGE}/index.js`,
  `l 777 package/node_modules/pkg -> ${LONG_TARGET}`,
  "f 644 package/package.json",
];

/** @param {TarItem} item */
const assertFixedFields = (item) => {
  assert.deepEqual(
    {
      checksum: item.checksum,
      gid: item.gid,
      group: item.group,
      mtime: item.mtime,
      owner: item.owner,
      uid: item.uid,
    },
    {
      checksum: true,
      gid: 0,
      group: "",
      mtime: 499_162_500,
      owner: "",
      uid: 0,
    },
    item.path,
  );
  assert.deepEqual(item.extended, [
    ...(Buffer.byteLength(item.path) > 100 ? ["path"] : []),
    ...(Buffer.byteLength(item.link) > 100 ? ["linkpath"] : []),
  ]);
};

/** @param {string} root @param {number} mask */
const standaloneUnder = (root, mask) => {
  withUmask(mask, () => {
    makeStandalone(root);
  });
};

/** @param {string} root */
const touchFiles = (root) => {
  readdirSync(root, { encoding: "utf8", recursive: true })
    .map((name) => join(root, name))
    .filter((path) => lstatSync(path).isFile())
    .forEach((path) => {
      utimesSync(path, 1_000_000_000, 1_000_000_000);
    });
};

void test("packs the same bytes again, after a touch and under another umask", () => {
  inWorkFolder((work) => {
    const first = join(work, "first");
    const second = join(work, "second");
    standaloneUnder(first, 0o022);
    standaloneUnder(second, 0o077);
    touchFiles(second);
    pack(first, join(work, "one"));
    withUmask(0o077, () => pack(second, join(work, "two")));
    [ASSET, DIGEST_FILE].forEach((name) => {
      assert.equal(
        sha256(join(work, "one", name)),
        sha256(join(work, "two", name)),
      );
    });
  });
});

void test("lists the entries in path order, with one time, owner 0 and fixed modes", () => {
  withPacked((work) => {
    const archive = readFileSync(join(work, "out", ASSET));
    assert.deepEqual(
      [...archive.subarray(0, 8)],
      GZIP_HEADER,
      "the gzip header holds no flag, name or time",
    );
    const items = readTar(gunzipSync(archive));
    assert.deepEqual(items.map(summary), EXPECTED_LISTING);
    items.forEach(assertFixedFields);
  });
});

void test("puts the release file in the archive with the version", () => {
  withPacked((work) => {
    const release = itemsIn(work).find(
      ({ path }) => path === `package/${RELEASE_FILE}`,
    );
    assert.equal(release?.body.toString("utf8"), `{"version": "${VERSION}"}\n`);
  });
});

/**
 * Unpacks the archive in `<work>/out` with tar and the first path segment
 * stripped, and returns the folder it unpacked into.
 * @param {string} work
 */
const unpackWithTar = (work) => {
  const target = join(work, "unpacked");
  mkdirSync(target);
  const archive = join(work, "out", ASSET);
  const result = spawnSync(
    "tar",
    ["-xzf", archive, "-C", target, "--strip-components=1"],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  return target;
};

/** @param {string} target @param {string} path */
const textAt = (target, path) => readFileSync(join(target, path), "utf8");

/** @param {string} target @param {string} path */
const modeAt = (target, path) => statSync(join(target, path)).mode;

void test("unpacks with the first segment stripped, links and executables included", () => {
  withPacked((work) => {
    const target = unpackWithTar(work);
    assert.equal(textAt(target, "apps/web/server.js"), "server");
    assert.equal(textAt(target, "docs/caf\u00E9.txt"), "accent");
    assert.equal(textAt(target, `${PACKAGE}/index.js`), "index");
    assert.equal(textAt(target, "apps/web/node_modules/pkg/index.js"), "index");
    assert.equal(readlinkSync(join(target, "node_modules/pkg")), LONG_TARGET);
    assert.equal(
      readlinkSync(join(target, "apps/web/node_modules/pkg")),
      APP_TARGET,
    );
    assert.notEqual(modeAt(target, "node_modules/.bin/tool") & 0o100, 0);
    assert.equal(modeAt(target, "apps/web/server.js") & 0o111, 0);
  });
});

/**
 * Builds the standard fixture, applies `damage` to it and expects the packer
 * to refuse with a message that holds every fragment and to leave no output
 * folder.
 * @param {(standalone: string) => void} damage @param {...string} fragments
 */
const refusesToPack = (damage, ...fragments) => {
  inWorkFolder((work) => {
    const standalone = join(work, "standalone");
    const out = join(work, "out");
    makeStandalone(standalone);
    damage(standalone);
    assert.throws(
      () => pack(standalone, out),
      (error) =>
        error instanceof Error &&
        fragments.every((fragment) => error.message.includes(fragment)),
    );
    assert.equal(existsSync(out), false);
  });
};

void test("refuses a folder that is not a built web app", () => {
  refusesToPack((root) => {
    rmSync(join(root, "apps/web/server.js"));
  }, "holds no apps/web/server.js");
  refusesToPack((root) => {
    rmSync(join(root, "apps/web/.next/static"), { recursive: true });
  }, "holds no apps/web/.next/static");
  refusesToPack((root) => {
    put(root, RELEASE_FILE, "{}");
  }, "holds maia-web.release.json");
});

void test("refuses a link that leaves the folder, however it is written", () => {
  [
    { link: "../../../outside", path: "node_modules/outside" },
    { link: "/etc/passwd", path: "node_modules/absolute" },
    { link: "apps/../../escape", path: "node_modules/hidden" },
    { link: "..", path: "escape" },
  ].forEach(({ link, path }) => {
    refusesToPack((root) => {
      symlinkSync(link, join(root, path));
    }, `${path} is a link that leaves the folder`);
  });
});

/** @param {string} path @param {string} link */
const linkEntry = (path, link) => ({
  link,
  mode: 0o777,
  path,
  type: /** @type {const} */ ("symlink"),
});

void test("refuses a link to anything but a file or a folder of the folder", () => {
  refusesToPack(
    (root) => {
      symlinkSync("missing", join(root, "docs/dangling"));
    },
    "docs/dangling is a link to missing",
    "which is no file or folder of the archive",
  );
  refusesToPack(
    (root) => {
      symlinkSync("../node_modules/pkg", join(root, "docs/chain"));
    },
    "docs/chain is a link to ../node_modules/pkg",
    "which is no file or folder of the archive",
  );
});

void test("writes no archive with an entry below a link, and takes links to a file and a folder", () => {
  assert.throws(
    () =>
      archiveOf([
        directoryEntry("package/real"),
        linkEntry("package/link", "real"),
        fileEntry("package/link/inside"),
      ]),
    /^Error: link is a link with entries below it\.$/u,
  );
  assert.doesNotThrow(() =>
    archiveOf([
      directoryEntry("package/real"),
      fileEntry("package/real/file"),
      linkEntry("package/to-folder", "real"),
      linkEntry("package/real/to-file", "./file"),
    ]),
  );
});

void test("refuses what is neither a file, a folder nor a link", () => {
  refusesToPack((root) => {
    const made = spawnSync("mkfifo", [join(root, "pipe")]);
    assert.equal(made.status, 0);
  }, "pipe is not a file, a folder or a link");
});

void test("refuses a path the Node unpacker would refuse, and names it", () => {
  [
    "docs/bad\u0001name",
    "docs/back\\slash",
    "docs/del\u007Fname",
    `${"d/".repeat(64)}f.txt`,
  ].forEach((path) => {
    refusesToPack((root) => {
      put(root, path, "x");
    }, `package/${path} ${UNPACKER_RULE}`);
  });
});

void test("packs the deepest path and the longest segment the Node unpacker takes", () => {
  inWorkFolder((work) => {
    const standalone = join(work, "standalone");
    const deepest = `${"d/".repeat(63)}f.txt`;
    const widest = `docs/${"n".repeat(255)}`;
    makeStandalone(standalone);
    put(standalone, deepest, "x");
    put(standalone, widest, "x");
    pack(standalone, join(work, "out"));
    const paths = new Set(itemsIn(work).map(({ path }) => path));
    assert.ok(paths.has(`package/${deepest}`));
    assert.ok(paths.has(`package/${widest}`));
  });
});

void test("stores a file with a setuid bit without it", () => {
  inWorkFolder((work) => {
    const standalone = join(work, "standalone");
    makeStandalone(standalone);
    put(standalone, "docs/setuid", "x");
    chmodSync(join(standalone, "docs/setuid"), 0o4755);
    pack(standalone, join(work, "out"));
    const item = itemsIn(work).find(
      ({ path }) => path === "package/docs/setuid",
    );
    assert.equal(item?.mode.toString(8), "755");
  });
});

const BAD_ENTRIES = [
  { entry: fileEntry("outside/file"), message: UNPACKER_RULE },
  { entry: fileEntry("package"), message: UNPACKER_RULE },
  { entry: fileEntry("package//file"), message: UNPACKER_RULE },
  { entry: fileEntry("package/a/../file"), message: UNPACKER_RULE },
  { entry: fileEntry("package/a/./file"), message: UNPACKER_RULE },
  { entry: fileEntry(`package/${"n".repeat(256)}`), message: UNPACKER_RULE },
  {
    entry: fileEntry(`package/${"\u00E9".repeat(128)}`),
    message: UNPACKER_RULE,
  },
  {
    entry: fileEntry("package/setuid", "x", 0o4755),
    message: "package/setuid has a setuid, setgid or sticky bit",
  },
  {
    entry: fileEntry("package/sticky", "x", 0o1755),
    message: "package/sticky has a setuid, setgid or sticky bit",
  },
  {
    entry: {
      link: "../../x",
      mode: 0o777,
      path: "package/a/b",
      type: /** @type {const} */ ("symlink"),
    },
    message: "a/b is a link that leaves the folder",
  },
];

void test("writes no archive for an entry the Node unpacker would refuse", () => {
  BAD_ENTRIES.forEach(({ entry, message }) => {
    assert.throws(
      () => archiveOf([entry]),
      (error) => error instanceof Error && error.message.includes(message),
      entry.path,
    );
  });
});

void test("refuses a version that is not a release version, and missing options", () => {
  inWorkFolder((work) => {
    const standalone = join(work, "standalone");
    const out = join(work, "out");
    makeStandalone(standalone);
    ["1 0", "../x", ".1"].forEach((version) => {
      assert.throws(
        () => pack(standalone, out, version),
        /not a release version/u,
      );
    });
    assert.throws(
      () => packWebRelease({ args: ["--standalone", standalone] }),
      /Expected --standalone, --version and --directory/u,
    );
    assert.equal(existsSync(out), false);
  });
});

void test("writes a digest file that matches the archive, keys in a fixed order", () => {
  inWorkFolder((work) => {
    const printed = packedFixture(work);
    const archive = readFileSync(join(work, "out", ASSET));
    const sha = createHash("sha256").update(archive).digest("hex");
    const size = String(archive.length);
    const expected = `{"asset": "${ASSET}", "bytes": ${size}, "sha256": "${sha}", "version": "${VERSION}"}\n`;
    const written = readFileSync(join(work, "out", DIGEST_FILE), "utf8");
    assert.equal(written, expected);
    assert.equal(printed, expected);
  });
});

void test("verifies an archive whose digest the Node package carries", () => {
  withPacked((work, digest) => {
    verify(work, nodeTarball(work, digest));
  });
});

void test("fails when the archive on disk is not the one the digest names", () => {
  withPacked((work, digest) => {
    const tarball = nodeTarball(work, digest);
    const archive = join(work, "out", ASSET);
    const changed = Buffer.concat([readFileSync(archive), Buffer.from([0])]);
    writeFileSync(archive, changed);
    assert.throws(
      () => {
        verify(work, tarball);
      },
      new RegExp(`${ASSET} does not match ${DIGEST_FILE}`, "u"),
    );
  });
});

void test("fails when the digest file on disk changed", () => {
  withPacked((work, digest) => {
    const tarball = nodeTarball(work, digest);
    const other = digest.replace(/[0-9a-f]{64}/u, "0".repeat(64));
    writeFileSync(join(work, "out", DIGEST_FILE), other);
    assert.throws(() => {
      verify(work, tarball);
    }, /does not match maia-web\.release\.digest\.json/u);
  });
});

void test("fails when the Node package holds no digest file", () => {
  withPacked((work) => {
    assert.throws(
      () => {
        verify(work, nodeTarball(work));
      },
      { message: NO_DIGEST },
    );
  });
});

void test("fails when the Node package carries another digest", () => {
  withPacked((work, digest) => {
    const other = digest.replace(/[0-9a-f]{64}/u, "f".repeat(64));
    assert.throws(() => {
      verify(work, nodeTarball(work, other));
    }, /The Node package carries a digest other than maia-web\.release\.digest\.json\./u);
  });
});

void test("fails when the archive of the version asked for is not there", () => {
  withPacked((work, digest) => {
    assert.throws(() => {
      verify(work, nodeTarball(work, digest), "9.9.9");
    }, /maia-web-9\.9\.9\.tgz cannot be read/u);
  });
});

/** @param {ReadonlyArray<string>} arguments_ */
const runScript = (arguments_) =>
  spawnSync(process.execPath, [script, ...arguments_], { encoding: "utf8" });

/** @param {string} work @param {string} tarball */
const verifyArguments = (work, tarball) => [
  "verify",
  "--directory",
  join(work, "out"),
  "--node-tarball",
  tarball,
  "--version",
  VERSION,
];

void test("the command line packs, prints the digest and verifies without output", () => {
  inWorkFolder((work) => {
    const standalone = join(work, "standalone");
    makeStandalone(standalone);
    const out = join(work, "out");
    const packed = runScript([
      "pack",
      "--standalone",
      standalone,
      "--version",
      VERSION,
      "--directory",
      out,
    ]);
    assert.equal(packed.status, 0, packed.stderr);
    assert.equal(packed.stdout, readFileSync(join(out, DIGEST_FILE), "utf8"));
    const carried = runScript(
      verifyArguments(work, nodeTarball(work, packed.stdout)),
    );
    assert.equal(carried.status, 0, carried.stderr);
    assert.equal(carried.stdout, "");
  });
});

void test("the command line exits 1 and names the cause on stderr", () => {
  withPacked((work) => {
    const missing = runScript(verifyArguments(work, nodeTarball(work)));
    assert.equal(missing.status, 1);
    assert.equal(missing.stderr, `${NO_DIGEST}\n`);
    const unknown = runScript(["other"]);
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /^Usage: web-release\.mjs/u);
  });
});
