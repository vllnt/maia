import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import process from "node:process";
import test from "node:test";

const SCRIPTS = import.meta.dirname;
const RUNNER = join(SCRIPTS, "maestro.sh");
const FORM_TEXT = "MAIA_PAIR_FORM_TEXT=";

/** A simulator list with one iPhone, as `xcrun simctl list devices available` prints it. */
const FAKE_XCRUN = [
  "#!/bin/sh",
  "echo '    maia-ios-iphone (1A2B-3C4D) (Booted)'",
].join("\n");

/** A Maestro that records each call's arguments, one per line, then a `--` line; it fails its first call when asked. */
const FAKE_MAESTRO = [
  "#!/bin/sh",
  "calls=$(grep -c '^--$' \"$MAESTRO_LOG\")",
  'printf \'%s\\n\' "$@" >> "$MAESTRO_LOG"',
  'echo "--" >> "$MAESTRO_LOG"',
  '[ "${MAESTRO_FAIL_FIRST:-0}" = 1 ] && [ "$calls" -eq 0 ] && exit 1',
  "exit 0",
].join("\n");

/**
 * Reads the log of the fake Maestro as one entry per run: the flow and the
 * text the pairing form had to show.
 * @param {string} log
 */
const runsOf = (log) =>
  log
    .split("\n--\n")
    .filter(Boolean)
    .map((block) => {
      const lines = block.split("\n");
      return {
        flow: /([a-z-]+)\.yaml$/u.exec(lines.at(-1) ?? "")?.[1],
        form: lines
          .find((line) => line.startsWith(FORM_TEXT))
          ?.slice(FORM_TEXT.length),
      };
    });

/**
 * Runs maestro.sh for the iPhone against a fake Maestro.
 * @param {{ environment?: Record<string, string>; failFirst?: boolean; repeats: number }} options
 */
const runRunner = ({ environment = {}, failFirst = false, repeats }) => {
  const root = mkdtempSync(join(tmpdir(), "maestro-sh-"));
  try {
    const bin = join(root, "bin");
    mkdirSync(bin);
    [
      ["xcrun", FAKE_XCRUN],
      ["maestro", FAKE_MAESTRO],
    ].forEach(([name = "", body = ""]) => {
      writeFileSync(join(bin, name), `${body}\n`);
      chmodSync(join(bin, name), 0o755);
    });
    const log = join(root, "calls.log");
    writeFileSync(log, "");
    const result = spawnSync("sh", [RUNNER, "iphone", String(repeats)], {
      encoding: "utf8",
      env: {
        ...process.env,
        ...environment,
        ["MAESTRO_FAIL_FIRST"]: failFirst ? "1" : "0",
        ["MAESTRO_LOG"]: log,
        ["PATH"]: `${bin}${delimiter}${process.env.PATH ?? ""}`,
      },
    });
    return { runs: runsOf(readFileSync(log, "utf8")), status: result.status };
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** A Node and a plainly fake code, so the flows that pair run. */
const PAIRED = {
  ["MAIA_NODE_URL"]: "http://127.0.0.1:1",
  ["MAIA_PAIR_CODE"]: "fake-code",
  ["MAIA_SEND_TEXT"]: "hello",
  ["MAIA_SESSION_TITLE"]: "title",
};
const SHOWN = "Pairing code";
const NEVER_SHOWN = "the code was sent by an earlier run";

void test("maestro.sh lets only the first run that may pair send the code", () => {
  const { runs, status } = runRunner({
    environment: { ...PAIRED, ["MAIA_SKIP_BOOT"]: "1" },
    repeats: 2,
  });
  assert.equal(status, 0);
  assert.deepEqual(runs, [
    { flow: "pair-and-list", form: SHOWN },
    { flow: "pair-and-list", form: NEVER_SHOWN },
    { flow: "open-session", form: NEVER_SHOWN },
    { flow: "open-session", form: NEVER_SHOWN },
    { flow: "send-message", form: NEVER_SHOWN },
    { flow: "send-message", form: NEVER_SHOWN },
  ]);
});

void test("maestro.sh keeps the code unspent through the boot runs, which never send it", () => {
  const { runs } = runRunner({ environment: PAIRED, repeats: 2 });
  assert.deepEqual(runs.slice(0, 4), [
    { flow: "boot-not-paired", form: SHOWN },
    { flow: "boot-not-paired", form: SHOWN },
    { flow: "pair-and-list", form: SHOWN },
    { flow: "pair-and-list", form: NEVER_SHOWN },
  ]);
});

void test("maestro.sh counts a failed first run as the one that sent the code", () => {
  const { runs, status } = runRunner({
    environment: { ...PAIRED, ["MAIA_SKIP_BOOT"]: "1" },
    failFirst: true,
    repeats: 2,
  });
  assert.equal(status, 1, "the failed run still fails the whole run");
  assert.deepEqual(
    runs.map(({ form }) => form),
    [SHOWN, ...Array.from({ length: 5 }, () => NEVER_SHOWN)],
  );
});

void test("home.yaml waits for that text before it sends the code", () => {
  const home = readFileSync(
    join(SCRIPTS, "..", "maestro", "subflows", "home.yaml"),
    "utf8",
  );
  const guard = home.indexOf('visible: "${MAIA_PAIR_FORM_TEXT}"');
  assert.ok(guard > 0, "the form branch waits for MAIA_PAIR_FORM_TEXT");
  assert.ok(
    guard < home.indexOf("- runFlow: pair.yaml"),
    "and does so before pair.yaml sends the code",
  );
});
