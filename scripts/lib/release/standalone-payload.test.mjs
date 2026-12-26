import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  formatPayloadSizes,
  parsePayloadSizes,
  payloadSizesSchema,
  readPayloadSizes,
} from "./standalone-payload.mjs";

/** @param {string | Buffer} content */
const digest = (content) => createHash("sha256").update(content).digest("hex");
const text = "x".repeat(1234);
const sizes = {
  fileBytes: 1234,
  loaderBytes: 34,
  payloadBytes: 900,
  sha256: digest(text),
};

void test("reads back the sizes it formats", () => {
  assert.deepEqual(parsePayloadSizes(formatPayloadSizes(sizes)), sizes);
});

const reject = (/** @type {unknown} */ value) =>
  parsePayloadSizes(typeof value === "string" ? value : JSON.stringify(value));

void test("rejects text that is not a sizes record", () => {
  assert.equal(reject("{"), "is not JSON");
  [
    "null",
    [],
    { ...sizes },
    { ...sizes, schema: "other" },
    { ...sizes, payloadBytes: 0, schema: payloadSizesSchema },
    { ...sizes, loaderBytes: 1.5, schema: payloadSizesSchema },
    { ...sizes, payloadBytes: "900", schema: payloadSizesSchema },
    { ...sizes, schema: payloadSizesSchema, sha256: "abc" },
    { ...sizes, schema: payloadSizesSchema, sha256: undefined },
  ].forEach((value) => {
    assert.match(
      String(reject(value)),
      /does not hold maia\.standalone-payload\/v1/u,
    );
  });
});

void test("rejects counts that do not add up to the file", () => {
  const counts = { fileBytes: 1234, loaderBytes: 1, payloadBytes: 1 };
  assert.match(
    String(parsePayloadSizes(formatPayloadSizes({ ...sizes, ...counts }))),
    /do not add up/u,
  );
  assert.match(
    String(
      parsePayloadSizes(formatPayloadSizes({ ...sizes, fileBytes: 1235 })),
    ),
    /do not add up/u,
  );
});

/**
 * @param {Readonly<Record<string, unknown>>} recorded
 * @param {string} content
 */
const readBack = (recorded, content) => {
  const directory = mkdtempSync(join(tmpdir(), "maia-payload-"));
  try {
    const executable = join(directory, "tool.mjs");
    const sidecar = join(directory, "tool.payload.meta.json");
    writeFileSync(executable, content);
    writeFileSync(sidecar, formatPayloadSizes({ ...sizes, ...recorded }));
    return readPayloadSizes(executable, sidecar);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

void test("reads the sizes of the executable they describe", () => {
  assert.deepEqual(readBack({}, text), sizes);
});

void test("refuses sizes of another build, however they add up", () => {
  const another = /describes another build/u;
  assert.match(
    String(readBack({}, "y".repeat(1234))),
    another,
    "a file of the same length is another build",
  );
  assert.match(
    String(readBack({ fileBytes: 5, loaderBytes: 1, payloadBytes: 1 }, text)),
    another,
    "counts that add up but are not the file's length are false",
  );
});
