import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { commandTree } from "../command-tree/index.js";

const PACKAGE_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const GUIDANCE_ROOT = fileURLToPath(new URL("../../guidance", import.meta.url));
const FIXTURE_ROOT = fileURLToPath(
  new URL("../../../../scripts/fixtures/maia-core-skills", import.meta.url),
);
const CLI_BIN_PATH = fileURLToPath(
  new URL("../../dist/bin/maia.mjs", import.meta.url),
);
const PACKAGE_MANIFEST_PATH = fileURLToPath(
  new URL("../../package.json", import.meta.url),
);
const CLI_METAFILE_PATH = fileURLToPath(
  new URL("../../dist/bin/maia.meta.json", import.meta.url),
);

const SKILL_COPIES = [
  {
    bundle: "maia-cli",
    digest: "2e72e2251028b7197dce55585e42e93dc0702823e8abab6e20ce25eecdc9a6db",
  },
  {
    bundle: "maia-orchestration",
    digest: "6200bd91cc07c7aacf501f54d27e92a4fa91d25b4db24aba851a499866d07877",
  },
] as const;
const MAX_SKILL_BYTES = 64 * 1024;
const MAX_GUIDANCE_BYTES = 256 * 1024;
// Reviewed for S4c: the coordinator MCP server bundles Effect's MCP, RPC and
// HTTP modules (about 65 KB packed), loaded when `maia mcp` runs, not at startup.
// Reviewed again for EF2 (D-068): the CLI runs as Effect programs, which grows
// the package by 23,784 packed bytes over the S4c review (see below).
// Reviewed for S18 (D-074): after S24 and S19, the Session credential
// connection, Project guard commands and `session create --role` take the
// package 216 bytes past the 5% trigger; this review approves 6,000 bytes.
// Reviewed for S11 (D-078): session discovery, adoption and an importer add
// 8,864 packed bytes (346,682 to 355,546), approved here. Reviewed for S12b
// (D-077): `maia session attach`, the SDK attach stream and reducer and the
// Session stream schemas add 8,650 packed bytes after S11, approved here.
// Reviewed for S14 (D-080): `maia node add|list|remove`, the --node SSH
// bridge and its remote sign-in add 18,338 packed bytes after S12b; this
// review approves 16,000 more. Reviewed for S44 (D-083): Session tasks,
// whole-Node lists, `session start --wait` and the SDK's Session creation and
// error classification add 7,669 packed bytes after D-082; this review
// approves 8,000 more. Reviewed for S45 (D-084): `maia setup`,
// `maia connection detect` and their schemas add 5,080 packed bytes after
// D-083; this review approves 5,000 more. Reviewed for S1 and S4b (D-086):
// the approvals family, the SDK approval binding and the coordinator mark add
// 5,970 packed bytes after D-084; this review approves 6,000 more. Reviewed
// for the CLI command tree (D-103): its fragments, help and grammar ship as
// modules and in the standalone, adding 12,219 packed bytes after the gateway
// hint; this review approves 12,500 more. Reviewed for M0 (D-102): the
// coordinator tools and the receipt-list filter derived from the feature
// registry bring every feature descriptor into the bundle, 4,152 packed bytes
// after the command tree; this review approves 4,200 more. Reviewed for the
// scope-first command tree (D-106): fragments beside their features, leaf
// runners and formatters, two-phase leaves, doctor, completion and
// suggestions add 16,080 packed bytes after the creation receipts; this review approves 16,200
// more. Reviewed for references, folder defaults and Session titles (D-107):
// the reference scope, typed call, rename leaf and list tables add 14,375
// packed bytes over the scope-first tree's 434,246; this review approves
// 14,400 more.
const APPROVED_PACKED_BYTES =
  302_159 +
  23_784 +
  6000 +
  8864 +
  8650 +
  16_000 +
  8000 +
  5000 +
  6000 +
  12_500 +
  4200 +
  16_200 +
  14_400;
