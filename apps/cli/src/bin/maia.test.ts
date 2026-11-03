import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { resolveCommand } from "../cli/index.js";
import { CliArgumentError, parseArguments } from "../command-line/index.js";
import {
  commandTree,
  createHelpTree,
  findNode,
} from "../command-tree/index.js";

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
    digest: "b49289f65271670b75826b196e3caf3dd3bb6e0f2e611443a67ea7600edc5813",
  },
  {
    bundle: "maia-node",
    digest: "dc0d1f3e3f9194ee1f3fab4202be45fd8f7a1ff02b8f0f1e9e66c49f16d5e20e",
  },
  {
    bundle: "maia-orchestration",
    digest: "007373970f8dd09b0c3df427d5a3f8bc5fb954b23e43feb19c8752443b1a0f04",
  },
  {
    bundle: "maia-sessions",
    digest: "b934e89b2f66e1c5fa86d8b309480eb6eed29919c9253438e13b9edeeb768ab7",
  },
] as const;
// The HPS0 contract fixtures cover these bundles; the others pin a digest here.
const HPS0_BUNDLES = new Set(["maia-cli", "maia-orchestration"]);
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
// 14,400 more. Reviewed for S49: the Agents commands and the protocol and SDK
// schemas the standalone bundles took the package 495 bytes past the 5%
// trigger; this review approves 6,000 bytes. Reviewed for scheduled Sessions
// (S30, D-142): the sixteen routine modules and declarations add 6,969 packed
// bytes, each gzipped alone, and the routine shapes grow the standalone by
// about 8 KiB; this review approves 8,000 more. Reviewed for the footprint
// cleanup (D-154): the MCP server imports Effect AI by subpath, which takes
// the package from 474,309 to 458,205 packed bytes; this review lowers the
// approval by 16,000. Reviewed for the human output cleanup: labeled
// single-object text, list tables and a shorter status take the package to
// 459,649 packed bytes, 1,444 past the footprint cleanup; this review approves
// 1,500 more. Reviewed for the dashboard foundation (D-161): the dashboard
// scope adds 4,794 packed bytes over 460,482; this review approves 4,900 more.
// Reviewed for the D1a1 Tree (D-161): the renderer modules add 4,470 packed
// bytes over 465,276; this review approves 4,500 more. Reviewed for one
// address space across Nodes (D-175, TM11): the address-space scope, the
// routing hook at leaf dispatch, the Node-labeled Project, routine and
// Session lists, routine and Session creation on a Project's Node and
// client-core's routing add 9,998 packed bytes over 469,379; this review
// approves 10,000 more. Reviewed for node register (D-176, D-181): the
// command, its SDK methods and protocol schemas add 2,094 packed bytes over
// 469,379; this review approves 2,100 more. Reviewed for the agent loop
// across Nodes (D-175, TM11b, D-181): routing by turn, command and approval
// ID, the merged approval list, the first failure as the top-level error and
// the names hint add 1,640 packed bytes over 482,501; this review approves
// 1,700 more. Reviewed for the coordinator MCP tools across Nodes (D-175,
// TM11b B+C, D-181): the shared fleet scope, the MCP route table and the
// per-Node coordinator reach add 5,896 packed bytes over 485,070 at 16ccd416;
// this review approves 5,900 more. Reviewed for the Linux install slice
// (D-183): the optional `--node-runtime` and its linux-x64 default add 845
// packed bytes over 490,966 at 07d65713; this review approves 900 more.
// Reviewed for the Session attach streams over the SSH bridge (TM3): the
// stream pump, the SDK stream client and the stream frames add 1,986 packed
// bytes over 490,966; this review approves 2,000 more.
// Reviewed for the D1a1 Node data (D-161): the held connection, the cockpit
// adapter, the per-Node cockpits, the reopened profile check and the fixed
// ssh wording add 3,860 packed bytes over the 493,496 reference at fc55f350;
// this review approves 3,900 more. Reviewed for S2 (D-147): the six grant and
// pool operations take the release build to 503,126 packed bytes, 4,212 past
// the approved total's trigger; this review approves 4,250. Reviewed for
// `session wait` (MP1): the command, its client and its output take the
// release build to 504,534 packed bytes, 737 past the trigger with its
// shared bounded wait and repeatable `--until`; this review approves 1,200.
// Re-measured after merging main at eea7fdcd (F2): 504,662 packed bytes, 25
// past the trigger; this review approves 100 more. Reviewed for MP4 (D-186):
// the Session credential's answer rule and the orchestrator's
// `approval_respond` call take the merged build to 505,015 packed bytes; this
// review approves 500 more. Reviewed for MP2: the build at a74eebf0 with
// doctor's scope labels and the unknown-Node usage error measures 505,419
// packed bytes against the approved 481,207, 24,212 over and 152 past the
// 24,060 trigger; this review approves 500 more (standalone 377,784 bytes,
// under the 377,856 ceiling, which stays). Reviewed for MP3: `--cwd`, `--name` and
// the named terminal keys add 1,600 packed bytes; this review approves 1,600.
// EV0c-2: the events.watch stream id adds about 120 packed bytes; this review
// approves 200.
// 507,780 at d9de9f38 (#152 health literal and AI0 resolveCommand): +100.
// AI0: maia-sessions and maia-node bundled Skills (+996 measured), then
// review wording fixes: 508,909 packed bytes measured, +100.
// Session retry codes and list --json stdout rule: 508,992 measured, +100.
// AI1a agents detect: 509,504 packed bytes measured, +500.
// EV0e slice 4: storage.events in status output, 509,965 packed bytes measured, +500.
// AI1b Skills listing: 510,422 packed bytes measured on main at e2eeeda4
// (510,018 without it), a delta of 404, +400.
// E2/E3: `session turn show --latest` and `session turn send --wait` add their
// parsers, output and the Session's `latestTurnId`. Measured after merging main
// at eded07ca: 512,451 packed bytes against the approved 486,807, 25,644 over
// and 1,304 past the 24,340 trigger (standalone 381,828 bytes, under the
// ceiling, which stays); this review approves 1,400.
// D-198 adopt (#203): `--permission` and the adoption flags of `import adopt`
// and the permission check of `session create`. Measured after merging main
// at 46074482: 520,329 packed bytes (527 entries, no new file) against the
// approved 494,807, 25,522 over and 782 past the 24,740 trigger (standalone
// 386,504 bytes, under the ceiling); this review approves 800.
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
  14_400 +
  8000 +
  8000 +
  6000 -
  16_000 +
  1500 +
  4900 +
  4500 +
  10_000 +
  2100 +
  1700 +
  5900 +
  900 +
  2000 +
  3900 +
  4250 +
  1300 +
  500 +
  500 +
  1600 +
  200 +
  100 +
  1000 +
  100 +
  100 +
  500 +
  500 +
  400 +
  300 +
  300 +
  600 +
  1400 +
  1500 +
  1200 +
  2700 +
  600 +
  800;
