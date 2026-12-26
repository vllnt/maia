import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { TWO_PHASE_FLAGS } from "../../command-line/index.js";
import { treeNodes } from "../../command-tree/index.js";
import { makeCli } from "../../index.js";
import {
  exactReference,
  scriptedConnection,
  scriptedConnector,
  scriptedTransport,
} from "../../testing/scripted-node.js";
import { makeCliDependencies } from "../index.js";

import {
  confirmationArguments,
  LOOKUPS,
  ONE_OF,
  PREVIEWS_FIRST,
  REFUSAL,
  TWO_PHASE_USAGES,
  UNKNOWN_OPTION,
} from "./confirmation.js";
import {
  methodOf,
  PROTOCOL_ERROR,
  REGISTRY_LOOKUP,
  VERSION,
} from "./leaf-runs.js";

const confirmationRun = async (
  path: string,
  usage: string,
  flags: readonly string[],
) => {
  const requests: string[] = [];
  const out = { stderr: "", stdout: "" };
  const node = scriptedConnector(
    scriptedConnection(
      scriptedTransport((payload) => {
        const method = methodOf(payload);
        requests.push(method);
        return (
          exactReference(payload) ??
          (method === REGISTRY_LOOKUP
            ? { ok: true, result: { method, nodes: [] } }
            : PROTOCOL_ERROR)
        );
      }),
    ),
  );
  const code = await Effect.runPromise(
    makeCli(makeCliDependencies(node))(
      [...confirmationArguments(path, usage), ...flags, "--no-input"],
      VERSION,
      {
        stderr: (text) => void (out.stderr += text),
        stdin: () => Effect.succeed("{}"),
        stdout: (text) => void (out.stdout += text),
      },
    ),
  );
  return {
    ...out,
    code,
    writes: requests.filter((method) => !LOOKUPS.has(method)),
  };
};

void test("every two-phase leaf in the tree is covered by the confirmation contract", () => {
  const covered = new Set(TWO_PHASE_USAGES.map(({ usage }) => usage));
  assert.equal(covered.size, TWO_PHASE_USAGES.length);
  assert.deepEqual(
    treeNodes()
      .filter((node) => node.kind === "two-phase")
      .flatMap((node) => node.forms.map((form) => form.usage))
      .filter((usage) => !covered.has(usage)),
    [],
  );
});

TWO_PHASE_USAGES.forEach(({ path, usage }) => {
  void test(`${path}: ${TWO_PHASE_FLAGS.join(", ")} take one at a time`, async () => {
    await Promise.all(
      [
        ["--dry-run", "--yes"],
        ["--confirm-stdin", "--yes"],
        ["--confirm-stdin", "--dry-run"],
      ].map(async (pair) => {
        const seen = await confirmationRun(path, usage, pair);
        assert.equal(seen.code, 64, `${pair.join(" ")}: ${seen.stderr}`);
        assert.match(seen.stderr, ONE_OF, pair.join(" "));
        assert.deepEqual(seen.writes, [], pair.join(" "));
      }),
    );
  });

  void test(`${path}: --no-input without a flag fails and names the flags`, async () => {
    const seen = await confirmationRun(path, usage, []);
    assert.equal(seen.stdout, "");
    if (PREVIEWS_FIRST.has(path)) return;
    assert.equal(seen.code, 64, seen.stderr);
    assert.match(seen.stderr, REFUSAL, seen.stderr);
    TWO_PHASE_FLAGS.forEach((flag) => {
      assert.ok(seen.stderr.includes(flag), `${flag}: ${seen.stderr}`);
    });
    assert.deepEqual(seen.writes, []);
  });

  void test(`${path}: --yes and --dry-run count as confirmation under --no-input`, async () => {
    await Promise.all(
      ["--yes", "--dry-run"].map(async (flag) => {
        const seen = await confirmationRun(path, usage, [flag]);
        assert.doesNotMatch(seen.stderr, REFUSAL, `${flag}: ${seen.stderr}`);
        assert.doesNotMatch(seen.stderr, ONE_OF, flag);
        assert.doesNotMatch(seen.stderr, UNKNOWN_OPTION, flag);
      }),
    );
  });
});