const APPROVED_ENTRY_COUNT = 71;
// S16 port leases add eight packed entries and 2,916 standalone bytes; S20
// emergency holds add six entries and 2,228 standalone bytes; S24 gateway
// login adds two entries (login/gateway); the S19 Run ledger adds twelve
// entries; S18 Project guards add eight (client, commands, input, output);
// S5 coding Sessions add six.
// S11 discovery adds ten entries (import/*); S14 remote Nodes add twelve
// (remote-node client, commands, connector, index, reachability and text).
// S44 adds six (session create-tasks, task-file and output/tasks); S45
// adds two (connection/system).
const SLICE_ENTRY_DELTA = 162;
// R0a source organization: the scope entry files (index.js and index.d.ts)
// that cross-scope imports load add 60 entries and 784 standalone bytes; the
// S18 project-guard scope and its output entry add four.
const SCOPE_ENTRY_DELTA = 64;
const OMITTED_BUILD_ENTRY_COUNT = 2;
// S12b: `maia session attach`, its renderer and attach client.
const S12B_ENTRY_DELTA = 6;
// S4b: the approval scope (client, commands, index, output format and index),
// each a module and its declaration.
const S4B_ENTRY_DELTA = 10;
// D-090: the Session and turn failure lines, a module and its declaration.
const FAILURE_ENTRY_DELTA = 2;
// D-103: the command tree (index, tree, grammar, help) and its feature
// fragments (index, row and ten features) add sixteen modules with their
// declarations; the old help registry's two go.
const COMMAND_TREE_ENTRY_DELTA = 30;
// D-106: fragments move beside their features (a tree scope each), the
// approval, interaction and turn scopes move under session, relocation moves
// to a new execution scope, and leaf formatters, two-phase leaves, doctor,
// completion, suggestions and the on-demand environment reader add modules:
// twenty-one more modules, each with its declaration.
const SCOPE_FIRST_TREE_ENTRY_DELTA = 42;
// D-107: the reference scope (index, commands, resolver, tree and its index),
// the typed call client, session rename and the command tree's placeholder
// patterns: eight modules, each with its declaration.
const REFERENCE_ENTRY_DELTA = 16;
// EF2: the process runtime and its deferred Stdio reader (bootstrap/process,
// bootstrap/stdio), the deferred CLI services (cli/services), the JSON
// decoder and its deferred Schema half (command-line/json,
// command-line/json-decoder) and the deferred stdin fold
// (command-line/input/stdin-stream) add twelve entries, a module and a
// declaration each.
const EFFECT_ENTRY_DELTA = 12;
// R0a protocol migration (SO6d): Effect-free scope entries and private Effect
// Schema entries add 380 packed, 384 unpacked and 384 standalone bytes.
// Deleting unused exports removes 710 packed and 4,678 unpacked bytes. The
// bundled program shrinks by 228 bytes, but esbuild renames its identifiers
// and the compressed standalone grows by 60 bytes. TypeScript 7 declaration
// emit and the `@typescript/native` manifest line add 11 packed and 145
// unpacked bytes; the standalone executable keeps its size. The shared test
// environment preload in the manifest's test script adds 48 unpacked bytes.
// Effect 4.0.0 (D-065): its MCP, RPC and HTTP modules grow the bundled program
// by 78,555 bytes and drop msgpackr, so the compressed standalone grows by
// 19,360 bytes. Its notices and SBOM shrink by 18,816 bytes, so the package
// grows by 10,515 packed and 526 unpacked bytes.
// EF2 (D-068): commands run as Effect programs on one process runtime. Effect's
// Node child-process spawner, file system, path, crypto and stdio services,
// Config and the SDK's Effect core grow the bundled program by 25,086 bytes;
// the compressed standalone grows by 12,264 bytes. Effect-typed
// declarations and the new entries grow the package to 325,943 packed and
// 960,033 unpacked bytes. The usability pass (next steps in error messages,
// field names in input errors, clearer coordinator tool descriptions) grows it
// to 960,883 unpacked bytes and the standalone by 24 bytes. S24 (D-071):
// gateway login, model listing and the gateway Session options grow it to
// 330,490 packed and 976,734 unpacked bytes and the standalone by 2,256
// bytes, 1,308 bytes under the ceiling. S19: the Run ledger scope and its
// output grow it to 1,014,571 unpacked bytes and the standalone by 4,636
// bytes. S18 (D-074): the Session credential connection, Project guard
// preview, confirm and show, and `session create --role` grow it to 342,456
// packed and 1,035,953 unpacked bytes and the standalone by 2,896 bytes. S5
// (D-075): coding Session diff, archive and `--base`, their MCP tools and the
// diff output grow it to 346,682 packed and 1,049,045 unpacked bytes and the
// standalone by 2,572 bytes. S11 (D-078): the import family, session adopt
// and history and two MCP reads grow it to 355,546 packed and 1,077,557
// unpacked bytes and the standalone by 5,832 bytes (355,594, 1,077,686).
// S12b (D-077): `maia session attach`, its renderer and attach client, the SDK
// attach stream and reducer and the Session stream schemas grow it to 364,244
// packed and 1,097,028 unpacked bytes and the standalone by 5,916 bytes.
// S14 (D-080): the node family, the SDK's SSH bridge client, frame codec and
// ssh arguments and the remote Node schemas grow it to 382,582 packed and
// 1,152,630 unpacked bytes and the standalone by 11,076 bytes. Removing the
// third-party workspace importer (D-082) shrinks it to 380,619 packed and
// 1,146,732 unpacked bytes and the standalone by 1,248 bytes. S44 (D-083):
// Session tasks, whole-Node lists, `session start --wait` and the SDK's
// Session creation and error classification grow it to 388,288 packed and
// 1,165,782 unpacked bytes and the standalone by 5,104 bytes. S45 (D-084):
// `maia setup`, `maia connection detect` and the detect and setup schemas
// grow it to 393,368 packed and 1,188,568 unpacked bytes and the standalone
// by 3,480 bytes, which stays under the 328 KiB ceiling (2,004 left). S1 and
// S4b (D-086): the approvals family (`approvals`, `approve`, `deny`,
// `answer`), its output, the SDK approval binding and the coordinator mark
// grow it to 399,338 packed and 1,210,261 unpacked bytes and the standalone
// by 3,540 bytes. The worker Skills of a coding Session's worktree schema
// (D-087) add 203 source-map bytes, yet the minified standalone comes out 116
// bytes smaller: 399,273 packed and 1,210,145 unpacked bytes.
// The Desktop Session timeline's Session archive and diff feature
// descriptors grow it to 1,210,549 unpacked bytes and the standalone by 404
// bytes (332 KiB ceiling, 2,272 left). Printing why a Session or turn failed
// (D-090) adds 252 standalone bytes: 400,498 packed and 1,213,494 unpacked
// bytes (2,020 left). Session list scoping and its README produce 400,532
// packed and 1,213,680 unpacked bytes; the minified standalone shrinks by
// 44 bytes to 337,904, without raising the ceiling.
// S18c worker MCP adds 188 standalone bytes; the unchanged 332 KiB
// ceiling retains 1,876 bytes after Project-scoped Session lists landed.
// Optional first-page cursors and the MCP list descriptions give 401,572
// packed and 1,216,637 unpacked bytes and add 172 standalone bytes (1,704
// left). Asking a person to end a leftover Maia process host too (D-098)
// gives 401,633 packed and 1,216,718 unpacked bytes and adds 60 standalone
// bytes (1,644 left). The optional Session list page size and its MCP
// descriptions give 401,795 packed and 1,216,934 unpacked bytes and add 216
// standalone bytes (1,428 left). The gateway hint for a skipped custom
// endpoint gives 1,217,349 unpacked bytes and adds 32 standalone bytes
// (1,396 left). The command tree (D-103) replaces the help rows, the family
// usage literals and help.ts with feature fragments, summaries, help on every
// node and the agent contract: 414,014 packed and 1,251,866 unpacked bytes,
// and 5,552 more standalone bytes. M0 (D-102) derives the coordinator tools
// and the receipt-list filter from the feature registry, so the bundle
// carries every descriptor: 418,166 packed and 1,256,950 unpacked bytes, and
// 5,084 more standalone bytes. Printing each created Session's receipt IDs
// and reconcile command gives 1,257,078 unpacked bytes and adds 156
// standalone bytes (3,916 left). The scope-first command tree (D-106) gives
// 434,246 packed and 1,308,087 unpacked bytes, and 5,320 more
// standalone bytes. The saturation kind, model calls, setup cap and
// turn_failed attention (D-108) give 1,308,315 unpacked bytes and 324 more
// standalone bytes (1,344 left). The container index read (D-109) gives
// 1,312,730 unpacked bytes and 836 more standalone bytes (508 left).
// References, folder defaults, Session titles and list tables (D-107) give
// 448,621 packed and 1,346,996 unpacked bytes and 6,252 more standalone
// bytes. The Codex worker prompt check in doctor and the detect schema give
// 448,941 packed and 1,348,083 unpacked bytes and 152 more standalone bytes
// (1,272 left). The static receipt-list filter and typed-call table (D-113)
// give 1,347,831 unpacked bytes and 252 fewer standalone bytes (1,524 left):
// `maia mcp` still needs every descriptor for its coordinator tools.
// Session task start failures, the setup cap note and archiving a Session
// without a worktree give 1,350,004 unpacked bytes and 196 more standalone
// bytes (864 left). Reading the container index limit through the shared
// page-size reader gives 1,349,720 unpacked bytes and 132 more standalone
// bytes (732 left). The Node 24.22.1 pin, built and measured on Node 24.22.1,
// gives 1,349,660 unpacked bytes and 60 fewer standalone bytes (792 left).
const CURRENT_PRODUCT_PACKED_REFERENCE_BYTES = 434_246;
const CURRENT_PRODUCT_UNPACKED_BYTES = 1_349_660;
const PACK_REVIEW_RELATIVE = 0.05;
const PACK_REVIEW_ABSOLUTE_BYTES = 64 * 1024;
// Raised from 256 KiB for Effect 4.0.0 (D-065): the 16,916 bytes it needs
// above the old ceiling, plus about 4 KiB of headroom. Raised from 277 KiB for
// EF2 (D-068): the 7,676 bytes it needs above that ceiling, plus about 4 KiB.
// Raised from 288 KiB for S19: the Run ledger commands, MCP tools and text
// output add 4,636 standalone bytes after S24, 3,328 above that ceiling, which
// leaves 768 bytes. Raised from 292 KiB for S18 (D-074): the standalone is
// one compressed bundle, so loading the family on demand saves nothing; its
// 2,896 bytes are 2,128 above that ceiling, which leaves 1,968 bytes. Raised
// from 296 KiB for S5 (D-075): its 2,572 bytes are 604 above that ceiling,
// which leaves 420 bytes; the session family already loads on demand. Raised
// from 297 KiB for S11 (D-078): the protocol schemas, SDK binding and import
// family add 5,740 bytes, 5,320 above that ceiling; 306 KiB leaves 3,896.
// Raised from 306 KiB for S12b (D-077): `maia session attach` adds 5,916 bytes
// to the one compressed bundle, 2,112 above that ceiling; 312 KiB leaves 4,032.
// Raised from 312 KiB for S14 (D-080): the node family loads on demand, but
// its 11,076 bytes land in the one compressed bundle, 7,044 above that
// ceiling; 320 KiB leaves 1,148. Raised from 320 KiB for S44 (D-083): the
// session family already loads on demand, but its task commands and the
// SDK's Session creation add 5,104 bytes to the one compressed bundle, 2,708
// above that ceiling; 328 KiB leaves 5,484. Raised from 328 KiB for S1 and
// S4b (D-086): the approvals family loads on demand, but its 3,540 bytes land
// in the one compressed bundle, 1,536 above that ceiling after S45; 332 KiB
// leaves 2,560. Raised from 332 KiB for the command tree (D-103): help data
// loads on demand, but in the one compressed bundle its 166 summaries cost
// about 2,100 bytes and help, the grammar reader and the contract the rest
// of its 5,552 bytes, 4,156 above that ceiling after removing the family
// usage literals; 338 KiB leaves 1,988. Raised from 338 KiB for M0 (D-102):
// deriving the coordinator tools and the receipt-list filter at runtime brings
// the feature registry's descriptors into the one compressed bundle (not the
// startup path); its 5,084 bytes are 3,096 above that ceiling; 345 KiB leaves
// 4,072. Raised from 345 KiB for the scope-first command tree (D-106): each
// leaf loads its runner on demand, which keeps the startup path free of Node
// clients, but the one compressed bundle carries every leaf's formatter, the
// two-phase prompts, doctor, completion and command suggestions: 5,320 bytes,
// 1,404 above that ceiling; 348 KiB leaves 1,668. Raised from 348 KiB for
// references, folder defaults and Session titles (D-107): the resolver, the
// typed call, the reference and rename leaves and list tables load on demand
// but land in the one compressed bundle: 6,252 bytes, 5,744 above that
// ceiling; 355 KiB leaves 1,424.
const STANDALONE_CEILING_BYTES = 355 * 1024;
const STANDALONE_COMPARISON_BYTES = 248_047;
const STANDALONE_COMPARISON_SHA256 =
  "905b3a533cd504d9af54c20a31a51d301aad6c4f182cd13899f89442eee23ed7";