// D-198 host-authority Sessions: `--host-authority` and `--permission` on
// `session create`, `containment` in the Session output and `hostAuthority` in
// the status output add 1,438 packed bytes (512,552 against main's 511,114 at
// eded07ca), which put the package 1,405 bytes past the review trigger; this
// review approves 1,500.
// E1: `--label` on `session create`, the `labels` of the prompted-create
// template, the LABELS and LAST ACTIVE list columns and the `labels` and
// `updated` lines of `session show` add about 1,100 packed bytes (515,399
// merged with main at 0a19f554, 24,575 is the review trigger and 1,200 covers
// the growth; standalone 383,548 bytes, see D-200); this review approves 1,200.
// E5: `activity` and `latestTurnState` on `session list` and `session show`,
// the `--activity` wait option and its usage line: the package packs to
// 519,358 bytes (527 entries, no new file) merged with main at 71ec7879;
// standalone 386,128 bytes; this review approves 600.
// D-199 slice (b): `--as-coordinator` on the three approval verbs, the
// `asCoordinator` flag on the approval client's two methods add 503 packed bytes
// (511,617 against main's 511,114 at 91160e48), which put the package 470
// bytes past the review trigger; this review approves 600.
// D-199 slice (a): `project guard set --approval-coordinator`, its input
// reader and the `approvalGrants=` cell of `project guard show` add 404 packed
// bytes (511,114 against main's 510,710 at 02cfb343), which put the package
// 282 bytes past the review trigger; this review approves 300.
// E8: `maia events read` adds eight packed entries (events, events/tree: a
// module and its declaration each) and about 2,700 packed bytes: the pack measured 512,876
// with the command, then +928 for the local checks of --kind,
// --subject and --since (513,804 packed, 1,619,950 unpacked, 525 entries).
// D-194: #170 (the saturated cause in SDK discovery) adds about 300 packed
// bytes. The package packs to 510,627 bytes (517 entries) merged with main at
// 7a525427, which put it 110 bytes over the review trigger before this term.
const APPROVED_ENTRY_COUNT = 71;
// S16 port leases add eight packed entries and 2,916 standalone bytes; S20
// emergency holds add six entries and 2,228 standalone bytes; S24 gateway
// login adds two entries (login/gateway); the S19 Run ledger adds twelve
// entries; S18 Project guards add eight (client, commands, input, output);
// S5 coding Sessions add six.
// S11 discovery adds ten entries (import/*); S14 remote Nodes add twelve
// (remote-node client, commands, connector, index, reachability and text).
// S44 adds six (session create-tasks, task-file and output/tasks); S45
// adds two (connection/system); S2 adds ten (connection/access).
const SLICE_ENTRY_DELTA = 172;
// R0a source organization: the scope entry files (index.js and index.d.ts)
// that cross-scope imports load add 60 entries and 784 standalone bytes; the
// S18 project-guard scope and its output entry add four.
const SCOPE_ENTRY_DELTA = 64;
const OMITTED_BUILD_ENTRY_COUNT = 2;
// D-206: the build prunes every declaration and module the library entry
// cannot reach (scripts/prune-library.mjs): 143 packed entries, about 25 KB packed.
const PRUNED_LIBRARY_ENTRY_COUNT = 143;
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
// E8: the events scope (index, commands, tree and its index) and the
// command-line/emit scope index that keeps it out of the command-tree cycle.
const EVENTS_ENTRY_DELTA = 10;
// EF2: the process runtime and its deferred Stdio reader (bootstrap/process,
// bootstrap/stdio), the deferred CLI services (cli/services), the JSON
// decoder and its deferred Schema half (command-line/emit/json,
// command-line/emit/json-decoder) and the deferred stdin fold
// (command-line/input/stdin-stream) add twelve entries, a module and a
// declaration each.
const EFFECT_ENTRY_DELTA = 12;
const TEAM_WORKSPACE_ENTRY_DELTA = 18;
// S49: the agents scope (client, commands, input, index, output format and
// index, tree and its index): eight modules, each with its declaration.
const AGENTS_ENTRY_DELTA = 16;
// S30: the routine scope (client, commands, index, input, output format and
// index, tree and its index), each a module and its declaration.
const ROUTINE_ENTRY_DELTA = 16;
// #71: bootstrap/exit, which ends the process after its output drains: a
// module and its declaration.
const EXIT_ENTRY_DELTA = 2;
// D-161: the dashboard scope (dashboard, draw, frame, index, modes, pi-tui,
// status-bar, terminal, tree and tree-model), each a module and its
// declaration; its Node data adds cockpit-client, cockpits and
// node-connection.
const DASHBOARD_ENTRY_DELTA = 26;
// D-175 (TM11): the address-space scope (address-space and its index), each a
// module and its declaration.
const ADDRESS_SPACE_ENTRY_DELTA = 4;
// D-175 (TM11b B+C): the fleet scope (fleet and its index) and the MCP route
// table (mcp/routing), each a module and its declaration.
const FLEET_ENTRY_DELTA = 6;
// MP1: the shared bounded wait (local-node/wait), a module and its declaration.
const WAIT_ENTRY_DELTA = 2;
// MP3 adds the terminal key table: its module and declaration file.
const TERMINAL_KEYS_ENTRY_DELTA = 2;
// AI0: the maia-sessions and maia-node Skills.
const SKILLS_ENTRY_DELTA = 2;
// E3: `maia session import` (batch and manifest), each a module; the build
// prunes their declarations.
const IMPORT_ENTRY_DELTA = 2;
// Re-measured for the Linux install slice (D-183), as D-154 and D-181 ask of
// the next slice: merged with main at 07d65713, the package packs to 491,811
// bytes and unpacks to 1,546,309 (495 entries). Re-measured for the Session
// attach streams (TM3), merged with main at 511e38b0: main packs to 491,893
// bytes and unpacks to 1,546,681; with TM3 the package packs to 493,496 bytes
// and unpacks to 1,549,601 (495 entries; TM3 adds no published file).
// Re-measured at main eded07ca: the unpacked size reached 1,613,941 (517
// entries), 64,340 above that reference and 1,196 below the review limit, so
// the unpacked reference moves there. The packed reference stays: main packs
// to 511,114, 17,618 above it.
// Re-measured at main 3daa1dee: main packs to 515,600 bytes, 22,104 above
// 493,496 and 2,570 below the review limit, so the packed reference moves there.
// Re-measured after the build pruned the modules and declarations the library
// entry cannot reach (scripts/prune-library.mjs), at main 46074482: the package
// packs to 494,167 bytes (384 entries) and unpacks to 1,509,272, down from
// 519,226 and 1,635,166 (527 entries). Both references move down with it; the
// approved total and the standalone ceiling stay.
const CURRENT_PRODUCT_PACKED_REFERENCE_BYTES = 494_167;
const CURRENT_PRODUCT_UNPACKED_REFERENCE_BYTES = 1_509_272;
const PACK_REVIEW_RELATIVE = 0.05;
const PACK_REVIEW_ABSOLUTE_BYTES = 64 * 1024;
// Hard ceiling on the standalone executable. A change to it names its decision
// in the decision log, which keeps the measured history. D-181: TM11 (D-175)
// measures 365,440 bytes, 3,956 over main's 361,484, and the ceiling rises by
// 4 KiB from 362,496 (354 KiB) to 366,592 (358 KiB). D-181: TM11b (D-175)
// measures 367,068 bytes, 692 over main's 366,376 at 47e7489f, and the
// ceiling rises by 1 KiB from 366,592 (358 KiB) to 367,616 (359 KiB).
// D-181: the Linux executors lane (D-183, D-184) measures 367,636 bytes, 512
// over main's 367,124 at 46f6071a, and the ceiling rises by 1 KiB from
// 367,616 (359 KiB) to 368,640 (360 KiB). D-181: TM11b B+C (D-175) measures
// 371,108 bytes, 3,472 over main's 367,636 at 16ccd416, and the ceiling rises
// by 4 KiB from 368,640 (360 KiB) to 372,736 (364 KiB). D-181: TM3 (D-175)
// measures 372,888 bytes, 1,488 over main's 371,400 at 511e38b0, and the
// ceiling rises by 2 KiB from 372,736 (364 KiB) to 374,784 (366 KiB). D-147:
// S2 (grants and pools) measures 376,576 bytes after merging main, and the
// ceiling rises by 2 KiB from 374,784 (366 KiB) to 376,832 (368 KiB). MP1
// (`session wait`) measures 377,324 bytes, and the ceiling rises by 1 KiB to
// 377,856 (369 KiB). MP3 (`--cwd`, `--name`, named terminal keys) measures
// 378,348 bytes after merging main, and the ceiling rises by 1 KiB from 377,856
// (369 KiB) to 378,880 (370 KiB). EV0c-1 (`events.read` schemas in the
// protocol entry) measures 379,544 bytes after merging main, and the ceiling
// rises by 1 KiB to 379,904 (371 KiB). D-192 (AI0's shared `resolveCommand`,
// #152's health literal): main b40ea1ec measures 379,736 and the branch
// 379,920, and the ceiling rises by 1 KiB to 380,928 (372 KiB). D-194: #170
// (the saturated cause in SDK discovery) measures 381,108 bytes, 476 over main's
// 380,632 at 7a525427, and one ceiling raise of 2 KiB to 382,976 (374 KiB) also
// covers the honest-status change. D-200: E1 (Session labels) measures 383,548
// bytes after merging main at 0a19f554, 756 over main's 382,792 at d7bdbee0, and
// the ceiling rises by 4 KiB from 382,976 (374 KiB) to 387,072 (378 KiB),
// which also covers the queued #192, #195 and E5 growth. D-210: `session
// import` measures 389,652 bytes after merging main, and the ceiling rises
// from 387,072 (378 KiB) to 390,144 (381 KiB).
const STANDALONE_CEILING_BYTES = 381 * 1024;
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

