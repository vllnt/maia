import assert from "node:assert/strict";
import test from "node:test";

import {
  doneLine,
  evaluateOutput,
  expectedLines,
  numberedLine,
} from "./dummy-session.mjs";

const id = "t1";
const identity = "4242.99";
const lines = 5;
const whole = expectedLines(id, lines, identity);
/** @param {ReadonlyArray<string | undefined>} rows */
const text = (rows) => `${rows.join("\n")}\n`;

void test("accepts a complete run", () => {
  assert.deepEqual(
    evaluateOutput(text(whole), { id, lines }, { final: true }),
    {
      detail: "5 lines and DONE",
      kind: "ok",
      seen: 5,
    },
  );
});

void test("accepts a run still in progress unless it must be final", () => {
  const partial = text(whole.slice(0, 3));
  assert.equal(
    evaluateOutput(partial, { id, lines }, { final: false }).kind,
    "ok",
  );
  assert.equal(
    evaluateOutput(partial, { id, lines }, { final: false }).seen,
    2,
  );
  assert.equal(
    evaluateOutput(partial, { id, lines }, { final: true }).kind,
    "incomplete",
  );
});

void test("names an empty read", () => {
  assert.equal(
    evaluateOutput("", { id, lines }, { final: false }).kind,
    "empty",
  );
});

void test("finds a hole, a repeat, a corrupt line and a cut", () => {
  const gap = [...whole.slice(0, 3), ...whole.slice(4)];
  assert.equal(
    evaluateOutput(text(gap), { id, lines }, { final: true }).kind,
    "gap",
  );
  const repeat = [...whole.slice(0, 3), whole[2], ...whole.slice(3)];
  assert.equal(
    evaluateOutput(text(repeat), { id, lines }, { final: true }).kind,
    "duplicate",
  );
  const corrupt = [...whole];
  corrupt[2] = `${numberedLine(id, 2).slice(0, -1)}0`;
  assert.equal(
    evaluateOutput(text(corrupt), { id, lines }, { final: true }).kind,
    "corrupt",
  );
  assert.equal(
    evaluateOutput(text(whole).slice(0, -8), { id, lines }, { final: true })
      .kind,
    "truncated",
  );
});

void test("finds a relaunched process by its identity", () => {
  const relaunched = [...whole.slice(0, -1), doneLine(id, lines, "7.7")];
  assert.equal(
    evaluateOutput(text(relaunched), { id, lines }, { final: true }).kind,
    "identity",
  );
});

void test("rejects output after DONE", () => {
  assert.equal(
    evaluateOutput(
      text([...whole, "L000006 x"]),
      { id, lines },
      { final: true },
    ).kind,
    "corrupt",
  );
});

void test("rejects a DONE that arrives before every line", () => {
  assert.equal(
    evaluateOutput(
      text([whole[0], whole.at(-1)]),
      { id, lines },
      { final: true },
    ).kind,
    "gap",
  );
});

void test("rejects a run whose line endings changed", () => {
  const crlf = text(whole).replaceAll("\n", "\r\n");
  const verdict = evaluateOutput(crlf, { id, lines }, { final: true });
  assert.equal(verdict.kind, "corrupt");
  assert.equal(crlf.length - text(whole).length, whole.length);
});

void test("compares the ID literally, not as a pattern", () => {
  const dotted = { id: "t.1", lines };
  const dottedRun = expectedLines(dotted.id, lines, identity);
  assert.equal(
    evaluateOutput(text(dottedRun), dotted, { final: true }).kind,
    "ok",
  );
  const altered = [dottedRun[0]?.replace("t.1", "tx1"), ...dottedRun.slice(1)];
  assert.equal(
    evaluateOutput(text(altered), dotted, { final: true }).kind,
    "corrupt",
  );
});

void test("rejects unterminated bytes after DONE while streaming and at the end", () => {
  const tail = `${text(whole)}x`;
  [false, true].forEach((final) => {
    assert.equal(
      evaluateOutput(tail, { id, lines }, { final }).kind,
      "corrupt",
    );
  });
});