const CURRENT_PRODUCT_STANDALONE_BYTES = 362_728;
const CURRENT_PRODUCT_STANDALONE_SHA256 =
  "c7591e73a040ed468b23017e537e4b8920041e864c5c9582bed7c42825c20010";
// EF2: Effect Schema, Stream and Node's Stdio load on first use; on the
// startup path they would cost every invocation about 10 ms.
const DEFERRED_EFFECT_MODULES =
  /\/effect\/dist\/(?:Schema|Stream|Stdio)\.js$|\/platform-node-shared\/dist\/NodeStdio\.js$/u;
const PROCESS_MAX_BUFFER_BYTES = 2 * 1024 * 1024;
const PROCESS_TIMEOUT_MS = 60_000;
const HELP_PROCESS_MAX_BUFFER_BYTES = 131_072;
const HELP_PROCESS_TIMEOUT_MS = 5000;
const FORBIDDEN_PACK_FRAGMENTS = [
  "registry-lock.json",
  "plugins/",
  ".codex-plugin",
  ".maia-plugin",
] as const;
const ABSENT_HELP_FAMILIES = ["skill", "guidance"] as const;
const ABSENT_STANDALONE_FRAGMENTS = [
  "Do not invent verbs. Do not write `~/.codex`, `~/.claude`",
  "Coordinate source-candidate, release-disabled local-v1 Maia Runs",
] as const;

