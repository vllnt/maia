import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";

import { sandboxFixture, tearDown } from "./measure-node.mjs";
import { canaryBefore, prepare } from "./release-channels.mjs";

/**
 * The release-channels story's `prepare` against a registry that publishes
 * the next canary as soon as anything installs, with a nightly published
 * between two canaries: `pnpm` and `maia-node` stand-ins that log each
 * call to `calls` and answer from `published`.
 */
const scratch = mkdtempSync(join(tmpdir(), "maia-release-prepare-"));
test.after(() => {
  rmSync(scratch, { force: true, recursive: true });
});
const calls = join(scratch, "calls");
const published = join(scratch, "published");
const header = `#!/bin/sh\necho "$(basename "$0") $*" >> "${calls}"\nn=2; [ -f "${published}" ] && n=3\n`;
/** A stand-in program in the scratch folder. @param {string} name @param {string} body */
const program = (name, body) => {
  const path = join(scratch, name);
  writeFileSync(path, `${header}${body}`, { mode: 0o755 });
  return path;
};
program(
  "pnpm",
  `case "$3" in
  dist-tags) printf '{"canary":"0.1.0-canary.%s","latest":"0.1.0-canary.%s"}' "$n" "$n" ;;
  versions) printf '["0.1.0-canary.1","0.1.0-nightly.20261216.1","0.1.0-canary.2","0.1.0-canary.3"]' ;;
esac\n`,
);
const node = program(
  "maia-node",
  `case "$1 $2" in
  "release install") v="$3"; [ "$v" = canary ] && v="0.1.0-canary.$n"; : > "${published}"; printf '{"ok":true,"result":{"version":"%s"}}' "$v" ;;
  "release use") printf '{"ok":true,"result":{"applied":true}}' ;;
  "release status") printf '{"ok":true,"result":{"selected":{"version":"0.1.0-canary.1"}}}' ;;
esac\n`,
);

/** What one logged call did. @param {string} line */
const kindOf = (line) => {
  if (line.includes(" dist-tags ")) return "tags";
  if (line.includes(" versions ")) return "versions";
  return line.replace(/^maia-node (release \S+ \S+).*$/u, "$1");
};

/** Each kind of call in the order the stand-ins saw them, repeats merged. */
const order = () =>
  readFileSync(calls, "utf8")
    .trim()
    .split("\n")
    .map(kindOf)
    .filter((kind, index, all) => kind !== all[index - 1]);

void test("prepare installs the canary right after reading the dist-tags, then the canary before it, past a nightly", async () => {
  const fixture = await sandboxFixture({ cli: node, node });
  const path = process.env.PATH;
  process.env.PATH = `${scratch}:${String(path)}`;
  try {
    await prepare(fixture);
    /** @type {{ installs: Array<{ asked: string; version: string }>; older: string; tags: Record<string, { canary: string }> }} */
    const record = JSON.parse(
      readFileSync(join(fixture.root, "release-channels-run.json"), "utf8"),
    );
    assert.deepEqual(order().slice(0, 4), [
      "tags",
      "release install canary",
      "versions",
      "release install 0.1.0-canary.1",
    ]);
    assert.deepEqual(
      record.installs.map(({ asked }) => asked),
      ["0.1.0-canary.1", "canary"],
    );
    assert.equal(record.older, "0.1.0-canary.1");
    assert.equal(
      record.installs[1]?.version,
      record.tags["@maiaos/node"]?.canary,
    );
  } finally {
    process.env.PATH = path;
    await tearDown(fixture);
  }
});

void test("the canary before another skips nightlies, reads a package's one version as a list of one, and names none before the first", () => {
  const listed = [
    "0.1.0-canary.1",
    "0.1.0-nightly.20261216.1",
    "0.1.0-canary.2",
    "0.1.0-canary.2-rc",
  ];
  assert.equal(canaryBefore(listed, "0.1.0-canary.2"), "0.1.0-canary.1");
  assert.equal(canaryBefore(listed, "0.1.0-canary.1"), undefined);
  assert.equal(canaryBefore(listed, "0.1.0-canary.9"), undefined);
  assert.equal(canaryBefore("0.1.0-canary.1", "0.1.0-canary.1"), undefined);
  assert.equal(canaryBefore(undefined, "0.1.0-canary.1"), undefined);
});
