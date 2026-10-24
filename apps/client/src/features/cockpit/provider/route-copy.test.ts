import assert from "node:assert/strict";
import test from "node:test";

import { NodeRouteError } from "@maiaos/client-core/cockpit";

import { routeRefusal } from "./route-copy.ts";

void test("a refused target says whether no Node or two Nodes hold it, and what to do", () => {
  assert.equal(
    routeRefusal(
      new NodeRouteError({
        id: "session_a",
        kind: "session",
        reason: "unknown",
      }),
    ),
    "This Session isn’t on any Node shown here.",
  );
  assert.equal(
    routeRefusal(
      new NodeRouteError({
        id: "project_a",
        kind: "project",
        reason: "ambiguous",
      }),
    ),
    "Two Nodes use this Project ID, so Maia can’t tell which one you mean. Choose a single Node in Nodes first.",
  );
});