type PackedFile = {
  readonly path: string;
};

type PackInventory = {
  readonly entryCount: number;
  readonly files: readonly PackedFile[];
  readonly size: number;
  readonly unpackedSize: number;
};

type BundleInput = {
  readonly imports: readonly {
    readonly external?: boolean;
    readonly kind: string;
    readonly path: string;
  }[];
};

type BundleInputs = Readonly<Record<string, BundleInput>>;

/** Modules a bundle entry evaluates before any dynamic import resolves. */
const staticClosure = (
  inputs: BundleInputs,
  entry: string,
  seen: ReadonlySet<string> = new Set(),
): ReadonlySet<string> => {
  const input = inputs[entry];
  if (seen.has(entry) || input === undefined) return seen;
  return input.imports
    .filter(
      (item) => item.kind === "import-statement" && item.external !== true,
    )
    .reduce<ReadonlySet<string>>(
      (visited, item) => staticClosure(inputs, item.path, visited),
      new Set([...seen, entry]),
    );
};

/** Node clients, local Node discovery and the SDK Node transport. */
const isNodeOperationModule = (path: string): boolean =>
  /^src\/[^/]+\/client\.ts$/u.test(path) ||
  path.startsWith("src/local-node/") ||
  path.includes("/sdk/dist/node/");

