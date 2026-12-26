import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import { expect, test } from "vitest";

import { runBoundedProcess } from "./process-tree.mjs";

const descendantSource = "setInterval(() => {}, 1000);";

/** @param {string} processIdentifierPath */
const makeParentSource = (processIdentifierPath) =>
  [
    'const { spawn } = require("node:child_process");',
    'const { writeFileSync } = require("node:fs");',
    `const child = spawn(process.execPath, ["-e", ${JSON.stringify(descendantSource)}], { stdio: "ignore" });`,
    `writeFileSync(${JSON.stringify(processIdentifierPath)}, String(child.pid));`,
    "setInterval(() => {}, 1000);",
  ].join("\n");

/** @param {string} root @param {string} processIdentifierPath */
const runDeadlineFixture = (root, processIdentifierPath) =>
  Effect.runPromise(
    runBoundedProcess({
      arguments: ["-e", makeParentSource(processIdentifierPath)],
      command: process.execPath,
      cwd: root,
      deadlineMilliseconds: 1000,
      environment: { ...process.env },
      stdio: "ignore",
    }),
  );

/** @param {number} processIdentifier */
const requireMissingProcess = (processIdentifier) =>
  Effect.try({
    catch: (error) =>
      error instanceof Error ? error : new Error(String(error)),
    try: () => {
      try {
        process.kill(processIdentifier, 0);
      } catch (error) {
        if (Predicate.isObject(error) && error.code === "ESRCH") return;
        throw error;
      }
      throw new Error(`Descendant ${String(processIdentifier)} is still live.`);
    },
  }).pipe(Effect.retry({ schedule: Schedule.spaced(20), times: 100 }));

test("kills a real descendant when the process-tree deadline wins", async () => {
  const root = mkdtempSync(join(tmpdir(), "maia-process-tree-"));
  const processIdentifierPath = join(root, "descendant.pid");

  try {
    const result = await runDeadlineFixture(root, processIdentifierPath);
    expect(result.timedOut).toBe(true);

    const processIdentifier = Number(
      readFileSync(processIdentifierPath, "utf8"),
    );
    expect(Number.isSafeInteger(processIdentifier)).toBe(true);
    await Effect.runPromise(requireMissingProcess(processIdentifier));
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
