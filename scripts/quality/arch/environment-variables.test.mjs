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
} from "../../../packages/protocol/src/webhooks/policy.ts";
import { repositoryRoot } from "../../dev/environment.mjs";

import {
  ALL_VARIABLES,
  checkEnvironmentVariables,
  ENVIRONMENT_VARIABLE_FAMILIES,
  ENVIRONMENT_VARIABLES,
  PLATFORM_VARIABLES,
  readShippedVariables,
  USER_FACING_LIMIT,
} from "./environment-variables.mjs";

const SELF = "scripts/quality/arch/environment-variables.mjs";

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
    "services/node/scripts/bundle/maia-node-launcher.mjs",
    'const g = "MAIA_FROM_LAUNCHER";\n',
  ],
  ["services/node/scripts/other.mjs", '"MAIA_FROM_SCRIPT"\n'],
  [
    "services/node/src/reads.ts",
    [
      "const p = process.env.MAIA_PROPERTY_READ;",
      'const q = process.env["PLATFORM_BRACKET"];',
      'const r = Config.option(Config.String("PLATFORM_CONFIG"));',
      "process.env.MAIA_ASSIGNED = p;",
      "const s = process.env.MAIA_COMPARED == q;",
      "",
    ].join("\n"),
  ],
  [
    "apps/desktop/src-tauri/src/var.rs",
    'let h = std::env::var_os("PLATFORM_RUST");\n',
  ],
  [
    "services/node/native/process-host/host.c",
    'const char *v = getenv("PLATFORM_C");\n',
  ],
  [
    "services/node/native/process-host/testing/driver.c",
    'getenv("SKIPPED_DRIVER");\n',
  ],
];

void test("the shipped source reads only listed variables, and at most four are user-facing", () => {
  const reads = readShippedVariables(repositoryRoot);
  assert.ok(reads.length > 50, `${String(reads.length)} reads found`);
  assert.deepEqual(
    checkEnvironmentVariables({
      families: ENVIRONMENT_VARIABLE_FAMILIES,
      reads,
      registry: ALL_VARIABLES,
    }),
    [],
  );
  assert.equal(USER_FACING_LIMIT, 4);
  assert.ok(ENVIRONMENT_VARIABLES.user.length <= USER_FACING_LIMIT);
});

void test("every platform variable carries its reason, and the names stay sorted", () => {
  const names = Object.keys(PLATFORM_VARIABLES);
  assert.deepEqual(names, names.toSorted());
  names.forEach((name) => {
    assert.ok(
      !name.startsWith("MAIA_"),
      `${name} is Maia's, not the platform's`,
    );
    assert.ok(
      (PLATFORM_VARIABLES[name] ?? "").length > 20,
      `${name} has no reason`,
    );
  });
});

/** The findings for a tree holding one line of shipped source. @param {string} line @param {ReadonlyArray<string>} families */
const findingsOfLine = (line, families) => {
  /** @type {ReadonlyArray<string>} */
  let findings = [];
  withTree([["apps/web/src/form.tsx", `${line}\n`]], (root) => {
    findings = checkEnvironmentVariables({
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
    `apps/web/src/form.tsx:1: [unclassified] MAIA_WEBHOOK_SECRET_EXAMPLE is read from the environment. Add a config key in packages/sdk/src/config/schema.ts and read it with readProfileConfig; a child-process handoff goes under internal in ${SELF}, and a test hook under test.`,
  ]);
});

void test("a name under no family still fails, and the finding names the family prefix", () => {
  assert.deepEqual(
    findingsOfLine(
      'const other = "MAIA_WEBHOOK_KEY";',
      ENVIRONMENT_VARIABLE_FAMILIES,
    ),
    [
      `apps/web/src/form.tsx:1: [unclassified] MAIA_WEBHOOK_KEY is read from the environment. Add a config key in packages/sdk/src/config/schema.ts and read it with readProfileConfig; a child-process handoff goes under internal in ${SELF}, and a test hook under test; a name a person picks for one of their own things starts with a listed family prefix (MAIA_WEBHOOK_SECRET_).`,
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
      families: ["MAIA_GONE_FAMILY_"],
      reads: readsOf(["MAIA_HOME"]),
      registry: { user: ["MAIA_HOME"] },
    }),
    [
      `${SELF}: [stale] the family MAIA_GONE_FAMILY_ is listed but no shipped source reads a name under it; delete it from the families`,
    ],
  );
});

void test("the list keeps each kind sorted", () => {
  Object.entries(ENVIRONMENT_VARIABLES).forEach(([kind, names]) => {
    assert.deepEqual(names, names.toSorted(), `${kind} is sorted`);
  });
});

void test("a fifth user-facing variable fails naming all five", () => {
  const planted = ["MAIA_FIFTH_SETTING"];
  const user = [...ENVIRONMENT_VARIABLES.user, ...planted];
  assert.equal(user.length, USER_FACING_LIMIT + 1);
  const findings = checkEnvironmentVariables({
    families: ENVIRONMENT_VARIABLE_FAMILIES,
    reads: [
      ...readShippedVariables(repositoryRoot),
      ...readsOf(planted).map((read) => ({
        ...read,
        where: `packages/agent/src/${read.where}`,
      })),
    ],
    registry: { ...ALL_VARIABLES, user },
  });
  assert.deepEqual(findings, [
    `${SELF}: [user-facing-limit] 5 user-facing variables (MAIA_HOME, MAIA_NODE, MAIA_NO_INPUT, MAIA_PROFILE, MAIA_FIFTH_SETTING), over the limit of 4; move one into a config.toml key, a command option or an existing variable`,
  ]);
});