const sha256 = (bytes: Buffer): string =>
  createHash("sha256").update(bytes).digest("hex");

const listRelativeFiles = (root: string): string[] => {
  const visit = (directory: string): string[] =>
    readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const absolute = `${directory}/${entry.name}`;
      return entry.isDirectory()
        ? visit(absolute)
        : [relative(root, absolute).split("\\").join("/")];
    });
  return visit(root).toSorted();
};

const frontmatterKeys = (text: string): string[] => {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(text);
  assert.ok(match);
  return [
    ...new Set(
      (match[1] ?? "")
        .split(/\r?\n/u)
        .filter((line) => line.trim() !== "" && !line.startsWith("  "))
        .map((line) => {
          const separator = line.indexOf(":");
          assert.ok(separator > 0);
          return line.slice(0, separator).trim();
        }),
    ),
  ].toSorted();
};

const readPackInventory = (): PackInventory => {
  const pack = spawnSync(
    "npm",
    ["pack", "--dry-run", "--json", "--ignore-scripts"],
    {
      cwd: PACKAGE_ROOT,
      encoding: "utf8",
      maxBuffer: PROCESS_MAX_BUFFER_BYTES,
      timeout: PROCESS_TIMEOUT_MS,
    },
  );
  assert.equal(pack.error, undefined);
  assert.equal(pack.status, 0);
  const parsed: unknown = JSON.parse(pack.stdout);
  const record = Array.isArray(parsed) ? parsed[0] : parsed;
  assert.equal(typeof record, "object");
  assert.ok(record);
  const inventory = record as PackInventory;
  assert.equal(typeof inventory.size, "number");
  assert.equal(typeof inventory.unpackedSize, "number");
  assert.equal(typeof inventory.entryCount, "number");
  assert.equal(Array.isArray(inventory.files), true);
  return inventory;
};

