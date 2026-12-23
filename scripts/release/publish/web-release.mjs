import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";

import { isDirectRun } from "../../dev/environment.mjs";
import { inspectNpmTarball } from "../npm-packages.mjs";

/**
 * The web app as one file of a release (D-311). `pack` turns the built
 * standalone folder into `maia-web-<version>.tgz` and writes the archive's
 * size and SHA-256 to `maia-web.release.digest.json`. The build copies that
 * digest file into the Node package, which npm signs, so a Node that fetches
 * the archive from the release can check it. `verify` fails unless the Node
 * package holds the same digest file byte for byte and the archive on disk
 * has that size and digest.
 *
 * Every entry sits below one top folder, `package/`, as in an npm tarball,
 * because the Node's unpacker (`services/node/src/remote/update/fetch/archive.ts`)
 * takes no other path. The folder `maia-web-swap` takes (the standalone files
 * plus `maia-web.release.json`) makes up the content of that folder.
 *
 * The archive stays the same for the same folder under any umask, owner or
 * file time. Entries follow the order of their paths and carry one fixed
 * time, owner and group 0 with no names, and mode 0644, 0755 (a folder, or a
 * file with an executable bit) or 0777 (a link). The gzip header holds no time
 * and no name. The archive keeps a link as a link and never follows it. The
 * writer refuses what that unpacker refuses (a path outside `package/`, a path
 * deeper than 64 segments, a segment over 255 bytes or with a control byte, a
 * backslash or DEL, and a setuid, setgid or sticky bit), a link that points
 * outside the folder, and a link to anything but a file or a folder of the
 * archive (a missing path, another link).
 * @typedef {Readonly<{ content?: Buffer; link?: string; mode: number; path: string; type: "directory" | "file" | "symlink" }>} Entry
 */

export const RELEASE_FILE = "maia-web.release.json";
export const DIGEST_FILE = "maia-web.release.digest.json";
/** Where the Node package carries the digest file. */
export const NODE_DIGEST_PATH = `package/dist/bin/${DIGEST_FILE}`;

/** The one folder every entry of the archive sits in. */
const ROOT = "package";
/** The limits of the Node's unpacker on a path below `package/`. */
const MAX_SEGMENT_BYTES = 255;
const MAX_DEPTH = 64;
const UNSAFE_MODE_BITS = 0o7000;
/** The byte values the unpacker refuses in a segment: below space, `\`, DEL. */
const SPACE = 32;
const BACKSLASH = 92;
const DEL = 127;
/** The server a release runs, and the browser assets that `scripts/product-copy/standalone.ts` copies beside it. */
const SERVER_FILE = "apps/web/server.js";
const STATIC_FOLDER = "apps/web/.next/static";
/** The versions `maia-web-swap` accepts (`VERSION` in `apps/web/scripts/serve/units/swap.ts`). */
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+_-]*$/u;
/** The time npm gives every file it packs: 1985-10-26T08:15:00Z. */
const FIXED_TIME = 499_162_500;
const BLOCK = 512;
/** A name or a link target that does not fit its 100 bytes goes in a PAX header. */
const FIELD_BYTES = 100;
const TYPE_FLAGS = { directory: "5", file: "0", symlink: "2" };

const usage =
  "Usage: web-release.mjs pack --standalone D --version V --directory O | verify --directory O --node-tarball T --version V";

/** @param {string} left @param {string} right */
const byText = (left, right) => Number(left > right) - Number(left < right);

/** @param {Buffer} body */
const padded = (body) =>
  Buffer.concat([body, Buffer.alloc((BLOCK - (body.length % BLOCK)) % BLOCK)]);

/** @param {number} value @param {number} width */
const octal = (value, width) =>
  `${value.toString(8).padStart(width - 1, "0")}\0`;

/**
 * One 512-byte ustar header. Its fields sit at fixed offsets: name 0, mode
 * 100, owner 108, group 116, size 124, time 136, checksum 148, type 156, link
 * 157, magic 257, version 263, device numbers 329 and 337. Owner and group
 * names stay empty.
 * @param {Readonly<{ link?: string; mode: number; name: string; size: number; type: string }>} fields
 */
