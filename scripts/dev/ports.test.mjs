import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import console from "node:console";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import { runIsolatedGit } from "../lib/process.mjs";

import {
  checkoutPortSlot,
  freePortSlot,
  hashedPortSlot,
  listPortSlots,
  portBlock,
  portSlotCount,
  printPorts,
} from "./ports.mjs";

void test("keeps every block apart and below the OS ephemeral ports", () => {
  assert.deepEqual(portBlock(0), {
    first: 20_000,
    last: 20_099,
    nodeLeaseRange: "20010-20099",
    slot: 0,
    webDevelopment: 20_002,
    webDevelopmentFront: 20_005,
    webE2e: 20_006,
  });
  const last = portBlock(portSlotCount - 1);
  assert.equal(last.last, 29_999);
  assert.ok(last.last < 30_000, "below Kubernetes' NodePort range");
  [-1, portSlotCount, 1.5, Number.NaN].forEach((slot) => {
    assert.throws(() => portBlock(slot), /outside 0-99/u);
  });
});

void test("takes the first free slot from the preferred one, wrapping", () => {
  assert.equal(freePortSlot(5, new Set()), 5);
  assert.equal(freePortSlot(5, new Set([5, 6])), 7);
  assert.equal(
    freePortSlot(portSlotCount - 1, new Set([portSlotCount - 1])),
    0,
  );
  const all = new Set(Array.from({ length: portSlotCount }, (_, slot) => slot));
  assert.throws(() => freePortSlot(0, all), /port blocks are taken/u);
});

void test("hashes a checkout's real path to one stable slot", (context) => {
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "maia-ports-")));
  context.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  const link = join(sandbox, "link");
  symlinkSync(sandbox, link, "dir");
  const slot = hashedPortSlot(sandbox);
  assert.equal(hashedPortSlot(link), slot);
  assert.ok(Number.isSafeInteger(slot) && slot >= 0 && slot < portSlotCount);
  assert.equal(checkoutPortSlot(sandbox), slot, "outside Git");
});

/** @param {string} root @param {ReadonlyArray<string>} arguments_ */
const git = (root, arguments_) =>
  runIsolatedGit({ arguments: arguments_, cwd: root });

/** @param {string} path */
const slotOfPath = (path) =>
  createHash("sha256").update(path).digest().readUInt32BE(0) % portSlotCount;

/**
 * A repository and plain worktrees of it, as `git worktree add` makes them,
 * whose paths all hash to the main checkout's slot.
 * @param {import("node:test").TestContext} context @param {number} count
 */
const collidingWorktrees = (context, count) => {
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "maia-ports-")));
  context.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  const main = join(sandbox, "repo");
  mkdirSync(main);
  [
    ["init", "--quiet", "--initial-branch=main"],
    ["config", "user.email", "tooling-test@example.invalid"],
    ["config", "user.name", "Maia tooling test"],
    ["commit", "--quiet", "--allow-empty", "--message", "fixture"],
  ].forEach((arguments_) => git(main, arguments_));
  const slot = slotOfPath(main);
  const worktrees = Array.from({ length: 20_000 }, (_, index) =>
    join(sandbox, `w${String(index)}`),
  )
    .filter((path) => slotOfPath(path) === slot)
    .slice(0, count);
  assert.equal(worktrees.length, count);
  worktrees.forEach((path) => {
    git(main, ["worktree", "add", "--quiet", "--detach", path]);
  });
  return { main, slot, worktrees };
};

void test("gives two plain worktrees whose paths hash to one slot blocks of their own", (context) => {
  const { main, slot, worktrees } = collidingWorktrees(context, 2);
  const [first = "", second = ""] = worktrees;
  const slots = [first, second].map((path) => checkoutPortSlot(path));
  assert.equal(new Set([slot, ...slots]).size, 3, "main's hashed slot stays");
  assert.deepEqual(
    [first, second].map((path) => checkoutPortSlot(path)),
    slots,
    "a later command reads the record",
  );
  assert.equal(checkoutPortSlot(main), slot, "main takes the slot it hashes");
  assert.equal(
    readFileSync(join(main, ".git", "maia-dev-ports.json"), "utf8"),
    `${JSON.stringify({ portSlot: slot })}\n`,
  );
  assert.deepEqual(
    new Map(listPortSlots(second).map((entry) => [entry.path, entry.slot])),
    new Map([
      [first, slots[0]],
      [main, slot],
      [second, slots[1]],
    ]),
  );
  git(main, ["worktree", "remove", first]);
  assert.deepEqual(
    listPortSlots(main).map((entry) => entry.slot),
    [slot, slots[1]],
    "removing the worktree frees its slot, and main comes first",
  );
});

void test("keeps first uses that run at once apart", async (context) => {
  const { slot, worktrees } = collidingWorktrees(context, 6);
  const module = fileURLToPath(new URL("ports.mjs", import.meta.url));
  const script = `const { checkoutPortSlot } = await import(${JSON.stringify(module)}); console.log(checkoutPortSlot(process.argv[1]));`;
  const slots = await Promise.all(
    worktrees.map(async (path) => {
      const child = spawn(
        process.execPath,
        ["--input-type=module", "--eval", script, path],
        { stdio: ["ignore", "pipe", "inherit"] },
      );
      /** @type {Array<string>} */
      const output = [];
      child.stdout.on("data", (chunk) => output.push(String(chunk)));
      await once(child, "close");
      return Number(output.join("").trim());
    }),
  );
  assert.equal(new Set([slot, ...slots]).size, 7, slots.join(","));
});

void test("takes over a lock a dead process left, and lists the blocks", (context) => {
  const { main, slot, worktrees } = collidingWorktrees(context, 1);
  const [worktree = ""] = worktrees;
  const lock = join(main, ".git", "maia-dev-ports.lock");
  mkdirSync(lock);
  const past = new Date(Date.now() - 60_000);
  utimesSync(lock, past, past);
  const first = checkoutPortSlot(main);
  assert.equal(
    first,
    (slot + 1) % portSlotCount,
    "the slot a worktree without a record hashes to stays reserved",
  );
  assert.equal(existsSync(lock), false);
  /** @type {Array<unknown>} */
  const printed = [];
  context.mock.method(console, "info", (/** @type {unknown} */ line) => {
    printed.push(line);
  });
  printPorts(worktree, true);
  assert.deepEqual(JSON.parse(String(printed[0])), [
    { current: false, path: main, ports: portBlock(first) },
    { current: true, path: worktree, ports: portBlock(slot) },
  ]);
});