void test("locks published SKILL.md copies to the HPS0 fixture digests", () => {
  const published = listRelativeFiles(GUIDANCE_ROOT);
  assert.deepEqual(published, [
    "maia-cli/SKILL.md",
    "maia-orchestration/SKILL.md",
  ]);

  const sizes = SKILL_COPIES.map((copy) => {
    const product = readFileSync(`${GUIDANCE_ROOT}/${copy.bundle}/SKILL.md`);
    const fixture = readFileSync(`${FIXTURE_ROOT}/${copy.bundle}/SKILL.md`);
    assert.equal(product.equals(fixture), true);
    assert.equal(sha256(product), copy.digest);
    assert.ok(product.byteLength <= MAX_SKILL_BYTES);
    assert.deepEqual(frontmatterKeys(product.toString("utf8")), [
      "description",
      "name",
    ]);
    return product.byteLength;
  });
  assert.ok(
    sizes.reduce((total, size) => total + size, 0) <= MAX_GUIDANCE_BYTES,
  );
});

void test("keeps registry locks, scripts, and plugins out of the published tree", () => {
  const published = listRelativeFiles(GUIDANCE_ROOT);
  assert.equal(
    published.some((path) => path.endsWith("registry-lock.json")),
    false,
  );
  assert.equal(
    published.some((path) => path.split("/").includes("scripts")),
    false,
  );
  assert.equal(
    published.some((path) =>
      FORBIDDEN_PACK_FRAGMENTS.some((fragment) => path.includes(fragment)),
    ),
    false,
  );

  const manifest = JSON.parse(readFileSync(PACKAGE_MANIFEST_PATH, "utf8")) as {
    readonly files: readonly string[];
  };
  assert.equal(manifest.files.includes("guidance"), true);
  assert.equal(manifest.files.includes("scripts"), false);
});

void test("npm pack inventory publishes only the digest-locked guidance copies", () => {
  const inventory = readPackInventory();
  const paths = inventory.files.map((file) => file.path).toSorted();
  assert.equal(paths.includes("guidance/maia-cli/SKILL.md"), true);
  assert.equal(paths.includes("guidance/maia-orchestration/SKILL.md"), true);
  assert.deepEqual(
    paths.filter((path) => path.startsWith("guidance/")),
    ["guidance/maia-cli/SKILL.md", "guidance/maia-orchestration/SKILL.md"],
  );
  assert.equal(
    paths.some((path) =>
      FORBIDDEN_PACK_FRAGMENTS.some((fragment) => path.includes(fragment)),
    ),
    false,
  );
  assert.equal(
    paths.some((path) => /(^|\/)scripts(\/|$)/u.test(path)),
    false,
  );
});