const header = ({ link = "", mode, name, size, type }) => {
  const block = Buffer.alloc(BLOCK);
  block.write(name, 0, FIELD_BYTES);
  block.write(octal(mode, 8), 100);
  block.write(octal(0, 8), 108);
  block.write(octal(0, 8), 116);
  block.write(octal(size, 12), 124);
  block.write(octal(FIXED_TIME, 12), 136);
  block.write(type, 156);
  block.write(link, 157, FIELD_BYTES);
  block.write("ustar", 257);
  block.write("00", 263);
  block.write(octal(0, 8), 329);
  block.write(octal(0, 8), 337);
  const checksum = block.reduce((sum, byte) => sum + byte, 8 * 0x20);
  block.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148);
  return block;
};

/**
 * One PAX record: its own length in decimal, a space, `key=value` and a line
 * feed. The length counts its own digits.
 * @param {string} key @param {string} value
 */
const paxRecord = (key, value) => {
  const body = Buffer.from(` ${key}=${value}\n`);
  const digits = String(body.length + String(body.length).length).length;
  return Buffer.concat([Buffer.from(String(body.length + digits)), body]);
};

/**
 * The PAX header for a path or link target that does not fit its 100-byte
 * ustar field, or no block when both fit.
 * @param {string} name @param {string} link
 */
const extendedBlocks = (name, link) => {
  const records = [
    { key: "path", value: name },
    { key: "linkpath", value: link },
  ]
    .filter(({ value }) => Buffer.byteLength(value) > FIELD_BYTES)
    .map(({ key, value }) => paxRecord(key, value));
  const body = Buffer.concat(records);
  return records.length === 0
    ? []
    : [
        header({
          mode: 0o644,
          name: "PaxHeader",
          size: body.length,
          type: "x",
        }),
        padded(body),
      ];
};

/**
 * The tar blocks of one entry: a PAX header first when its path or its link
 * target needs one, then the header and the padded content.
 * @param {Entry} entry
 */
const blocksOf = ({
  content = Buffer.alloc(0),
  link = "",
  mode,
  path,
  type,
}) => {
  const name = type === "directory" ? `${path}/` : path;
  return [
    ...extendedBlocks(name, link),
    header({ link, mode, name, size: content.length, type: TYPE_FLAGS[type] }),
    padded(content),
  ];
};

/**
 * A link target stays inside the folder when the target is relative and its
 * leading `..` climb no higher than the folder. The check refuses a `..` after a name
 * too, because another link in the path could make it climb out. `path` names
 * the link in the folder.
 * @param {string} path @param {string} link
 */
const assertInside = (path, link) => {
  const parts = link.split("/").filter((part) => part !== "" && part !== ".");
  const found = parts.findIndex((part) => part !== "..");
  const climbs = found === -1 ? parts.length : found;
  if (
    link.startsWith("/") ||
    parts.slice(climbs).includes("..") ||
    climbs > path.split("/").length - 1
  )
    throw new Error(`${path} is a link that leaves the folder.`);
};

/** @param {string} segment */
const safeSegment = (segment) =>
  segment !== "" &&
  segment !== "." &&
  segment !== ".." &&
  Buffer.byteLength(segment) <= MAX_SEGMENT_BYTES &&
  !Buffer.from(segment).some(
    (byte) => byte < SPACE || byte === BACKSLASH || byte === DEL,
  );

/**
 * Applies the rules of the Node's unpacker to one entry, and the link rule to
 * a symbolic link. A refusal names the path, so a folder that cannot make an
 * archive says which file stops it.
 * @param {Entry} entry
 */
