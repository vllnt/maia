import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";

import { ran } from "./release-record-refusals.mjs";

/**
 * The release-record-refusals runner on a stand-in `maia-node`: a script
 * that logs, before each command, the home's restore point (its text and
 * link count) and its update records, sorted by name (each name, kind,
 * link count and id), then answers as a Node would: `release update` writes a restore
 * point and an update record, `release status` fails as `release_failed`
 * with exit 70 while a second record is there, and every other command
 * succeeds. So the test proves each planted file is wrong in one way and
 * alone, and the home is as the setup left it afterwards.
 *
 * @typedef {{ id?: string; kind: string; links: number; name: string }} Listed
 * @typedef {{ arguments: string[]; point: { links: number; text: string }; records: Listed[] }} Call
 */

const STAND_IN = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2).filter((each) => each !== "--json");
const home = process.env.MAIA_HOME;
const point = path.join(home, ".restore-point");
const updates = path.join(home, "updates");
const listed = (name) => {
  const where = path.join(updates, name);
  const info = fs.lstatSync(where);
  const id = JSON.parse(fs.readFileSync(where, "utf8")).id;
  return { id, kind: info.isSymbolicLink() ? "link" : "file", links: info.nlink, name };
};
const records = fs.existsSync(updates) ? fs.readdirSync(updates).sort().map(listed) : [];
const pointNow = fs.existsSync(point)
  ? { links: fs.lstatSync(point).nlink, text: fs.readFileSync(point, "utf8") }
  : undefined;
