import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";

import { judge, models, tlcResult, withBug } from "./formal-models.mjs";

const held = tlcResult({
  status: 0,
  stdout: "Model checking completed. No error has been found.\n",
});
const violated = tlcResult({
  status: 12,
  stdout:
    "Error: Invariant InterruptAnswered is violated.\nError: The behavior up to this point is:\n",
});
const crashed = tlcResult({
  status: 150,
  stdout: "Error: Parsing or semantic analysis failed.\n",
});

void test("passes the model as the code stands only when every invariant held", () => {
  assert.equal(judge("model", undefined, held), undefined);
  assert.match(
    judge("model", undefined, violated) ?? "",
    /broke InterruptAnswered/u,
  );
  assert.match(judge("model", undefined, crashed) ?? "", /TLC did not finish/u);
});

void test("passes a replay only when it breaks the invariant that names its harm", () => {
  assert.equal(judge("replay", "InterruptAnswered", violated), undefined);
  assert.match(
    judge("replay", "InterruptAnswered", held) ?? "",
    /must break InterruptAnswered but held/u,
  );
  assert.match(
    judge("replay", "WorkerGoneOnForcedStop", violated) ?? "",
    /but broke InterruptAnswered/u,
  );
  assert.match(
    judge("replay", "InterruptAnswered", crashed) ?? "",
    /TLC did not finish/u,
  );
});

void test("does not take a clean exit without TLC's completion line as a pass", () => {
  assert.deepEqual(tlcResult({ status: 0, stdout: "" }), { kind: "failed" });
});

void test("switches each registered model's configuration to every replayed bug", () => {
  const switched = models.flatMap((model) => {
    const config = readFileSync(join(repositoryRoot, model.config), "utf8");
    return model.replays.map((replay) => ({
      bug: replay.bug,
      config: withBug(config, replay.bug),
    }));
  });
  assert.ok(switched.length > 0);
  switched.forEach(({ bug, config }) => {
    assert.match(config, new RegExp(`Bug = "${bug}"`, "u"));
  });
  assert.throws(
    () => withBug("CONSTANTS\n  MaxTime = 7\n", "x"),
    /Bug = "none"/u,
  );
});
