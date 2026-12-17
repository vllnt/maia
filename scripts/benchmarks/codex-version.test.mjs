import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import {
  HANG_PID,
  PLANTED,
  scrubbed,
  standIn,
  SWAP_LINE,
  SWAPPED_VERSION,
  UNBOUNDED,
} from "./codex-version.mjs";

/** @typedef {"bare" | "core" | "digits" | "long" | "old" | "silent" | "swapped"} Name */

/** A folder for a stand-in Codex, removed after the test. @param {(folder: string) => Promise<void> | void} body */
const inFolder = async (body) => {
  const folder = mkdtempSync(join(tmpdir(), "maia-codex-version-"));
  try {
    await body(folder);
  } finally {
    rmSync(folder, { force: true, recursive: true });
  }
};

/** A stand-in written as the runner writes it. @param {string} folder @param {Name} name */
const written = (folder, name) => {
  const path = join(folder, "codex");
  writeFileSync(path, standIn(name, folder), { mode: 0o700 });
  return path;
};

/** A stand-in run with `arguments_` to its end. @param {string} folder @param {Name} name @param {ReadonlyArray<string>} arguments_ */
const ran = (folder, name, arguments_) =>
  spawnSync(written(folder, name), arguments_, {
    encoding: "utf8",
    timeout: 20_000,
  });

/** Resolves once `ready` holds, and fails after `tries` checks 50 ms apart. @param {() => boolean} ready @param {number} tries @returns {Promise<void>} */
const waitFor = async (ready, tries = 100) => {
  if (ready()) return;
  assert.ok(tries > 0, "it never happened");
  await sleep(50);
  await waitFor(ready, tries - 1);
};

void test("the old stand-in reports codex-cli 0.0.1 and plants its value on standard error", async () => {
  await inFolder((folder) => {
    const { status, stderr, stdout } = ran(folder, "old", ["--version"]);
    assert.equal(status, 0);
    assert.equal(stdout, "codex-cli 0.0.1\n");
    assert.equal(stderr, `${PLANTED}\n`);
  });
});

void test("the bare stand-in prints an update notice holding the planted value, then a version on no line of Codex's own", async () => {
  await inFolder((folder) => {
    const { status, stderr, stdout } = ran(folder, "bare", ["--version"]);
    assert.equal(status, 0);
    assert.equal(
      stdout,
      `A new Codex release is available: ${PLANTED}\n0.200.0\n`,
    );
    assert.equal(stderr, "");
    assert.ok(
      stdout.split("\n").every((line) => !line.startsWith("codex-cli ")),
    );
  });
});

void test("each stand-in past the bound reports its version on Codex's own line and plants its value on standard error", async () => {
  await inFolder((folder) => {
    /** @type {ReadonlyArray<readonly ["digits" | "core" | "long", string]>} */ ([
      ["digits", "codex-cli 0.153.0+012345678901234567890123\n"],
      ["core", "codex-cli 100000.0.0\n"],
      ["long", "codex-cli 0.153.1-abcdefghijklmnopq\n"],
    ]).forEach(([name, line]) => {
      const { status, stderr, stdout } = ran(folder, name, ["--version"]);
      assert.equal(status, 0, name);
      assert.equal(stdout, line, name);
      assert.equal(stdout, `codex-cli ${UNBOUNDED[name]}\n`, name);
      assert.equal(stderr, `${PLANTED}\n`, name);
    });
  });
});

void test("the swapped stand-in appends a line to its own file during --version, then reports a supported version and plants its value", async () => {
  await inFolder((folder) => {
    const path = written(folder, "swapped");
    const before = readFileSync(path, "utf8");
    const { status, stderr, stdout } = spawnSync(path, ["--version"], {
      encoding: "utf8",
      timeout: 20_000,
    });
    assert.equal(status, 0);
    assert.equal(stdout, `codex-cli ${SWAPPED_VERSION}\n`);
    assert.equal(stderr, `${PLANTED}\n`);
    assert.equal(readFileSync(path, "utf8"), `${before}${SWAP_LINE}`);
  });
});

void test("a replaced stand-in answers every other call as the original does", async () => {
  await inFolder((folder) => {
    /** @type {ReadonlyArray<Name>} */ ([
      "bare",
      "digits",
      "core",
      "long",
      "old",
      "silent",
      "swapped",
    ]).forEach((name) => {
      const { status, stdout } = ran(folder, name, ["login", "status"]);
      assert.equal(status, 0, name);
      assert.equal(stdout, "Logged in using ChatGPT\n", name);
    });
  });
});

void test("the silent stand-in plants its value, names its process, prints no version and ends on SIGTERM while it waits", async () => {
  await inFolder(async (folder) => {
    const child = spawn(written(folder, "silent"), ["--version"], {
      stdio: "pipe",
    });
    const [printed, complained] = [
      child.stdout.toArray(),
      child.stderr.toArray(),
    ];
    const named = join(folder, HANG_PID);
    await waitFor(() => existsSync(named));
    assert.equal(readFileSync(named, "utf8"), String(child.pid));
    assert.equal(child.exitCode ?? "running", "running", "it still waits");
    child.kill("SIGTERM");
    const closed = await Promise.race([
      once(child, "close"),
      sleep(5000, undefined, { ref: false }),
    ]);
    assert.ok(Array.isArray(closed), "SIGTERM ended it within 5 s");
    assert.equal(Buffer.concat(await printed).toString("utf8"), "");
    assert.equal(
      Buffer.concat(await complained).toString("utf8"),
      `${PLANTED}\n`,
    );
  });
});

void test("a recorded body loses what a credential or proof key holds and keeps the rest", () => {
  const text = JSON.stringify({
    ok: true,
    result: { plan: { planId: "plan_1", proof: "p", token: "t" } },
  });
  assert.deepEqual(JSON.parse(scrubbed(text)), {
    ok: true,
    result: {
      plan: { planId: "plan_1", proof: "<redacted>", token: "<redacted>" },
    },
  });
  assert.equal(scrubbed(""), "");
  assert.equal(scrubbed("plain words"), "plain words");
});

void test("a recorded stream that is no JSON loses a bearer value and the home folder", () => {
  const bearer = ["fake", "bearer", "value"].join("-");
  const text = scrubbed(
    `maia: refused Bearer ${bearer} for ${homedir()}/codex\n`,
  );
  assert.ok(!text.includes(bearer), text);
  assert.ok(!text.includes(homedir()), text);
  assert.equal(text, "maia: refused Bearer <redacted> for $HOME/codex\n");
});
