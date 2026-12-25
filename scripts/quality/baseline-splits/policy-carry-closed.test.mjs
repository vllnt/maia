import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";
import { runGit } from "../change-scope.mjs";

import { codeAround, policyPath } from "./policy-carry.mjs";
import { original } from "./testing/fixture.mjs";
import {
  adapter,
  findingsOf,
  heads,
  policyText,
} from "./testing/policy-fixture.mjs";

const listed = [adapter([original])];
const around = `${policyPath}: the change edits the code around the list of adapters`;

/**
 * A git whose `command` call comes back as `change` alters it; every other
 * call is real.
 * @param {string} command
 * @param {Partial<ReturnType<import("./baseline-splits.mjs").Git>>} change
 * @returns {import("./baseline-splits.mjs").Git}
 */
const failing = (command, change) => (root, arguments_) => {
  const run = runGit(root, arguments_);
  return arguments_[0] === command ? { ...run, ...change } : run;
};

const refused = { status: 128, stdout: "" };
const stopped = { signal: "SIGKILL" };

/** The one finding of a change. @param {import("./testing/policy-fixture.mjs").Change} change */
const onlyFinding = async (change) => {
  const found = await findingsOf(change);
  assert.equal(found.length, 1);
  return found[0] ?? "";
};

void test("a widened isAllowedCapability fails, whatever its data holds", async () => {
  assert.deepEqual(
    await heads(
      findingsOf({
        after: policyText(listed).replace("?? false", "?? true"),
        before: listed,
      }),
    ),
    [around],
  );
});

void test("an allowance added beside the list fails", async () => {
  assert.deepEqual(
    await heads(
      findingsOf({
        after: `${policyText(listed)}allowances.set("x.ts", new Set(["a/b"]));\n`,
        before: listed,
      }),
    ),
    [around],
  );
});

void test("a comment or a new layout outside the list is no change", async () => {
  assert.deepEqual(
    await findingsOf({
      after: policyText(listed).replace(
        "export const effectBoundariesPolicy",
        "// A note.\nexport   const   effectBoundariesPolicy",
      ),
      before: listed,
    }),
    [],
  );
});

void test("a list that runs code fails, as the code around it cannot be compared", async () => {
  const text = policyText(listed).replace(
    `"files":["${original}"]`,
    `"files":(() => ["${original}"])()`,
  );
  assert.notEqual(text, policyText(listed));
  assert.deepEqual(await heads(findingsOf({ after: text, before: listed })), [
    `${policyPath}: the list of adapters is not plain data in the tree, so the code around it cannot be compared with the base's`,
  ]);
});

void test("the policy in the tree is plain data, and only code changes its code", () => {
  const text = readFileSync(join(repositoryRoot, policyPath), "utf8");
  const code = codeAround(text);
  assert.ok(code?.includes("isAllowedCapability"));
  assert.equal(
    codeAround(
      text.replace(
        /"services\/node\/src\/events\/append\.ts"/u,
        '"services/node/src/events/other.ts"',
      ),
    ),
    code,
  );
  assert.notEqual(codeAround(text.replace("?? false", "?? true")), code);
});

void test("a policy that cannot be read fails closed", async () => {
  assert.match(
    await onlyFinding({
      after: "export const effectBoundariesPolicy = {",
      before: listed,
    }),
    /the tree's policy cannot be read \(/u,
  );
});

void test("a policy the base lacks has nothing to widen", async () => {
  assert.deepEqual(await findingsOf({ after: listed }), []);
});

void test("a base that shares no history with the tree fails closed", async () => {
  assert.match(
    await onlyFinding({ after: listed, base: "missing", before: listed }),
    /^[^;]*: git found no merge base between missing and HEAD; /u,
  );
});

void test("a git that fails to list the policy fails closed", async () => {
  assert.match(
    await onlyFinding({
      after: listed,
      before: listed,
      git: failing("ls-tree", refused),
    }),
    /git could not list the policy at [0-9a-f]{40}; /u,
  );
});

void test("a git that a signal stops fails closed", async () => {
  assert.match(
    await onlyFinding({
      after: listed,
      before: listed,
      git: failing("ls-tree", stopped),
    }),
    /git could not list the policy at [0-9a-f]{40}; /u,
  );
});

void test("a git that fails to show the base's policy fails closed", async () => {
  assert.match(
    await onlyFinding({
      after: listed,
      before: listed,
      git: failing("show", refused),
    }),
    /git could not read the policy at [0-9a-f]{40}; /u,
  );
});

void test("a policy the tree deletes fails closed", async () => {
  assert.match(
    await onlyFinding({
      after: listed,
      before: listed,
      change: (root) => {
        rmSync(join(root, policyPath));
      },
    }),
    /the tree's policy cannot be read \(ENOENT/u,
  );
});

void test("a policy the tree cannot read fails closed", async () => {
  assert.match(
    await onlyFinding({
      after: listed,
      before: listed,
      change: (root) => {
        rmSync(join(root, policyPath));
        mkdirSync(join(root, policyPath));
      },
    }),
    /the tree's policy cannot be read \(EISDIR/u,
  );
});
