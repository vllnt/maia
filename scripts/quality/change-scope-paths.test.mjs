import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { URL } from "node:url";

import { parse } from "yaml";

import {
  matchesRootInput,
  parseScopeArguments,
  planForPaths,
  withListedPaths,
} from "./change-scope.mjs";

/**
 * The proof that moving the path lists out of ci.yml changed no plan. These are
 * the four plan commands of the scope job as ci.yml held them at ad721a76e,
 * with every path inline. The test builds the plan of each output from them
 * and from the commands ci.yml passes now, and compares what each decides.
 * It freezes that move: the first edit to a list in change-scope-paths.json
 * makes it fail, and the edit then deletes this file.
 */
const legacyCommands = {
  cli: "node scripts/quality/change-scope.mjs --path 'apps/cli/**' --path 'scripts/quality/test-diff.mjs' --path 'scripts/quality/fixtures/**' --path services/node/scripts/test-diff-probe.mjs --path scripts/dev/environment.mjs --path scripts/lib/process.mjs --path scripts/lib/temporary-directory.mjs --path scripts/lib/git-fixture-environment.mjs --path packages/protocol/src/local-node/profile-location/profile-location.ts --path .github/workflows/ci.yml --github-output cli plan",
  desktop:
    "node scripts/quality/change-scope.mjs --path 'apps/desktop/src-tauri/**' --path rust-toolchain.toml --path .github/workflows/ci.yml --path .github/actions/install-pnpm/action.yml --github-output desktop plan",
  journey:
    "node scripts/quality/change-scope.mjs --include @maiaos/web --include @maiaos/node --include @maiaos/cli --path 'scripts/quality/test-diff.mjs' --path 'scripts/quality/fixtures/**' --path services/node/scripts/test-diff-probe.mjs --github-output journey plan",
  native:
    "node scripts/quality/change-scope.mjs --path 'Cargo.toml' --path 'Cargo.lock' --path 'rust-toolchain.toml' --path 'crates/**' --path 'services/node/native/**' --path 'services/node/src/agents/detection/skills-*' --path 'services/node/src/runtime/process/resource/manager/skills-*' --path 'services/node/src/runtime/process/resource/launch/artifacts/skills-package{.ts,.test.ts}' --path 'services/node/src/runtime/process/resource/launch/darwin-vouch-policy.ts' --path 'services/node/src/runtime/process/resource/launch/index.ts' --path 'services/node/src/runtime/process/resource/contract/contract{.ts,/**}' --path 'services/node/src/runtime/process/resource/index.ts' --path 'services/node/src/agents/testing/**' --path services/node/package.json --path 'services/node/src/runtime/process/resource/contract/policy.ts' --path 'services/node/src/runtime/process/resource/layers/posix-source-candidate-layer.ts' --path 'services/node/src/runtime/process/resource/native-host/cgroup-delegation.ts' --path 'services/node/src/runtime/process/resource/native-host/landlock-abi*' --path pnpm-lock.yaml --path 'services/node/src/runtime/process/resource/manager/native-manager.ts' --path 'services/node/src/runtime/process/resource/native-host/posix-bootstrap.ts' --path services/node/src/runtime/process/resource/native-host/artifact/platform.ts --path 'services/node/src/runtime/process/resource/native-host/lease/**' --path 'services/node/src/runtime/process/resource/native-host/adapter.ts' --path 'services/node/src/runtime/process/resource/native-host/connection.ts' --path 'services/node/src/runtime/process/resource/native-host/{protocol,wire}/**' --path services/node/src/testing/linux-native-host.ts --path services/node/src/runtime/process/resource/node-start-layer.ts --path 'services/node/src/terminal/kept/**' --path 'services/node/src/terminal/live/**' --path 'services/node/src/terminal/screen/**' --path services/node/src/testing/kept-terminal.ts --path services/node/src/testing/live-terminal-workspace.ts --path scripts/update/dummy-session.mjs --path services/node/src/application/run-desktop-node.ts --path services/node/src/testing/restart-session.integration.test.ts --path services/node/src/testing/kill-restart.integration.test.ts --path services/node/src/testing/kill-restart.ts --path services/node/src/remote/host/plan.ts --path services/node/src/remote/host/unit.integration.test.ts --path services/node/src/remote/host/unit.ts --path services/node/src/runtime/process/resource/tree/containment.ts --path services/node/src/runtime/process/resource/integration-authorization-manager.ts --path 'services/node/src/runtime/process/resource/integration-authorization/**' --path services/node/src/testing/dummy-session-reader.ts --path services/node/src/testing/fake-executor-node.ts --path services/node/src/testing/restart-session.ts --path 'services/node/src/session/**' --path 'services/node/src/approval/**' --path 'services/node/src/storage/**' --path .github/workflows/ci.yml --path .github/actions/install-pnpm/action.yml --github-output native plan",
};

