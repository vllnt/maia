import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import console from "node:console";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import { runIsolatedGit } from "../../lib/process.mjs";

import {
  checkoutPortSlot,
  freePortSlot,
  gitDirectories,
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
 * A repository whose `add` makes plain worktrees, as `git worktree add` does,
 * at paths that all hash to the main checkout's slot.
 * @param {import("node:test").TestContext} context
 * @param {ReadonlyArray<string>} [initialize] more `git init` arguments
 */
const collidingRepository = (context, initialize = []) => {
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "maia-ports-")));
  context.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  const main = join(sandbox, "repo");
  mkdirSync(main);
  [
    ["init", "--quiet", "--initial-branch=main", ...initialize],
    ["config", "user.email", "tooling-test@example.invalid"],
    ["config", "user.name", "Maia tooling test"],
    ["commit", "--quiet", "--allow-empty", "--message", "fixture"],
  ].forEach((arguments_) => git(main, arguments_));
  const slot = slotOfPath(main);
  const paths = Array.from({ length: 20_000 }, (_, index) =>
    join(sandbox, `w${String(index)}`),
  ).filter((path) => slotOfPath(path) === slot);
  return {
    add: () => {
      const path = paths.shift() ?? "";
      git(main, ["worktree", "add", "--quiet", "--detach", path]);
      return path;
    },
    main,
    sandbox,
    slot,
  };
};

void test("gives two plain worktrees whose paths hash to one slot blocks of their own", (context) => {
  const { add, main, slot } = collidingRepository(context);
  const [first, second] = [add(), add()];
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

/**
 * One process per worktree that loads the module, says so, and spins until
 * the `start` directory exists, so all reach their first use in one instant.
 * @param {ReadonlyArray<string>} worktrees @param {string} start
 */
const startFirstUses = (worktrees, start) => {
  const module = fileURLToPath(new URL("ports.mjs", import.meta.url));
  const script = `import { existsSync } from "node:fs";
    const { checkoutPortSlot } = await import(${JSON.stringify(module)});
    console.log("loaded");
    while (!existsSync(${JSON.stringify(start)})) {}
    console.log(checkoutPortSlot(process.argv[1]));`;
  return worktrees.map((path) => {
    const child = spawn(
      process.execPath,
      ["--input-type=module", "--eval", script, path],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    /** @type {Array<string>} */
    const output = [];
    child.stdout.on("data", (chunk) => output.push(String(chunk)));
    return { child, output };
  });
};

void test("keeps first uses that run at once apart", async (context) => {
  const { add, sandbox, slot } = collidingRepository(context);
  const start = join(sandbox, "start");
  const children = startFirstUses(Array.from({ length: 6 }, add), start);
  await Promise.all(children.map(({ child }) => once(child.stdout, "data")));
  mkdirSync(start);
  const slots = await Promise.all(
    children.map(async ({ child, output }) => {
      const [code] = /** @type {[number | null]} */ (
        await once(child, "close")
      );
      assert.equal(code, 0);
      return Number(output.join("").trim().split("\n").at(-1));
    }),
  );
  assert.equal(new Set([slot, ...slots]).size, 7, slots.join(","));
});

void test("takes over a lock a dead process left, and lists the blocks", (context) => {
  const { add, main, slot } = collidingRepository(context);
  const worktree = add();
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

void test("counts the main checkout whose Git folder has another name", (context) => {
  const { add, main, sandbox, slot } = collidingRepository(context, [
    "--separate-git-dir",
    join(realpathSync(tmpdir()), `maia-ports-store-${String(process.pid)}`),
  ]);
  const store = String(gitDirectories(main)?.shared);
  context.after(() => {
    rmSync(store, { force: true, recursive: true });
  });
  assert.notEqual(store, join(sandbox, "repo", ".git"));
  assert.equal(checkoutPortSlot(main), slot);
  assert.notEqual(checkoutPortSlot(add()), slot);
});

void test("finds a worktree that Git names by a relative path", (context) => {
  const { add, main, slot } = collidingRepository(context);
  const worktree = add();
  const own = String(gitDirectories(worktree)?.own);
  writeFileSync(
    join(own, "gitdir"),
    `${relative(own, join(worktree, ".git"))}\n`,
  );
  assert.deepEqual(
    listPortSlots(main).map((entry) => entry.path),
    [main, worktree],
  );
  assert.equal(checkoutPortSlot(main), (slot + 1) % portSlotCount);
});

void test("keeps the hashed slot of a dev worktree older than port slots", (context) => {
  const { add, main, slot } = collidingRepository(context);
  assert.equal(checkoutPortSlot(main), slot);
  const older = add();
  const own = String(gitDirectories(older)?.own);
  writeFileSync(
    join(own, "maia-dev-isolation.json"),
    JSON.stringify({ name: "older", schemaVersion: 1 }),
  );
  assert.equal(
    checkoutPortSlot(older),
    slot,
    "a dev worktree whose isolation predates port slots",
  );
  assert.equal(existsSync(join(own, "maia-dev-ports.json")), false);
});

void test("keeps the hashed slot under a Git folder it cannot write", (context) => {
  const { add, main, slot } = collidingRepository(context);
  const locked = add();
  const shared = join(main, ".git");
  chmodSync(shared, 0o555);
  try {
    assert.equal(
      checkoutPortSlot(locked),
      process.getuid?.() === 0 ? (slot + 1) % portSlotCount : slot,
    );
  } finally {
    chmodSync(shared, 0o755);
  }
});