fs.appendFileSync(path.join(home, "..", "calls.jsonl"), JSON.stringify({ arguments: args, point: pointNow, records }) + "\\n");
const reply = (result) => process.stdout.write(JSON.stringify({ ok: true, result }) + "\\n");
const [, verb, version] = args;
if (verb === "install") {
  fs.mkdirSync(path.join(home, "versions", version), { recursive: true });
  reply({ command: "release.install", pruned: { failed: [], kept: [], removed: [] }, version });
} else if (verb === "use") {
  fs.writeFileSync(path.join(home, "selected"), version);
  reply({ applied: true, command: "release.use" });
} else if (verb === "update") {
  const from = fs.readFileSync(path.join(home, "selected"), "utf8");
  fs.writeFileSync(point, "databases=0\\nrelease=" + from + "\\nto=" + version + "\\nstate=/fake/state\\nend\\n", { mode: 0o600 });
  fs.mkdirSync(updates, { recursive: true });
  fs.writeFileSync(path.join(updates, "${"a".repeat(32)}.json"), JSON.stringify({ id: "${"a".repeat(32)}", phase: "selected", to: version }) + "\\n", { mode: 0o600 });
  fs.writeFileSync(path.join(home, "selected"), version);
  reply({ applied: true, command: "release.update", to: version });
} else if (records.length > 1) {
  process.stderr.write(JSON.stringify({ error: { code: "release_failed", message: "planted", retryable: false }, ok: false }) + "\\n");
  process.exit(70);
} else {
  reply({ command: "release.status", installed: fs.readdirSync(path.join(home, "versions")).sort() });
}
`;

const OLDEST = "0.1.0-canary.1";
const MIDDLE = "0.1.0-canary.2";
const TARGET = "0.1.0-canary.3";
const OWN_ID = "a".repeat(32);
const PLANTED_ID = "5eed".repeat(8);
const WRITTEN = `databases=0\nrelease=${OLDEST}\nto=${TARGET}\nstate=/fake/state\nend\n`;
const OWN = { id: OWN_ID, kind: "file", links: 1, name: `${OWN_ID}.json` };

/** The restore point the update wrote, alone. */
const SOLE = { links: 1, text: WRITTEN };

/** A fixture in `root` whose `maia-node` is the stand-in. @param {string} root */
const standInFixture = (root) => {
  const bin = join(root, "bin");
  const home = join(root, "maia-home");
  mkdirSync(bin);
  mkdirSync(home);
  writeFileSync(join(bin, "maia-node"), STAND_IN, { mode: 0o700 });
  return /** @type {import("../harness/measure-node.mjs").Guarded} */ (
    /** @type {unknown} */ ({
      bin,
      environment: {
        ["HOME"]: root,
        ["MAIA_HOME"]: home,
        ["PATH"]: "/usr/bin:/bin",
      },
      repository: root,
      root,
    })
  );
};

/** The calls the stand-in logged in `root`, and what `root` and its home hold. @param {string} root */
const heldIn = (root) => {
  const home = join(root, "maia-home");
  const calls = readFileSync(join(root, "calls.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => {
      /** @type {Call} */
      const call = JSON.parse(line);
      return call;
    });
  return {
    calls,
    held: {
      home: readdirSync(home).toSorted(),
      point: readFileSync(join(home, ".restore-point"), "utf8"),
      root: readdirSync(root).toSorted(),
      updates: readdirSync(join(home, "updates")),
    },
  };
};

/**
 * The runner on a fixture whose `maia-node` is the stand-in: its record,
 * the calls the stand-in logged and what the home and the fixture's root
 * hold after it; the folder goes after.
 */
const ranOnStandIn = async () => {
  const root = mkdtempSync(join(tmpdir(), "maia-release-record-refusals-"));
  try {
    const run = await ran(standInFixture(root), {
      middle: MIDDLE,
      oldest: OLDEST,
      target: TARGET,
    });
    return { ...heldIn(root), run };
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** `WRITTEN` with `extra` on its own line right after the line that starts `after`. @param {string} after @param {string} extra */
const beside = (after, extra) =>
  WRITTEN.replace(
    new RegExp(`^(${after}.*)$`, "mu"),
    (line) => `${line}\n${extra}`,
  );

/** `release install <version>`, as a step's arguments join. @param {string} version */
const install = (version) => `release install ${version}`;

/** Each step the runner must record, in order: its command and its case. */
const STEPS = [
  [install(OLDEST), undefined],
  [`release use ${OLDEST} --profile default --yes`, undefined],
  [install(MIDDLE), undefined],
  [`release update ${TARGET} --profile default --yes`, undefined],
  ["release status", undefined],
  [install(MIDDLE), "the middle release again"],
  [install(TARGET), "a restore point another hard link names"],
  [install(TARGET), "a restore point one byte over 64 KiB"],
  [install(TARGET), "a restore point naming release= twice"],
  [install(TARGET), "a restore point naming to= twice"],
  [install(TARGET), "a restore point spelling a key in capitals"],
  [install(TARGET), "a restore point spelling a key in full-width letters"],
  [install(TARGET), "a restore point with spaces around a key"],
  [install(TARGET), "a restore point ending before its target"],
  [install(TARGET), "a restore point with two end lines"],
  [install(TARGET), "a restore point with a line after its end line"],
  ["release status", "an update record that is a symbolic link"],
  [install(TARGET), "an update record that is a symbolic link"],
  ["release status", "an update record another hard link names"],
  [install(TARGET), "an update record another hard link names"],
  [install(TARGET), "the control"],
];

/** The planted update record, as the stand-in lists it. @param {string} kind @param {number} links */
const plantedRecord = (kind, links) => ({
  id: PLANTED_ID,
  kind,
  links,
  name: `${PLANTED_ID}.json`,
});

/**
 * What the stand-in saw from the reinstall of the middle release on, the
 * restore point a byte over 64 KiB aside: the restore point and the update
 * records, with one thing wrong at each planted case and nothing at the
 * reinstall and the control.
 */
const SEEN = [
  [SOLE, [OWN]],
  [{ links: 2, text: WRITTEN }, [OWN]],
  [{ links: 1, text: beside("release=", `release=${OLDEST}`) }, [OWN]],
  [{ links: 1, text: beside("to=", `to=${TARGET}`) }, [OWN]],
  [{ links: 1, text: beside("release=", `RELEASE=${OLDEST}`) }, [OWN]],
  [
    {
      links: 1,
      text: beside(
        "release=",
        `\u{FF52}\u{FF45}\u{FF4C}\u{FF45}\u{FF41}\u{FF53}\u{FF45}=${OLDEST}`,
      ),
    },
    [OWN],
  ],
  [{ links: 1, text: beside("release=", ` release = ${OLDEST}`) }, [OWN]],
  [
    {
      links: 1,
      text: `databases=0\nrelease=${OLDEST}\nstate=/fake/state\nend\nto=${TARGET}\n`,
    },
    [OWN],
  ],
  [{ links: 1, text: `${WRITTEN}end\n` }, [OWN]],
  [{ links: 1, text: `${WRITTEN}note=after the end line\n` }, [OWN]],
  [SOLE, [plantedRecord("link", 1), OWN]],
  [SOLE, [plantedRecord("link", 1), OWN]],
  [SOLE, [plantedRecord("file", 2), OWN]],
  [SOLE, [plantedRecord("file", 2), OWN]],
  [SOLE, [OWN]],
];

const { calls, held, run } = await ranOnStandIn();

void test("the runner runs the setup, the middle release again, each planted case and the control, in order", () => {
  assert.deepEqual(
    run.steps.map((step) => [
      step.arguments.join(" "),
      "case" in step ? step.case : undefined,
    ]),
    STEPS,
  );
});

void test("the runner records a refused status with its exit code, and versions/ after each step past the setup", () => {
  assert.deepEqual(
    run.steps.flatMap((step) =>
      "exit" in step && step.exit !== 0 ? [[step.exit, step.case]] : [],
    ),
    [
      [70, "an update record that is a symbolic link"],
      [70, "an update record another hard link names"],
    ],
  );
  assert.ok(run.steps.slice(5).every((step) => "versions" in step));
});

void test("each planted restore point and update record is wrong in one way, and stands alone", () => {
  const overBound = calls[7]?.point.text ?? "";
  assert.equal(Buffer.byteLength(overBound), 65_537);
  assert.ok(overBound.startsWith(WRITTEN));
  assert.match(overBound.slice(WRITTEN.length), /^\n+$/u);
  assert.deepEqual(
    calls
      .slice(5)
      .filter((_, index) => index !== 2)
      .map(({ point, records }) => [point, records]),
    SEEN,
  );
});

void test("the runner puts the home back as the setup left it", () => {
  assert.deepEqual(held, {
    home: [".restore-point", "selected", "updates", "versions"],
    point: WRITTEN,
    root: ["bin", "calls.jsonl", "maia-home"],
    updates: [`${OWN_ID}.json`],
  });
});