void test("the four user-facing variables pass", () => {
  const user = [...ENVIRONMENT_VARIABLES.user];
  assert.equal(user.length, USER_FACING_LIMIT);
  assert.deepEqual(
    checkEnvironmentVariables({
      reads: readsOf(user),
      registry: { user },
    }),
    [],
  );
});

void test("a variable that no list holds fails naming the file, the line and the variable", () => {
  assert.deepEqual(
    checkEnvironmentVariables({
      reads: [
        { name: "MAIA_HOME", where: "apps/cli/src/home.ts:3" },
        { name: "MAIA_NEW_SETTING", where: "packages/agent/src/read.ts:12" },
      ],
      registry: { user: ["MAIA_HOME"] },
    }),
    [
      `packages/agent/src/read.ts:12: [unclassified] MAIA_NEW_SETTING is read from the environment. Add a config key in packages/sdk/src/config/schema.ts and read it with readProfileConfig; a child-process handoff goes under internal in ${SELF}, and a test hook under test.`,
    ],
  );
});

void test("a listed variable that nothing reads fails as stale", () => {
  assert.deepEqual(
    checkEnvironmentVariables({
      reads: readsOf(["MAIA_HOME"]),
      registry: { test: ["MAIA_GONE_SWITCH"], user: ["MAIA_HOME"] },
    }),
    [
      `${SELF}: [stale] MAIA_GONE_SWITCH is listed as "test" but no shipped source reads it; delete it from the list`,
    ],
  );
});

void test("a variable with two kinds fails", () => {
  assert.deepEqual(
    checkEnvironmentVariables({
      reads: readsOf(["MAIA_BOTH"]),
      registry: {
        internal: ["MAIA_BOTH"],
        test: ["MAIA_BOTH"],
      },
    }),
    [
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
        "apps/desktop/src-tauri/src/var.rs:1 PLATFORM_RUST",
        "packages/sdk/src/read.ts:2 MAIA_SINGLE",
        "services/node/native/process-host/host.c:1 PLATFORM_C",
        "services/node/scripts/bundle/maia-node-launcher.mjs:1 MAIA_FROM_LAUNCHER",
        "services/node/src/reads.ts:1 MAIA_PROPERTY_READ",
        "services/node/src/reads.ts:2 PLATFORM_BRACKET",
        "services/node/src/reads.ts:3 PLATFORM_CONFIG",
        "services/node/src/reads.ts:5 MAIA_COMPARED",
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
          reads: readShippedVariables(root),
          registry: {},
        }),
        [
          `packages/agent/src/read.ts:1: [unclassified] MAIA_PLANTED is read from the environment. Add a config key in packages/sdk/src/config/schema.ts and read it with readProfileConfig; a child-process handoff goes under internal in ${SELF}, and a test hook under test.`,
        ],
      );
    },
  );
});

void test("a planted process.env read of a new name fails, and the finding names the config key to add", () => {
  withTree(
    [
      [
        "services/node/src/runtime/planted.ts",
        "export const planted = process.env.MAIA_FOO;\n",
      ],
    ],
    (root) => {
      assert.deepEqual(
        checkEnvironmentVariables({
          reads: readShippedVariables(root),
          registry: {},
        }),
        [
          `services/node/src/runtime/planted.ts:1: [unclassified] MAIA_FOO is read from the environment. Add a config key in packages/sdk/src/config/schema.ts and read it with readProfileConfig; a child-process handoff goes under internal in ${SELF}, and a test hook under test.`,
        ],
      );
    },
  );
});

void test("a planted read of a name without the MAIA_ prefix fails until the platform list holds it", () => {
  withTree(
    [
      [
        "services/node/native/process-host/planted.c",
        'const char *v = getenv("NEW_KNOB");\n',
      ],
    ],
    (root) => {
      const reads = readShippedVariables(root);
      assert.deepEqual(checkEnvironmentVariables({ reads, registry: {} }), [
        `services/node/native/process-host/planted.c:1: [unclassified] NEW_KNOB is read from the environment. Add a config key in packages/sdk/src/config/schema.ts and read it with readProfileConfig; a child-process handoff goes under internal in ${SELF}, and a variable of the platform under PLATFORM_VARIABLES with the reason Maia reads it.`,
      ]);
      assert.deepEqual(
        checkEnvironmentVariables({
          reads,
          registry: { platform: ["NEW_KNOB"] },
        }),
        [],
      );
    },
  );
});

void test("the reader finds names in an extension's folder and skips its tests and the package's output", () => {
  withTree(
    [
      ["extensions/maia/board/views/read.ts", '"MAIA_FROM_EXTENSION"\n'],
      ["extensions/maia/board/views/read.test.ts", '"MAIA_EXTENSION_TEST"\n'],
      ["extensions/coverage/lcov/report.js", '"MAIA_COVERAGE"\n'],
      ["extensions/node_modules/dep/index.js", '"MAIA_DEPENDENCY"\n'],
      ["extensions/maia/board.ts", '"MAIA_BESIDE_EXTENSION"\n'],
      ["extensions/scripts/tools/helper.mjs", '"MAIA_PACKAGE_TOOLING"\n'],
    ],
    (root) => {
      assert.deepEqual(
        readShippedVariables(root).map(({ name, where }) => `${where} ${name}`),
        ["extensions/maia/board/views/read.ts:1 MAIA_FROM_EXTENSION"],
      );
    },
  );
});
