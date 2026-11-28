import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  MIN_WEBHOOK_SECRET_BYTES,
  WEBHOOK_SECRET_ENV_PREFIX,
} from "../../packages/protocol/src/webhooks/policy.ts";
import { repositoryRoot } from "../dev/environment.mjs";
import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../lib/process.mjs";

import {
  checkEnvironmentVariables,
  deprecatedAliases,
  deprecatedVariableNames,
  ENVIRONMENT_VARIABLE_FAMILIES,
  ENVIRONMENT_VARIABLES,
  expiredAliases,
  newestCanary,
  readShippedVariables,
  USER_FACING_LIMIT,
} from "./environment-variables.mjs";

const SELF = "scripts/quality/environment-variables.mjs";
const ALIAS_FILE = "packages/agent/src/config/deprecated-variables.ts";

/** @param {ReadonlyArray<string>} names @returns {ReadonlyArray<{ name: string; where: string }>} */
const readsOf = (names) =>
  names.map((name, index) => ({ name, where: `read.ts:${String(index + 1)}` }));

/** A source tree in a temporary folder, from `[path, text]` pairs. @param {ReadonlyArray<readonly [string, string]>} files @param {(root: string) => void} run */
const withTree = (files, run) => {
  const root = mkdtempSync(join(tmpdir(), "maia-environment-"));
  try {
    files.forEach(([path, text]) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    });
    run(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** Files the reader must read, and files it must skip. @type {ReadonlyArray<readonly [string, string]>} */
const TREE = [
  ["apps/cli/src/dir/read.ts", 'const a = 1;\nconst b = "MAIA_FROM_TS";\n'],
  [
    "apps/desktop/src-tauri/src/read.rs",
    'let v = std::env::var("MAIA_FROM_RS");\n',
  ],
  ["apps/desktop/src-tauri/target/debug/skip.rs", '"MAIA_BUILD_OUTPUT"\n'],
  ["packages/agent/src/fixtures/skip.ts", '"MAIA_FIXTURE"\n'],
  ["packages/agent/src/read.integration.test.ts", '"MAIA_FROM_INTEGRATION"\n'],
  ["packages/agent/src/read.test.ts", '"MAIA_FROM_TEST"\n'],
  ["packages/agent/src/testing/skip.ts", '"MAIA_TESTING_FOLDER"\n'],
  [
    "packages/sdk/src/prefix.ts",
    'const e = "MAIA_PREFIX_${x}";\nconst f = "NOT_MAIA_X";\n',
  ],
  [
    "packages/sdk/src/read.ts",
    ["const c = `MAIA_IN_TEMPLATE`;", "const d = 'MAIA_SINGLE';", ""].join(
      "\n",
    ),
  ],
  ["services/node/node_modules/dep/src/skip.ts", '"MAIA_DEPENDENCY"\n'],
  [
    "services/node/scripts/maia-node-launcher.mjs",
    'const g = "MAIA_FROM_LAUNCHER";\n',
  ],
  ["services/node/scripts/other.mjs", '"MAIA_FROM_SCRIPT"\n'],
];

void test("the shipped source reads only listed variables, and at most five are user-facing", () => {
  const reads = readShippedVariables(repositoryRoot);
  assert.ok(reads.length > 50, `${String(reads.length)} reads found`);
  assert.deepEqual(
    checkEnvironmentVariables({
      deprecated: deprecatedVariableNames(),
      families: ENVIRONMENT_VARIABLE_FAMILIES,
      reads,
      registry: ENVIRONMENT_VARIABLES,
    }),
    [],
  );
  assert.ok(ENVIRONMENT_VARIABLES.user.length <= USER_FACING_LIMIT);
});

/** The findings for a tree holding one line of shipped source. @param {string} line @param {ReadonlyArray<string>} families */
const findingsOfLine = (line, families) => {
  /** @type {ReadonlyArray<string>} */
  let findings = [];
  withTree([["apps/web/src/form.tsx", `${line}\n`]], (root) => {
    findings = checkEnvironmentVariables({
      deprecated: [],
      families,
      reads: [...readsOf(families), ...readShippedVariables(root)],
      registry: {},
    });
  });
  return findings;
};

void test("the one family is the prefix of a webhook's signing variable", () => {
  assert.deepEqual(ENVIRONMENT_VARIABLE_FAMILIES, ["MAIA_WEBHOOK_SECRET_"]);
});

void test("the webhooks page names the protocol's prefix and its fewest secret bytes", () => {
  const page = readFileSync(
    join(repositoryRoot, "docs/getting-started/webhooks.mdx"),
    "utf8",
  );
  assert.ok(
    page.includes(
      `The name is \`${WEBHOOK_SECRET_ENV_PREFIX}\` followed by 1 to 43 characters`,
    ),
    "docs/getting-started/webhooks.mdx names another prefix",
  );
  assert.ok(
    page.includes(
      `The value holds at least ${String(MIN_WEBHOOK_SECRET_BYTES)} bytes.`,
    ),
    "docs/getting-started/webhooks.mdx names another fewest number of bytes",
  );
});

void test("a name under a listed family passes, and fails without the family", () => {
  const line = 'const example = "MAIA_WEBHOOK_SECRET_EXAMPLE";';
  assert.deepEqual(findingsOfLine(line, ENVIRONMENT_VARIABLE_FAMILIES), []);
  assert.deepEqual(findingsOfLine(line, []), [
    `apps/web/src/form.tsx:1: [unclassified] MAIA_WEBHOOK_SECRET_EXAMPLE is read but not listed in ${SELF}; a setting a person chooses belongs in config.toml, so list it as "internal" or "build" when Maia alone sets it, and as "test" for a test hook`,
  ]);
});

void test("a name under no family still fails, and the finding names the family prefix", () => {
  assert.deepEqual(
    findingsOfLine(
      'const other = "MAIA_WEBHOOK_KEY";',
      ENVIRONMENT_VARIABLE_FAMILIES,
    ),
    [
      `apps/web/src/form.tsx:1: [unclassified] MAIA_WEBHOOK_KEY is read but not listed in ${SELF}; a setting a person chooses belongs in config.toml, so list it as "internal" or "build" when Maia alone sets it, and as "test" for a test hook; a name a person picks for one of their own things starts with a listed family prefix (MAIA_WEBHOOK_SECRET_)`,
    ],
  );
});

void test("a form placeholder with angle brackets is not a variable name, with or without the family", () => {
  const line = '<input placeholder="MAIA_WEBHOOK_SECRET_<NAME>" />';
  assert.deepEqual(findingsOfLine(line, ENVIRONMENT_VARIABLE_FAMILIES), []);
  assert.deepEqual(findingsOfLine(line, []), []);
});

void test("a listed family that nothing reads fails as stale", () => {
  assert.deepEqual(
    checkEnvironmentVariables({
      deprecated: [],
      families: ["MAIA_GONE_FAMILY_"],
      reads: readsOf(["MAIA_HOME"]),
      registry: { user: ["MAIA_HOME"] },
    }),
    [
      `${SELF}: [stale] the family MAIA_GONE_FAMILY_ is listed but no shipped source reads a name under it; delete it from the families`,
    ],
  );
});

void test("every alias of a moved key is read by shipped source, so the list of aliases is not stale", () => {
  const names = new Set(
    readShippedVariables(repositoryRoot).map(({ name }) => name),
  );
  assert.equal(deprecatedVariableNames().length, 15);
  deprecatedVariableNames().forEach((name) => {
    assert.ok(names.has(name), `${name} is read`);
  });
});

void test("the list keeps each kind sorted", () => {
  Object.entries(ENVIRONMENT_VARIABLES).forEach(([kind, names]) => {
    assert.deepEqual(names, names.toSorted(), `${kind} is sorted`);
  });
});

void test("a sixth user-facing variable fails naming all six", () => {
  const planted = ["MAIA_FIFTH_SETTING", "MAIA_SIXTH_SETTING"];
  const user = [...ENVIRONMENT_VARIABLES.user, ...planted];
  assert.equal(user.length, USER_FACING_LIMIT + 1);
  const findings = checkEnvironmentVariables({
    deprecated: deprecatedVariableNames(),
    families: ENVIRONMENT_VARIABLE_FAMILIES,
    reads: [
      ...readShippedVariables(repositoryRoot),
      ...readsOf(planted).map((read) => ({
        ...read,
        where: `packages/agent/src/${read.where}`,
      })),
    ],
    registry: { ...ENVIRONMENT_VARIABLES, user },
  });
  assert.deepEqual(findings, [
    `${SELF}: [user-facing-limit] 6 user-facing variables (MAIA_HOME, MAIA_NODE, MAIA_NO_INPUT, MAIA_PROFILE, MAIA_FIFTH_SETTING, MAIA_SIXTH_SETTING), over the limit of 5; move one into a config.toml key, a command option or an existing variable`,
  ]);
});

void test("a fifth user-facing variable passes", () => {
  const user = [...ENVIRONMENT_VARIABLES.user, "MAIA_FIFTH_SETTING"];
  assert.equal(user.length, USER_FACING_LIMIT);
  assert.deepEqual(
    checkEnvironmentVariables({
      deprecated: [],
      reads: readsOf(user),
      registry: { user },
    }),
    [],
  );
});

void test("a variable that no list holds fails naming the file, the line and the variable", () => {
  assert.deepEqual(
    checkEnvironmentVariables({
      deprecated: [],
      reads: [
        { name: "MAIA_HOME", where: "apps/cli/src/home.ts:3" },
        { name: "MAIA_NEW_SETTING", where: "packages/agent/src/read.ts:12" },
      ],
      registry: { user: ["MAIA_HOME"] },
    }),
    [
      `packages/agent/src/read.ts:12: [unclassified] MAIA_NEW_SETTING is read but not listed in ${SELF}; a setting a person chooses belongs in config.toml, so list it as "internal" or "build" when Maia alone sets it, and as "test" for a test hook`,
    ],
  );
});

void test("a deprecated alias needs no entry in the list", () => {
  assert.deepEqual(
    checkEnvironmentVariables({
      deprecated: ["MAIA_OLD_SETTING"],
      reads: readsOf(["MAIA_OLD_SETTING"]),
      registry: {},
    }),
    [],
  );
});

void test("a listed variable that nothing reads fails as stale", () => {
  assert.deepEqual(
    checkEnvironmentVariables({
      deprecated: [],
      reads: readsOf(["MAIA_HOME"]),
      registry: { test: ["MAIA_GONE_SWITCH"], user: ["MAIA_HOME"] },
    }),
    [
      `${SELF}: [stale] MAIA_GONE_SWITCH is listed as "test" but no shipped source reads it; delete it from the list`,
    ],
  );
});

void test("a variable with two kinds fails, and so does an alias that the list holds too", () => {
  assert.deepEqual(
    checkEnvironmentVariables({
      deprecated: ["MAIA_OLD_SETTING"],
      reads: readsOf(["MAIA_BOTH", "MAIA_OLD_SETTING"]),
      registry: {
        internal: ["MAIA_BOTH", "MAIA_OLD_SETTING"],
        test: ["MAIA_BOTH"],
      },
    }),
    [
      `${SELF}: [listed-twice] MAIA_OLD_SETTING is "deprecated" and "internal"; keep one kind, and delete it from the list: the Node's deprecated aliases are listed once, in DEPRECATED_VARIABLES`,
      `${SELF}: [listed-twice] MAIA_BOTH is "internal" and "test"; keep one kind`,
    ],
  );
});

void test("the reader finds quoted names with their line in shipped source and the launcher, and skips tests and fixtures", () => {
  withTree(TREE, (root) => {
    assert.deepEqual(
      readShippedVariables(root)
        .map(({ name, where }) => `${where} ${name}`)
        .toSorted(),
      [
        "apps/cli/src/dir/read.ts:2 MAIA_FROM_TS",
        "apps/desktop/src-tauri/src/read.rs:1 MAIA_FROM_RS",
        "packages/sdk/src/read.ts:2 MAIA_SINGLE",
        "services/node/scripts/maia-node-launcher.mjs:1 MAIA_FROM_LAUNCHER",
      ],
    );
  });
});

void test("a planted variable in a source tree fails the check end to end", () => {
  withTree(
    [["packages/agent/src/read.ts", 'export const v = "MAIA_PLANTED";\n']],
    (root) => {
      assert.deepEqual(
        checkEnvironmentVariables({
          deprecated: [],
          reads: readShippedVariables(root),
          registry: {},
        }),
        [
          `packages/agent/src/read.ts:1: [unclassified] MAIA_PLANTED is read but not listed in ${SELF}; a setting a person chooses belongs in config.toml, so list it as "internal" or "build" when Maia alone sets it, and as "test" for a test hook`,
        ],
      );
    },
  );
});

/** A repository with one commit and the given tags. @param {ReadonlyArray<string>} tags @param {(root: string) => void} run */
const withTags = (tags, run) => {
  const root = mkdtempSync(join(tmpdir(), "maia-canary-tags-"));
  try {
    initializeFixtureRepository(root);
    writeFileSync(join(root, "file.txt"), "one\n");
    runIsolatedGit({ arguments: ["add", "file.txt"], cwd: root });
    runIsolatedGit({
      arguments: ["commit", "--quiet", "-m", "chore: fixture"],
      cwd: root,
    });
    tags.forEach((tag) => {
      runIsolatedGit({ arguments: ["tag", tag], cwd: root });
    });
    run(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** @type {ReadonlyArray<{ lastCanary: number; variable: string }>} */
const PLANTED = [
  { lastCanary: 5, variable: "MAIA_OLD_SETTING" },
  { lastCanary: 9, variable: "MAIA_NEWER_SETTING" },
];

/** @param {{ line: string; sequence: number }} [newest] */
const expiredNames = (newest) =>
  expiredAliases({ aliases: PLANTED, newest }).map(
    (finding) => /\[expired-alias\] (\w+) /u.exec(finding)?.[1],
  );

const newest = newestCanary(repositoryRoot);

void test("every alias records a last canary", () => {
  deprecatedAliases().forEach(({ lastCanary, variable }) => {
    assert.ok(Number.isSafeInteger(lastCanary) && lastCanary > 0, variable);
  });
  assert.equal(deprecatedAliases().length, deprecatedVariableNames().length);
});

void test("the docs page names the one last canary that every alias records", () => {
  const recorded = new Set(
    deprecatedAliases().map(({ lastCanary }) => lastCanary),
  );
  assert.equal(recorded.size, 1, "the aliases record different last canaries");
  assert.ok(
    readFileSync(
      join(repositoryRoot, "docs/getting-started/node-settings.mdx"),
      "utf8",
    ).includes(`ends at canary ${String([...recorded][0])} of the`),
    "docs/getting-started/node-settings.mdx names another last canary",
  );
});

void test(
  "no alias outlives its last canary, by the canary tags of this clone",
  { skip: newest === undefined ? "this clone has no canary tags" : false },
  () => {
    assert.deepEqual(
      expiredAliases({ aliases: deprecatedAliases(), newest }),
      [],
    );
  },
);

void test("an alias is named once the newest canary is after its last", () => {
  assert.deepEqual(expiredNames({ line: "0.1.0", sequence: 4 }), []);
  assert.deepEqual(expiredNames({ line: "0.1.0", sequence: 5 }), []);
  assert.deepEqual(expiredNames({ line: "0.1.0", sequence: 6 }), [
    "MAIA_OLD_SETTING",
  ]);
  assert.deepEqual(expiredNames({ line: "0.1.0", sequence: 9 }), [
    "MAIA_OLD_SETTING",
  ]);
  assert.deepEqual(expiredNames({ line: "0.1.0", sequence: 10 }), [
    "MAIA_OLD_SETTING",
    "MAIA_NEWER_SETTING",
  ]);
});

void test("a canary of another line ends every alias, and a clone with no canary tag names none", () => {
  assert.deepEqual(expiredNames({ line: "0.2.0", sequence: 1 }), [
    "MAIA_OLD_SETTING",
    "MAIA_NEWER_SETTING",
  ]);
  assert.deepEqual(expiredNames(), []);
});

void test("a finding names the alias, its last canary, the newest canary and the fix", () => {
  assert.deepEqual(
    expiredAliases({
      aliases: PLANTED.slice(0, 1),
      newest: { line: "0.1.0", sequence: 6 },
    }),
    [
      `${ALIAS_FILE}: [expired-alias] MAIA_OLD_SETTING was read up to canary 5 of the 0.1.0 line and 0.1.0-canary.6 is out; delete its entry and the code that reads it, and its row in docs/getting-started/node-settings.mdx`,
    ],
  );
});

void test("the newest canary is the highest number of the highest line in the tags", () => {
  withTags(
    [
      "v0.1.0-canary.9",
      "v0.1.0-canary.10",
      "v0.0.7-canary.99",
      "v0.1.0",
      "v0.1.0-nightly.1",
      "v0.1.0-canary.0",
    ],
    (root) => {
      assert.deepEqual(newestCanary(root), { line: "0.1.0", sequence: 10 });
    },
  );
  withTags(["v0.1.0-canary.64", "v0.2.0-canary.1"], (root) => {
    assert.deepEqual(newestCanary(root), { line: "0.2.0", sequence: 1 });
  });
  withTags(["v0.1.0"], (root) => {
    assert.equal(newestCanary(root), undefined);
  });
  withTags([], (root) => {
    assert.equal(newestCanary(root), undefined);
  });
});
