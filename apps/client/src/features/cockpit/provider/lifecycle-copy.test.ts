import assert from "node:assert/strict";
import test from "node:test";

import { CockpitError } from "@maiaos/client-core/cockpit";

import { LIFECYCLE_COPY, refusal } from "./lifecycle-copy.ts";

void test("a refused lifecycle action shows the Node's reason, else a next step", () => {
  const refused = new CockpitError({
    code: "storage_conflict",
    detail: "The Session changed; open it again.",
    message: "The Node refused this request.",
    operation: "session.archive",
    reason: "refused",
  });
  assert.equal(
    refusal("archive", refused),
    "Couldn’t archive. The Session changed; open it again.",
  );
  const offline = new CockpitError({
    message: "The Node did not answer.",
    operation: "session.stop",
    reason: "offline",
  });
  assert.equal(refusal("stop", offline), "Couldn’t stop. Try again.");
  assert.equal(LIFECYCLE_COPY.stop.done, "Stopped.");
});