// Guidance drift: the CLI's own resolution (`parseArguments`,
// `resolveCommand`) must take every `maia ...` command a Skill shows. Known
// gap: the test compares a leaf's own options with its usage text, the declared
// surface, and a runner's option Set could still disagree with it, and so could its
// extra arguments after a leaf (`maia version frobnicate`), which the runners
// count. The test
// also does not repeat parseInvocation's rule that rejects a second `--json`. Skills use
// one simple style; any other form is a finding, so nothing hides:
// single-backtick spans or fences of three backticks or tildes, no
// backslashes, no `--flag=value`, and quotes around whole words.
const USAGE_FLAG = /(?<![\w-])--?[A-Za-z][\w-]*/gu;
const INLINE_SPAN = /(?<!`)`maia\s+([^`\n]+)`(?!`)/gu;
const FENCE = /^ {0,3}(```|~~~)(?![`~])[^\n]*\n([\s\S]*?)^ {0,3}\1/gmu;
const LONG_FENCE = /^ {0,3}(`{4,}|~{4,})[^\n]*\n([\s\S]*?)^ {0,3}\1/gmu;
const DOUBLE_SPAN = /``+[^`\n]*\bmaia\s/gu;
const FENCE_OPENER = /^ {0,3}(?:```|~~~)(?![`~])/u;
const LONG_FENCE_OPENER = /^ {0,3}(?:`{4,}|~{4,})/u;
const PLACEHOLDER = /<[^<>\n]*>/gu;

/** Splits a command into words, keeping plain quoted text in one word. */
const splitWords = (line: string): string[] =>
  [
    ...line.matchAll(/(?<!\S)"([^"]*)"(?!\S)|(?<!\S)'([^']*)'(?!\S)|(\S+)/gu),
  ].map((match) => match[1] ?? match[2] ?? match[3] ?? "");

const globalFlags = new Set(
  createHelpTree("guidance").globalOptions.flatMap((option) =>
    option.match(USAGE_FLAG),
  ),
);

/** Options the leaf's usage does not declare; a bare `--` ends them where the usage shows a `--` separator. */
const unknownOptions = (rest: readonly string[], usages: readonly string[]) => {
  const declared = new Set(
    usages.flatMap((usage) => usage.match(USAGE_FLAG) ?? []),
  );
  const separator = rest.indexOf("--");
  const declaresSeparator = usages.some((usage) =>
    /(?<![\w-])--(?![\w-])/u.test(usage),
  );
  // An undeclared separator is one finding; the tokens after it stay unchecked.
  const end = declaresSeparator || separator === -1 ? separator : separator + 1;
  return (end === -1 ? rest : rest.slice(0, end))
    .filter((token) => /^-./u.test(token))
    .filter((name) => !declared.has(name) && !globalFlags.has(name));
};

const isFamilyMention = (tokens: readonly string[]): boolean => {
  const { consumed, node } = findNode(tokens);
  return (
    consumed > 0 &&
    consumed === tokens.length &&
    node.forms.length === 0 &&
    node.children.length > 0
  );
};

/** The form this test does not support in one command, if any. */
const unsupportedForm = (command: string, words: readonly string[]) => {
  const end = words.indexOf("--");
  const head = end === -1 ? words : words.slice(0, end);
  if (command.includes("\\")) return "backslash";
  if (words.some((word) => /["']/u.test(word))) return "stray quote";
  return head.some((word) => /^-.*=/u.test(word)) ? "--flag=value" : undefined;
};

const inspectCommand = (command: string): string[] => {
  const words = splitWords(command.replaceAll(PLACEHOLDER, "x"));
  const unsupported = unsupportedForm(command, words);
  if (unsupported !== undefined)
    return [`maia ${command}: unsupported form (${unsupported})`];
  try {
    const parsed = parseArguments(words);
    if (isFamilyMention(parsed.tokens)) return [];
    const { node, rest } = resolveCommand(parsed);
    const usages = node.forms.map((form) => form.usage);
    return unknownOptions(rest, usages).map(
      (name) => `maia ${command}: unknown option ${name}`,
    );
  } catch (error) {
    if (!(error instanceof CliArgumentError)) throw error;
    return [`maia ${command}: ${error.message}`];
  }
};

/** Command lines in fences of three backticks or tildes. */
const fencedCommands = (markdown: string): string[] =>
  [...markdown.matchAll(FENCE)].flatMap((block) =>
    (block[2] ?? "")
      .split("\n")
      .map((line) => /^\s*(?:\$ )?maia\s+(.+)$/u.exec(line)?.[1])
      .filter((command): command is string => command !== undefined),
  );

/** Code that shows `maia ` in a form this test does not read. */
const unsupportedBlocks = (rest: string): string[] => {
  const lines = rest.split("\n");
  return [
    ...[...rest.matchAll(DOUBLE_SPAN)].map(() => "double-backtick span"),
    ...[...rest.matchAll(LONG_FENCE)]
      .filter((block) => /\bmaia\s/u.test(block[2] ?? ""))
      .map(() => "fence of four or more"),
    ...(lines.some((line) => FENCE_OPENER.test(line)) ||
    rest
      .replaceAll(LONG_FENCE, "")
      .split("\n")
      .some((line) => LONG_FENCE_OPENER.test(line))
      ? ["unclosed fence"]
      : []),
    ...(lines.some(
      (line) =>
        !FENCE_OPENER.test(line) && (line.match(/`/gu)?.length ?? 0) % 2 === 1,
    )
      ? ["code span across lines"]
      : []),
  ];
};

/** Every command or option a Skill shows that the CLI would refuse. */
const findGuidanceDrift = (markdown: string): string[] => {
  const rest = markdown.replaceAll(FENCE, "");
  return [
    ...unsupportedBlocks(rest).map((form) => `unsupported form (${form})`),
    ...[
      ...[...rest.matchAll(INLINE_SPAN)].map((match) => match[1] ?? ""),
      ...fencedCommands(markdown),
    ].flatMap(inspectCommand),
  ];
};

void test("guidance names only commands and flags the command tree has", () => {
  const bundles = readdirSync(GUIDANCE_ROOT);
  assert.ok(bundles.length > 0);
  const drift = bundles.flatMap((bundle) =>
    findGuidanceDrift(
      readFileSync(`${GUIDANCE_ROOT}/${bundle}/SKILL.md`, "utf8"),
    ).map((finding) => `${bundle}: ${finding}`),
  );
  assert.deepEqual(drift, []);
});

void test("the guidance drift check accepts what the CLI accepts", () => {
  const valid = [
    "`maia --json session list --project <p>`",
    "`maia --profile dev session list`",
    "`maia --node prod session list`",
    "`maia session --json list`",
    "`maia help session list`",
    "Use `maia session` and `maia --json node`.",
    "`maia agent --print 'explain --bogus usage'`",
    "`maia agent --print -- --bogus=text`",
    "```sh\n$ maia session list --limit 5\n```",
    "~~~sh\nmaia session list --limit 5\n~~~",
    "   ```sh\nmaia session list\n   ```",
  ];
  valid.forEach((markdown) => {
    assert.deepEqual(findGuidanceDrift(markdown), [], markdown);
  });
});

void test("the guidance drift check reports what the CLI refuses", () => {
  const invalid = [
    "`maia frobnicate now`",
    "`maia --json session list --bogus <x>`",
    "`maia session frobnicate`",
    "`maia session --bogus`",
    "`maia --profile status frobnicate`",
    "`maia help session frobnicate`",
    "`maia --node prod version`",
    "`maia session list --BOGUS`",
    "`maia session list --bad_flag`",
    "`maia session list -Z`",
    "`maia session list -- --bogus`",
    "`maia session list --all --`",
    "`maia session list ---bogus`",
    "```sh\n$ maia session create --bogus\n```",
    "~~~sh\nmaia session list --bogus\n~~~",
    "   ```sh\nmaia session list --bogus\n   ```",
  ];
  invalid.forEach((markdown) => {
    assert.equal(findGuidanceDrift(markdown).length, 1, markdown);
  });
});

void test("the guidance drift check reports forms it does not read", () => {
  const unsupported = [
    "``maia session list``",
    "````sh\nmaia session list\n````",
    "```sh\nmaia session list \\\n  --limit 5\n```",
    "`maia session list --limit=5`",
    "`maia agent --print 'a\\nb'`",
    "`maia agent --print 'unbalanced`",
    '`maia "session"list`',
    "````sh\nmaia session list\n",
    "`maia session list\n--limit 5`",
    "```sh\nmaia session list\n",
  ];
  unsupported.forEach((markdown) => {
    const findings = findGuidanceDrift(markdown);
    assert.equal(findings.length, 1, markdown);
    assert.match(findings[0] ?? "", /unsupported form/u, markdown);
  });
});

void test("locks published SKILL.md copies to the HPS0 fixture digests", () => {
  const published = listRelativeFiles(GUIDANCE_ROOT);
  assert.deepEqual(published, [
    "maia-cli/SKILL.md",
    "maia-node/SKILL.md",
    "maia-orchestration/SKILL.md",
    "maia-sessions/SKILL.md",
  ]);

  const sizes = SKILL_COPIES.map((copy) => {
    const product = readFileSync(`${GUIDANCE_ROOT}/${copy.bundle}/SKILL.md`);
    if (HPS0_BUNDLES.has(copy.bundle)) {
      const fixture = readFileSync(`${FIXTURE_ROOT}/${copy.bundle}/SKILL.md`);
      assert.equal(product.equals(fixture), true);
    }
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
    SKILL_COPIES.map((copy) => `guidance/${copy.bundle}/SKILL.md`),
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

// D-206: the build packs what the documented library entry reaches.
void test("packs no module or declaration the library entry cannot reach, and none it needs is missing", () => {
  const check = spawnSync(
    process.execPath,
    [join(PACKAGE_ROOT, "scripts", "prune-library.mjs"), "--check"],
    { encoding: "utf8", timeout: PROCESS_TIMEOUT_MS },
  );
  assert.equal(check.error, undefined);
  assert.equal(check.status, 0, check.stderr);
});

type LibraryFile = readonly [name: string, text: string];

const pruneCheck = (files: readonly LibraryFile[]) => {
  const directory = mkdtempSync(join(tmpdir(), "maia-cli-closure-"));
  try {
    files.forEach(([name, text]) => {
      writeFileSync(join(directory, name), text);
    });
    const check = spawnSync(
      process.execPath,
      [
        join(PACKAGE_ROOT, "scripts", "prune-library.mjs"),
        "--check",
        directory,
      ],
      { encoding: "utf8", timeout: PROCESS_TIMEOUT_MS },
    );
    assert.equal(check.error, undefined);
    return { status: check.status, stderr: check.stderr };
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

const CLOSED_LIBRARY: readonly LibraryFile[] = [
  ["index.d.ts", 'export type { Leaf } from "./leaf.js";\n'],
  ["index.js", 'export { leaf } from "./leaf.js";\n'],
  [
    "leaf.d.ts",
    "export type Leaf = number;\nexport declare const leaf: Leaf;\n",
  ],
  ["leaf.js", "export const leaf = 1;\n"],
];

const without = (name: string) =>
  CLOSED_LIBRARY.filter(([file]) => file !== name);

const replacing = (name: string, text: string) =>
  CLOSED_LIBRARY.map(([file, old]): LibraryFile => [
    file,
    file === name ? text : old,
  ]);

void test("the prune guard accepts a closed library and rejects a surplus, a missing leaf and a missing declaration", () => {
  assert.equal(pruneCheck(CLOSED_LIBRARY).status, 0);
  assert.match(
    pruneCheck([...CLOSED_LIBRARY, ["extra.js", "export {};\n"]]).stderr,
    /Unreachable library files[^]*extra\.js/u,
  );
  const noLeaf = pruneCheck(without("leaf.js"));
  assert.equal(noLeaf.status, 1);
  assert.match(noLeaf.stderr, /missing:\n[^]*leaf\.js/u);
  const noDeclaration = pruneCheck(without("leaf.d.ts"));
  assert.equal(noDeclaration.status, 1);
  assert.match(noDeclaration.stderr, /missing:\n[^]*leaf\.d\.ts/u);
});

void test("the prune guard follows a template-literal dynamic import and fails on one it cannot resolve", () => {
  assert.equal(
    pruneCheck(
      replacing("index.js", "export const load = () => import(`./leaf.js`);\n"),
    ).status,
    0,
  );
  [
    "export const load = (name) => import(`./${name}.js`);\n",
    'export const load = (name) => import("./" + name);\n',
  ].forEach((source) => {
    const dynamic = pruneCheck(replacing("index.js", source));
    assert.equal(dynamic.status, 1);
    assert.match(
      dynamic.stderr,
      /Dynamic import of no fixed module[^]*index\.js/u,
    );
  });
});

// Packs the package under umask 022 and unpacks the tarball into a temporary
// node_modules, where the workspace dependencies link to their built copies
// (the install step needs no network).
const installPackedPackage = (consumer: string) => {
  const packed = spawnSync(
    "sh",
    [
      "-c",
      'umask 022 && npm pack --json --ignore-scripts --pack-destination "$1"',
      "sh",
      consumer,
    ],
    {
      cwd: PACKAGE_ROOT,
      encoding: "utf8",
      maxBuffer: PROCESS_MAX_BUFFER_BYTES,
      timeout: PROCESS_TIMEOUT_MS,
    },
  );
  assert.equal(packed.status, 0, packed.stderr);
  const [{ filename }] = JSON.parse(packed.stdout) as [{ filename: string }];
  const installed = join(consumer, "node_modules", "@maiaos", "cli");
  mkdirSync(installed, { recursive: true });
  const unpacked = spawnSync(
    "tar",
    ["-xzf", join(consumer, filename), "--strip-components=1", "-C", installed],
    { encoding: "utf8", timeout: PROCESS_TIMEOUT_MS },
  );
  assert.equal(unpacked.status, 0, unpacked.stderr);
  const manifest = JSON.parse(
    readFileSync(join(installed, "package.json"), "utf8"),
  ) as { dependencies: Record<string, string> };
  Object.keys(manifest.dependencies).forEach((name) => {
    const link = join(consumer, "node_modules", name);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(realpathSync(join(PACKAGE_ROOT, "node_modules", name)), link);
  });
};

void test("a consumer imports and type-checks the packed library entry", () => {
  const consumer = mkdtempSync(join(tmpdir(), "maia-cli-consumer-"));
  try {
    installPackedPackage(consumer);
    const imported = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        'const library = await import("@maiaos/cli"); console.log(typeof library.makeCli, typeof library.runCli);',
      ],
      { cwd: consumer, encoding: "utf8", timeout: PROCESS_TIMEOUT_MS },
    );
    assert.equal(imported.status, 0, imported.stderr);
    assert.equal(imported.stdout.trim(), "function function");
    writeFileSync(
      join(consumer, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          module: "nodenext",
          moduleResolution: "nodenext",
          noEmit: true,
          skipLibCheck: false,
          strict: true,
          target: "es2023",
          types: [],
        },
        files: ["consumer.ts"],
      }),
    );
    writeFileSync(
      join(consumer, "consumer.ts"),
      'import { type CliDependencies, type CliIo, makeCli, runCli } from "@maiaos/cli";\nexport type Surface = [typeof makeCli, typeof runCli, CliDependencies, CliIo];\n',
    );
    const compiled = spawnSync(
      join(PACKAGE_ROOT, "node_modules", ".bin", "tsc"),
      ["--project", consumer, "--pretty", "false"],
      {
        cwd: consumer,
        encoding: "utf8",
        maxBuffer: PROCESS_MAX_BUFFER_BYTES,
        timeout: PROCESS_TIMEOUT_MS,
      },
    );
    assert.equal(compiled.error, undefined);
    // Declarations of other packages may fail under this strict setup; an error
    // in the consumer or inside this package counts.
    assert.deepEqual(
      compiled.stdout
        .split("\n")
        .filter(
          (line) =>
            line.includes("consumer.ts") ||
            line.includes("node_modules/@maiaos/cli/"),
        ),
      [],
    );
  } finally {
    rmSync(consumer, { force: true, recursive: true });
  }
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
  assert.ok(
    Math.abs(
      inventory.unpackedSize - CURRENT_PRODUCT_UNPACKED_REFERENCE_BYTES,
    ) <=
      Math.min(
        CURRENT_PRODUCT_UNPACKED_REFERENCE_BYTES * PACK_REVIEW_RELATIVE,
        PACK_REVIEW_ABSOLUTE_BYTES,
      ),
  );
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
      REFERENCE_ENTRY_DELTA +
      EVENTS_ENTRY_DELTA +
      TEAM_WORKSPACE_ENTRY_DELTA +
      AGENTS_ENTRY_DELTA +
      ROUTINE_ENTRY_DELTA +
      EXIT_ENTRY_DELTA +
      DASHBOARD_ENTRY_DELTA +
      ADDRESS_SPACE_ENTRY_DELTA +
      FLEET_ENTRY_DELTA +
      WAIT_ENTRY_DELTA +
      TERMINAL_KEYS_ENTRY_DELTA +
      SKILLS_ENTRY_DELTA +
      IMPORT_ENTRY_DELTA -
      OMITTED_BUILD_ENTRY_COUNT -
      PRUNED_LIBRARY_ENTRY_COUNT,
  );
});

void test("keeps the current standalone footprint within its ceiling", () => {
  const standalone = readFileSync(CLI_BIN_PATH);
  const standaloneText = standalone.toString("utf8");
  assert.ok(standalone.byteLength <= STANDALONE_CEILING_BYTES);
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
        path.includes("/sdk/dist/") ||
        path === "src/command-line/emit/output.ts",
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