const assertUnpackable = ({ link = "", mode, path, type }) => {
  const segments = path.startsWith(`${ROOT}/`)
    ? path.slice(ROOT.length + 1).split("/")
    : [];
  if (
    segments.length === 0 ||
    segments.length > MAX_DEPTH ||
    !segments.every(safeSegment)
  )
    throw new Error(
      `${path} is not a path the Node unpacker takes: below ${ROOT}/, at most ${String(MAX_DEPTH)} segments of at most ${String(MAX_SEGMENT_BYTES)} bytes, none with a control byte, a backslash or DEL.`,
    );
  if ((mode & UNSAFE_MODE_BITS) !== 0)
    throw new Error(`${path} has a setuid, setgid or sticky bit.`);
  if (type === "symlink") assertInside(segments.join("/"), link);
};

/**
 * The Node's unpacker follows no link: a link names a file or a folder the
 * archive holds itself, never another link, and nothing sits below a link. A
 * folder that breaks this fails at the build, not on every Node.
 * @param {ReadonlyArray<Entry>} entries
 */
const assertLinksResolve = (entries) => {
  const types = new Map(entries.map(({ path, type }) => [path, type]));
  entries
    .filter(({ type }) => type === "symlink")
    .forEach(({ link = "", path }) => {
      const name = path.slice(ROOT.length + 1);
      const parts = link
        .split("/")
        .filter((part) => part !== "" && part !== ".");
      const climbs = parts.filter((part) => part === "..").length;
      const target = [
        ...path.split("/").slice(0, -1 - climbs),
        ...parts.slice(climbs),
      ].join("/");
      if (types.get(target) !== "file" && types.get(target) !== "directory")
        throw new Error(
          `${name} is a link to ${link}, which is no file or folder of the archive.`,
        );
      if (entries.some((entry) => entry.path.startsWith(`${path}/`)))
        throw new Error(`${name} is a link with entries below it.`);
    });
};

/**
 * The gzip of the tar of `entries`, in the order of their paths. Every path
 * sits below `package/` within the limits of the Node's unpacker and every
 * link names a file or a folder of the archive, or the call throws before it
 * writes a byte.
 * @param {ReadonlyArray<Entry>} entries
 */
export const archiveOf = (entries) => {
  entries.forEach(assertUnpackable);
  assertLinksResolve(entries);
  return gzipSync(
    Buffer.concat([
      ...entries
        .toSorted((left, right) => byText(left.path, right.path))
        .flatMap(blocksOf),
      Buffer.alloc(2 * BLOCK),
    ]),
    { level: 9 },
  );
};

/**
 * The entries at `path` below `root`, read without following a link.
 * @param {string} root @param {string} path
 * @returns {ReadonlyArray<Entry>}
 */
const entriesAt = (root, path) => {
  const absolute = join(root, path);
  const stat = lstatSync(absolute);
  if (stat.isDirectory())
    return [
      { mode: 0o755, path, type: "directory" },
      ...readdirSync(absolute).flatMap((name) =>
        entriesAt(root, `${path}/${name}`),
      ),
    ];
  if (stat.isFile())
    return [
      {
        content: readFileSync(absolute),
        mode: (stat.mode & 0o111) === 0 ? 0o644 : 0o755,
        path,
        type: "file",
      },
    ];
  if (!stat.isSymbolicLink())
    throw new Error(`${path} is not a file, a folder or a link.`);
  return [{ link: readlinkSync(absolute), mode: 0o777, path, type: "symlink" }];
};

/**
 * One line, keys in the order given, so equal content has equal bytes.
 * @param {Readonly<Record<string, number | string>>} fields
 */
