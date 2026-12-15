import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

import { commandOf, KPIS, parseArguments } from "./measure.mjs";
import {
  answerOf,
  itemText,
  processTree,
  resultOf,
  strayProcesses,
} from "./measure-node.mjs";

const here = dirname(fileURLToPath(import.meta.url));

/** A story's budgets. @param {string} story @returns {Record<string, number>} */
const budgetsOf = (story) => {
  /** @type {{ budgets: Record<string, number> }} */
  const yaml = parse(
    readFileSync(join(here, "stories", `${story}.yaml`), "utf8"),
  );
  return yaml.budgets;
};

void test("every KPI has a story of its name and budgets its stories hold", () => {
  const rules = Object.entries(KPIS).flatMap(([id, { budgets }]) => {
    assert.ok(Object.keys(budgetsOf(id)).length > 0, `no story ${id}`);
    return budgets;
  });
  assert.ok(rules.length >= Object.keys(KPIS).length);
  rules.forEach(({ budget, story }) => {
    assert.ok(budget in budgetsOf(story), `${story} has no budget ${budget}`);
  });
});

void test("the arguments take the KPI's defaults and refuse a bad value", () => {
  assert.deepEqual(parseArguments(["start-and-send"]).options, {
    idleSeconds: 60,
    runs: 20,
    sessions: [0, 1, 10, 16],
    warmup: 3,
  });
  assert.equal(
    parseArguments(["idle-footprint", "--sessions", "0,2", "--out", "/x"]).out,
    "/x",
  );
  assert.deepEqual(
    parseArguments(["idle-footprint", "--sessions", "0,2"]).options.sessions,
    [0, 2],
  );
  assert.throws(() => parseArguments(["nothing"]), /unknown KPI 'nothing'/u);
  assert.throws(
    () => parseArguments(["steer", "--runs", "0"]),
    /--runs takes a whole number, 1 or more/u,
  );
  assert.throws(
    () => parseArguments(["idle-footprint", "--sessions", "1,x"]),
    /--sessions/u,
  );
});

void test("the recorded command leaves out the output folder", () => {
  assert.equal(
    commandOf(["steer", "--out", "/private/folder", "--runs", "5"]),
    "node scripts/benchmarks/measure.mjs steer --runs 5",
  );
});

void test("a CLI body gives its inner result, and a refusal or text that is not JSON throws", () => {
  assert.deepEqual(
    resultOf(
      "maia x",
      0,
      '{"ok":true,"result":{"command":"x","result":{"id":"a"}}}',
    ),
    { id: "a" },
  );
  assert.deepEqual(resultOf("maia x", 0, '{"ok":true,"result":{"id":"a"}}'), {
    id: "a",
  });
  assert.throws(
    () =>
      resultOf(
        "maia x",
        75,
        '{"ok":false,"error":{"message":"Host cpu headroom refused"}}',
      ),
    /maia x exited 75: Host cpu headroom refused/u,
  );
  assert.throws(
    () => resultOf("maia x", 1, "crash"),
    /maia x exited 1 without JSON: crash/u,
  );
});

void test("an answer is an assistant message of the named turn whose text matches", () => {
  const record = {
    item: { kind: "message", role: "assistant", text: "Steered: go" },
    turnId: "turn_1",
  };
  assert.equal(answerOf()(record), true);
  assert.equal(
    answerOf("turn_1", (text) => text.startsWith("Steered:"))(record),
    true,
  );
  assert.equal(answerOf("turn_2")(record), false);
  assert.equal(
    answerOf()({ item: { kind: "message", role: "user", text: "x" } }),
    false,
  );
  assert.equal(
    itemText({
      item: { content: [{ text: "a" }, { image: "x" }, { text: "b" }] },
    }),
    "ab",
  );
  assert.equal(itemText({}), "");
});

/** A fake /proc: pid -> [parent, command line]. @param {Record<number, [number, string]>} processes */
const fakeProc = (processes) => {
  const root = mkdtempSync(join(tmpdir(), "measure-proc-"));
  Object.entries(processes).forEach(([pid, [parent, command]]) => {
    mkdirSync(join(root, pid));
    writeFileSync(
      join(root, pid, "stat"),
      `${pid} (no de) S ${String(parent)} 1 1 0`,
    );
    writeFileSync(join(root, pid, "cmdline"), command);
  });
  return root;
};

void test("the process tree follows parent IDs and a stray process names the root", (context) => {
  const proc = fakeProc({
    10: [1, "node"],
    11: [10, "worker /tmp/root-a/x"],
    12: [11, "agent"],
    13: [1, "other /tmp/root-b"],
  });
  context.after(() => {
    rmSync(proc, { force: true, recursive: true });
  });
  assert.deepEqual(processTree(10, proc).toSorted(), [10, 11, 12]);
  assert.deepEqual(processTree(12, proc), [12]);
  assert.deepEqual(strayProcesses("/tmp/root-a", proc), [11]);
  assert.deepEqual(strayProcesses("/tmp/none", proc), []);
});