void test("keeps current product pack growth under the review trigger", () => {
  const inventory = readPackInventory();
  const packedGrowth = inventory.size - APPROVED_PACKED_BYTES;
  const reviewTrigger = Math.min(
    APPROVED_PACKED_BYTES * PACK_REVIEW_RELATIVE,
    PACK_REVIEW_ABSOLUTE_BYTES,
  );
  assert.ok(packedGrowth <= reviewTrigger);
  const currentPackedGrowth =
    inventory.size - CURRENT_PRODUCT_PACKED_REFERENCE_BYTES;
  const currentReviewTrigger = Math.min(
    CURRENT_PRODUCT_PACKED_REFERENCE_BYTES * PACK_REVIEW_RELATIVE,
    PACK_REVIEW_ABSOLUTE_BYTES,
  );
  assert.ok(Math.abs(currentPackedGrowth) <= currentReviewTrigger);
  assert.equal(inventory.unpackedSize, CURRENT_PRODUCT_UNPACKED_BYTES);
  assert.equal(
    inventory.entryCount,
    APPROVED_ENTRY_COUNT +
      SLICE_ENTRY_DELTA +
      SCOPE_ENTRY_DELTA +
      EFFECT_ENTRY_DELTA +
      S12B_ENTRY_DELTA +
      S4B_ENTRY_DELTA +
      FAILURE_ENTRY_DELTA +
      COMMAND_TREE_ENTRY_DELTA +
      SCOPE_FIRST_TREE_ENTRY_DELTA +
      REFERENCE_ENTRY_DELTA -
      OMITTED_BUILD_ENTRY_COUNT,
  );
});

void test("keeps the current standalone footprint within its ceiling", () => {
  const standalone = readFileSync(CLI_BIN_PATH);
  const standaloneText = standalone.toString("utf8");
  assert.equal(standalone.byteLength, CURRENT_PRODUCT_STANDALONE_BYTES);
  assert.equal(sha256(standalone), CURRENT_PRODUCT_STANDALONE_SHA256);
  assert.ok(standalone.byteLength <= STANDALONE_CEILING_BYTES);
  assert.equal(STANDALONE_COMPARISON_SHA256.length, 64);
  assert.equal(STANDALONE_CEILING_BYTES - STANDALONE_COMPARISON_BYTES, 115_473);
  assert.ok(STANDALONE_COMPARISON_BYTES <= STANDALONE_CEILING_BYTES);
  assert.deepEqual(
    ABSENT_STANDALONE_FRAGMENTS.filter((fragment) =>
      standaloneText.includes(fragment),
    ),
    [],
  );
});

void test("keeps Node clients off the startup and help paths", () => {
  const { inputs } = JSON.parse(readFileSync(CLI_METAFILE_PATH, "utf8")) as {
    readonly inputs: BundleInputs;
  };
  const startup = [...staticClosure(inputs, "src/bin/maia.ts")];
  const help = [
    ...staticClosure(inputs, "src/index.ts"),
    ...staticClosure(inputs, "src/command-tree/index.ts"),
  ];
  assert.ok(startup.includes("src/command-line/input/stdin.ts"));
  assert.ok(help.includes("src/command-tree/tree.ts"));
  assert.deepEqual([...startup, ...help].filter(isNodeOperationModule), []);
  assert.deepEqual(
    startup.filter(
      (path) =>
        path.includes("/sdk/dist/") || path === "src/command-line/output.ts",
    ),
    [],
  );
  assert.deepEqual(
    startup.filter((path) => DEFERRED_EFFECT_MODULES.test(path)),
    [],
  );
});

void test("keeps skill and guidance out of the built command tree", () => {
  const names = commandTree().children.map((command) => command.name);
  assert.deepEqual(
    names.filter((name) =>
      (ABSENT_HELP_FAMILIES as readonly string[]).includes(name),
    ),
    [],
  );
  const built = spawnSync(process.execPath, [CLI_BIN_PATH, "help", "--json"], {
    encoding: "utf8",
    maxBuffer: HELP_PROCESS_MAX_BUFFER_BYTES,
    timeout: HELP_PROCESS_TIMEOUT_MS,
  });
  assert.equal(built.error, undefined);
  assert.equal(built.status, 0);
  const parsed = JSON.parse(built.stdout) as {
    readonly result: {
      readonly commands: readonly { readonly name: string }[];
    };
  };
  assert.deepEqual(
    parsed.result.commands.map((command) => command.name),
    names,
  );
  ABSENT_HELP_FAMILIES.forEach((family) => {
    const absent = spawnSync(
      process.execPath,
      [CLI_BIN_PATH, "--json", "help", family],
      {
        encoding: "utf8",
        maxBuffer: HELP_PROCESS_MAX_BUFFER_BYTES,
        timeout: HELP_PROCESS_TIMEOUT_MS,
      },
    );
    assert.equal(absent.status, 64);
    assert.equal(
      JSON.parse(absent.stderr).error.message,
      `Unknown command '${family}'.`,
    );
  });
});