const lineOf = (fields) =>
  `{${Object.entries(fields)
    .map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`)
    .join(", ")}}\n`;

/** @param {string} version */
const assetName = (version) => `maia-web-${version}.tgz`;

/** @param {string} version @param {Buffer} archive */
const digestOf = (version, archive) =>
  lineOf({
    asset: assetName(version),
    bytes: archive.length,
    sha256: createHash("sha256").update(archive).digest("hex"),
    version,
  });

/** @param {string} version */
const requireVersion = (version) => {
  if (!VERSION.test(version))
    throw new Error(
      "--version is not a release version: letters, digits and .+_- only.",
    );
};

/** @param {string} root */
const requireStandalone = (root) => {
  /** @param {string} path */
  const stat = (path) => lstatSync(join(root, path), { throwIfNoEntry: false });
  if (!stat(SERVER_FILE)?.isFile())
    throw new Error(
      `${root} holds no ${SERVER_FILE}: build the web app first.`,
    );
  if (!stat(STATIC_FOLDER)?.isDirectory())
    throw new Error(
      `${root} holds no ${STATIC_FOLDER}: the browser assets are not copied.`,
    );
  if (stat(RELEASE_FILE) !== undefined)
    throw new Error(`${root} holds ${RELEASE_FILE}: this script writes it.`);
};

/** @param {ReadonlyArray<string>} arguments_ */
const optionsOf = (arguments_) =>
  parseArgs({
    args: [...arguments_],
    options: {
      directory: { type: "string" },
      ["node-tarball"]: { type: "string" },
      standalone: { type: "string" },
      version: { type: "string" },
    },
  }).values;

/**
 * Packs the built standalone folder into `<directory>/maia-web-<version>.tgz`
 * and writes its digest file beside it. The call writes nothing when the
 * folder holds no built web app, a link that leaves it or a path the Node
 * unpacker refuses.
 * @param {Readonly<{ args: ReadonlyArray<string> }>} options
 * @returns {string} the text of the digest file
 */
export const packWebRelease = ({ args }) => {
  const { directory, standalone, version } = optionsOf(args);
  if (!directory || !standalone || !version)
    throw new Error("Expected --standalone, --version and --directory.");
  requireVersion(version);
  const root = resolve(standalone);
  requireStandalone(root);
  const archive = archiveOf(
    [
      ...readdirSync(root).flatMap((name) => entriesAt(root, name)),
      {
        content: Buffer.from(lineOf({ version })),
        mode: 0o644,
        path: RELEASE_FILE,
        type: /** @type {const} */ ("file"),
      },
    ].map((entry) => ({ ...entry, path: `${ROOT}/${entry.path}` })),
  );
  const digest = digestOf(version, archive);
  const folder = resolve(directory);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, assetName(version)), archive);
  writeFileSync(join(folder, DIGEST_FILE), digest);
  return digest;
};

/** @param {string} path @param {string} name */
const readNamed = (path, name) => {
  try {
    return readFileSync(path);
  } catch (error) {
    throw new Error(`${name} cannot be read.`, { cause: error });
  }
};

/**
 * Fails unless the archive on disk has the size and SHA-256 its digest file
 * names, and the Node package holds that same digest file byte for byte.
 * @param {Readonly<{ args: ReadonlyArray<string> }>} options
 */
export const verifyWebRelease = ({ args }) => {
  const { directory, "node-tarball": nodeTarball, version } = optionsOf(args);
  if (!directory || !nodeTarball || !version)
    throw new Error("Expected --directory, --node-tarball and --version.");
  requireVersion(version);
  const folder = resolve(directory);
  const asset = assetName(version);
  const expected = digestOf(version, readNamed(join(folder, asset), asset));
  const written = readNamed(join(folder, DIGEST_FILE), DIGEST_FILE);
  if (written.toString("utf8") !== expected)
    throw new Error(`${asset} does not match ${DIGEST_FILE}.`);
  const carried = inspectNpmTarball(resolve(nodeTarball)).entries.find(
    ({ path }) => path === NODE_DIGEST_PATH,
  );
  if (carried?.body === undefined)
    throw new Error(`The Node package holds no dist/bin/${DIGEST_FILE}.`);
  if (carried.body.toString("utf8") !== expected)
    throw new Error(
      `The Node package carries a digest other than ${DIGEST_FILE}.`,
    );
};

if (isDirectRun(import.meta.url)) {
  try {
    const [command, ...rest] = process.argv.slice(2);
    if (command === "pack")
      process.stdout.write(packWebRelease({ args: rest }));
    else if (command === "verify") verifyWebRelease({ args: rest });
    else throw new Error(usage);
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
