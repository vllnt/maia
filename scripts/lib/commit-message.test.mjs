import assert from "node:assert/strict";
import test from "node:test";

import { descriptionTrailerValues, trailerValues } from "./commit-message.mjs";

const log = [
  [
    "feat: squashed (#1)",
    "",
    "* feat(cli): first",
    "",
    "Growth-Accepted: a new slice",
    "metrics-accepted : folded",
    "  across two lines",
    "",
    "* docs: later",
    "",
    "A body that wraps where the next line starts with",
    "Growth-Accepted: and reads as prose.",
    "",
    "  Growth-Accepted: indented",
    "",
    "Growth-Accepted:",
    "",
    "Metrics-Accepted:",
    "\ton the next line",
  ].join("\n"),
  "fix: GitHub writes no final newline\n\nGROWTH-ACCEPTED : last paragraph",
  "feat(cli): an earlier commit\n",
  "fix(cli): written on Windows\r\n\r\nGrowth-Accepted: crlf reason\r\n",
].join("\0");

void test("reads a key's trailers in every trailer paragraph of the log", () => {
  assert.deepEqual(trailerValues(log, "Growth-Accepted"), [
    "a new slice",
    "last paragraph",
    "crlf reason",
  ]);
  assert.deepEqual(trailerValues(log, "Metrics-Accepted"), [
    "folded across two lines",
    "on the next line",
  ]);
});

/**
 * A message as the merge queue writes it: each line wrapped at 72 characters,
 * word by word, with plain line breaks. This rule reproduced, byte for byte,
 * the first squash commit the queue wrote on main.
 * @param {string} message
 */
const wrapped = (message) =>
  message
    .split("\n")
    .flatMap((line) =>
      line.split(" ").reduce(
        (lines, word) => {
          const current = lines.at(-1) ?? "";
          return current === "" || current.length + 1 + word.length > 72
            ? [...lines.filter((kept) => kept !== ""), word]
            : [...lines.slice(0, -1), `${current} ${word}`];
        },
        [""],
      ),
    )
    .join("\n");

const growthReason =
  "a new slice across protocol, SDK, Node and CLI: the scheduler, its migration and the routine runs, which no smaller change can carry";
const steerReason =
  "package.pack.unpacked_bytes[@maiaos/node] S6n native steer: the two steer paths and the scheduler (+2,310 B)";
const mergeReason =
  "package.pack.bytes[@maiaos/protocol] B2 after the merge: 88 more request methods, each with one field: the exposure (+1,204 B)";
const queued = [
  "feat(node): a slice (#7)",
  "",
  "## What",
  "",
  "Note: a paragraph of prose that is long enough for the queue to wrap it onto a second line.",
  "",
  `Growth-Accepted: ${growthReason}`,
  `Metrics-Accepted: ${steerReason}`,
  `Metrics-Accepted: ${mergeReason}`,
  "Refs: #7",
].join("\n");

void test("reads a trailer the merge queue wrapped as it reads the one line", () => {
  const message = wrapped(queued);
  assert.ok(message.split("\n").every((line) => line.length <= 72));
  // The wrap leaves lines that start with a word and a colon without being
  // a key, and lines with a colon further in.
  assert.ok(message.includes("\nsteer: the two steer paths"));
  assert.ok(message.includes("\nmerge: 88 more request methods"));
  assert.match(message, /\nmerge: .* each with one field: the exposure/u);
  [queued, message].forEach((text) => {
    assert.deepEqual(trailerValues(text, "Growth-Accepted"), [growthReason]);
    assert.deepEqual(trailerValues(text, "Metrics-Accepted"), [
      steerReason,
      mergeReason,
    ]);
    assert.deepEqual(trailerValues(text, "Refs"), ["#7"]);
    assert.deepEqual(trailerValues(text, "Note"), [
      "a paragraph of prose that is long enough for the queue to wrap it onto a second line.",
    ]);
    assert.deepEqual(trailerValues(text, "steer"), []);
    assert.deepEqual(trailerValues(text, "merge"), []);
  });
});

void test("a wrapped paragraph of prose still holds no trailer", () => {
  const prose = wrapped(
    "The budget was discussed at length in the review, and the outcome is in the line\nGrowth-Accepted: which reads as prose here.",
  );
  assert.deepEqual(trailerValues(prose, "Growth-Accepted"), []);
});

void test("reads a description's trailers from its last paragraph alone, as GitHub stores it", () => {
  assert.deepEqual(
    descriptionTrailerValues(
      "Text.\r\n\r\nGrowth-Accepted: too early\r\n\r\n\t \r\nGrowth-Accepted: kept\r\n  wrapped\r\n\r\n",
      "growth-accepted",
    ),
    ["kept wrapped"],
  );
  assert.deepEqual(
    descriptionTrailerValues(
      "Growth-Accepted: a\n\nProse last.",
      "Growth-Accepted",
    ),
    [],
  );
  assert.deepEqual(descriptionTrailerValues("", "Growth-Accepted"), []);
});
