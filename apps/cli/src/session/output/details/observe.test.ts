import assert from "node:assert/strict";
import test from "node:test";

import { observed } from "../../testing/observation.js";

import { formatDuration, formatSessionObservation } from "./observe.js";

void test("session observe prints one scannable line per Session", () => {
  assert.equal(
    formatSessionObservation(observed),
    [
      "observed 2026-09-29T20:45:08.000Z\tstall-after=180s",
      "session_live\tstalled\tcodex-cli\tstalled\tturn=turn_01\telapsed=4m20s\tidle=4m05s\tevents=42\tlast=item/started:commandExecution\tdeclined=1\tcpu=1s\trss=200MiB\tprocs=n/a",
      "session_parked\t-\tnot-live",
      "",
    ].join("\n"),
  );
  assert.equal(
    formatSessionObservation({ ...observed, items: [] }).split("\n")[1],
    "No live sessions.",
  );
  assert.deepEqual([850, 12_400, 184_000, 3_720_000].map(formatDuration), [
    "850ms",
    "12s",
    "3m04s",
    "1h02m",
  ]);
});