const listsFile = "scripts/quality/change-scope-paths.json";

/** The one path the lists name now that they did not before: the file that holds them. */
const addedPath = listsFile;

/** @param {string} command @returns {ReadonlyArray<string>} the arguments of change-scope.mjs, as a shell reads them */
const argumentsOf = (command) => {
  const words = (command.match(/(?:'[^']*'|[^\s'])+/gu) ?? []).map((word) =>
    word.replaceAll("'", ""),
  );
  return words.slice(words.indexOf("scripts/quality/change-scope.mjs") + 1);
};

/** @param {unknown} value @returns {Record<string, unknown>} */
const record = (value) => {
  assert.ok(
    typeof value === "object" && value !== null && !Array.isArray(value),
  );
  return /** @type {Record<string, unknown>} */ (value);
};

/** The plan commands of the scope job now, by output name. */
const workflowCommands = () => {
  const workflow = record(
    parse(
      readFileSync(
        new URL("../../.github/workflows/ci.yml", import.meta.url),
        "utf8",
      ),
    ),
  );
  const steps = record(record(workflow.jobs).scope).steps;
  assert.ok(Array.isArray(steps));
  const step = steps.map(record).find(({ id }) => id === "scope");
  const lines = String(step?.run).trim().split("\n");
  return Object.fromEntries(
    Object.keys(legacyCommands).map((output) => [
      output,
      lines.filter((line) => line.endsWith(` --github-output ${output} plan`)),
    ]),
  );
};

/** A path that a glob matches, written out. @param {string} glob */
const concrete = (glob) =>
  glob
    .replaceAll(/\{([^,}]*)[^}]*\}/gu, "$1")
    .replace(/\*\*$/u, "x/y.ts")
    .replaceAll("*", "x");

/** Paths that none of the lists name, or that are documentation. */
const unrelatedPaths = [
  "README.md",
  "docs/contributing/development.mdx",
  "apps/web/src/page.tsx",
  "packages/sdk/src/index.ts",
  "scripts/quality/other.mjs",
  "services/node/src/other/file.ts",
  ".github/workflows/genericity.yml",
  "services/node/natives/file.c",
];

const outputs = Object.keys(legacyCommands).toSorted();

/** The plan of one output as its inline command held it, and as ci.yml passes it now. @param {string} output */
const plansOf = (output) => {
  const now = workflowCommands()[output] ?? [];
  assert.equal(now.length, 1, output);
  return {
    after: withListedPaths(parseScopeArguments(argumentsOf(String(now[0])))),
    before: parseScopeArguments(
      argumentsOf(String(new Map(Object.entries(legacyCommands)).get(output))),
    ),
  };
};

void test("each path plan of ci.yml reads the globs its inline command held", () => {
  outputs.forEach((output) => {
    const { after, before } = plansOf(output);
    assert.deepEqual(
      [after.mode, after.githubOutput, after.include, after.exclude],
      [before.mode, before.githubOutput, before.include, before.exclude],
      output,
    );
    assert.deepEqual(
      after.paths.filter((glob) => glob !== addedPath),
      before.paths,
      output,
    );
    assert.equal(
      after.paths.includes(addedPath),
      output !== "journey",
      `${output} names the file that holds the lists`,
    );
  });
});

void test("every path plan decides as it did over a fixed set of changed paths", () => {
  outputs.forEach((output) => {
    const { after, before } = plansOf(output);
    const fixed = [
      ...before.paths.map((glob) => concrete(glob)),
      ...unrelatedPaths,
    ];
    [...fixed.map((path) => [path]), fixed, []].forEach((paths) => {
      assert.equal(
        planForPaths({ paths }, after.paths).run,
        planForPaths({ paths }, before.paths).run,
        `${output}: ${paths.join(" ")}`,
      );
    });
  });
});

void test("the fixed paths are real: each one is matched by the glob it was made from", () => {
  outputs.forEach((output) => {
    plansOf(output).before.paths.forEach((glob) => {
      assert.ok(
        matchesRootInput(concrete(glob), glob),
        `${output}: ${concrete(glob)} is a path of ${glob}`,
      );
    });
  });
});

void test("only the file that holds the lists is new to a plan, and an unknown change runs every plan", () => {
  outputs.forEach((output) => {
    const { after, before } = plansOf(output);
    assert.equal(planForPaths({ paths: [addedPath] }, before.paths).run, false);
    assert.equal(
      planForPaths({ paths: [addedPath] }, after.paths).run,
      output !== "journey",
      output,
    );
    assert.equal(planForPaths({ error: "no base" }, after.paths).run, true);
  });
});
