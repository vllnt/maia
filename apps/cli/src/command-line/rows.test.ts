import assert from "node:assert/strict";
import test from "node:test";

import { formatRows, withNextPage } from "./rows.js";

void test("a table aligns tab-separated cells under a header with two spaces and no borders", () => {
  assert.equal(
    formatRows(
      [
        ["session_1", "running", "Fix the build"],
        ["session_22", "idle", ""],
      ],
      (row) => row.join("\t"),
      { empty: "No Sessions.", headers: ["SESSION", "STATE", "TITLE"] },
    ),
    "SESSION     STATE    TITLE\nsession_1   running  Fix the build\nsession_22  idle\n",
  );
});

void test("an empty table prints its message, and a page names where the next starts", () => {
  assert.equal(
    formatRows([], String, { empty: "No Sessions.", headers: ["SESSION"] }),
    "No Sessions.\n",
  );
  assert.equal(withNextPage("a\n", "7"), "a\nnext: --after 7\n");
  assert.equal(withNextPage("a\n"), "a\n");
});
