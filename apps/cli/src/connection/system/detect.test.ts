import assert from "node:assert/strict";
import test from "node:test";

import {
  type Answers,
  at,
  detected,
  fixture,
  gatewayHint,
} from "../testing/system.js";

void test("connection detect prints kinds, versions and hosts, never an account", async () => {
  const text = fixture({ ["connection.detect"]: detected });
  assert.equal(await text.run(["connection", "detect"]), 0);
  assert.deepEqual(text.requests, [
    {
      method: "connection.detect",
      parameters: { includeIntegrations: true, upkeep: true },
    },
    { method: "connection.list", parameters: { limit: 100 } },
  ]);
  assert.equal(
    text.out.join(""),
    [
      "claude-code 2.1.287 /Users/example/.local/bin/claude: Found, not approved",
      "  custom endpoint proxy.example.test (credential helper); no system-default account; executable not approved",
      "  next: 'maia setup' uses it with the CLI's own config; Maia keeps no key",
      `  for worker Sessions: ${gatewayHint}`,
      "codex-cli 0.160.0 /Users/example/.local/bin/codex: Found, not approved",
      "  signed in (chatgpt); no system-default account; executable not approved",
      "",
    ].join("\n"),
  );
  const json = fixture({ ["connection.detect"]: detected });
  assert.equal(await json.run(["--json", "connection", "detect"]), 0);
  assert.deepEqual(JSON.parse(json.out.join("")), {
    ok: true,
    result: {
      command: "connection.detect",
      result: {
        ...detected,
        executors: detected.executors.map((item) => ({
          ...item,
          binary: { ...item.binary, pathScope: "node-local" },
        })),
      },
    },
  });
});

void test("connection detect colours a status word on a terminal, never with NO_COLOR, a pipe or --json", async () => {
  const yellow = "\u001B[33mFound, not approved\u001B[0m";
  const runs = await Promise.all(
    (
      [
        [true, [], ["connection", "detect"]],
        [true, [["NO_COLOR", "1"]], ["connection", "detect"]],
        [false, [], ["connection", "detect"]],
        [true, [], ["--json", "connection", "detect"]],
      ] as const
    ).map(async ([stdoutIsTerminal, variables, argv]) => {
      const run = fixture(
        { ["connection.detect"]: detected },
        { stdoutIsTerminal },
      );
      assert.equal(await run.runWith(argv, variables), 0);
      return run.out.join("").includes("\u001B[");
    }),
  );
  assert.deepEqual(runs, [true, false, false, false]);
  const coloured = fixture(
    { ["connection.detect"]: detected },
    { stdoutIsTerminal: true },
  );
  await coloured.runWith(["connection", "detect"], []);
  assert.ok(coloured.out.join("").includes(`claude: ${yellow}`));
});

/** A Codex account as `connection.list` gives it: the system default, or one `maia login` set up. */
const codexAccount = (
  configRoot:
    | { readonly kind: "maia-managed"; readonly path: string }
    | { readonly kind: "system-default" },
) => ({
  configRoot,
  connectionId: "connection_codex",
  createdAt: at,
  executor: "codex-cli",
  limitedUntil: JSON.parse("null") as null,
  maxConcurrentSessions: 2,
  name: "codex",
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: at,
});

/** The Codex CLI approved with no sign-in of its own, beside the test's Claude Code. */
const codexSignedOut = (system: boolean) => {
  const [claude, codex] = detected.executors;
  return {
    ...detected,
    executors: [
      claude,
      {
        ...codex,
        auth: "none",
        ...(system
          ? {
              connection: {
                connectionId: "connection_codex",
                name: "codex",
                state: "enabled",
              },
            }
          : {}),
        executableApproved: true,
      },
    ],
  };
};

/** `connection detect` on a terminal over these answers: what it printed. */
const detectOn = async (answers: Answers) => {
  const run = fixture(answers, { stdoutIsTerminal: true });
  assert.equal(await run.runWith(["connection", "detect"], []), 0);
  return run.out.join("");
};

void test("connection detect reads an approved CLI with no sign-in as signed out, in red, though its system account is on", async () => {
  const out = await detectOn({
    ["connection.detect"]: codexSignedOut(true),
    ["connection.list"]: {
      items: [codexAccount({ kind: "system-default" })],
      method: "connection.list",
    },
  });
  assert.ok(out.includes("codex: \u001B[31mSigned out\u001B[0m"), out);
});

void test("connection detect reads a CLI ready on an account `maia login` set up, which keeps its own sign-in", async () => {
  const out = await detectOn({
    ["connection.detect"]: codexSignedOut(false),
    ["connection.list"]: {
      items: [
        codexAccount({
          kind: "maia-managed",
          path: "/Users/example/.maia/state/accounts/connection_codex",
        }),
      ],
      method: "connection.list",
    },
  });
  assert.ok(out.includes("codex: \u001B[32mReady\u001B[0m"), out);
});

const newest = {
  checkedAt: at,
  source: "npm-registry",
  version: "0.164.0",
} as const;
const withUpkeep = {
  ...detected,
  executors: [
    { ...detected.executors[0], upkeep: { policy: "notify" } },
    {
      ...detected.executors[1],
      executableApproved: true,
      upkeep: {
        approved: { launchable: "yes", version: "0.160.0" },
        available: newest,
        policy: "notify",
        proposal: { command: "codex update", kind: "update-available" },
      },
    },
  ],
};
const refreshed = {
  executors: [
    { available: newest, executor: "claude-code", refreshed: true },
    { available: newest, executor: "codex-cli", refreshed: true },
  ],
  method: "connection.upkeep.refresh",
};

void test("connection detect --refresh asks the registry first and shows the next step", async () => {
  const run = fixture({
    ["connection.detect"]: withUpkeep,
    ["connection.upkeep.refresh"]: refreshed,
  });
  assert.equal(await run.run(["connection", "detect", "--refresh"]), 0);
  assert.equal(run.errors.join(""), "");
  assert.deepEqual(run.requests, [
    { method: "connection.upkeep.refresh", parameters: {} },
    {
      method: "connection.detect",
      parameters: { includeIntegrations: true, upkeep: true },
    },
    { method: "connection.list", parameters: { limit: 100 } },
  ]);
  const shown = run.out.join("");
  assert.match(
    shown,
    /newest version: 0\.164\.0 on the npm registry, a proxy for the vendor's own channel \(checked 2026-10-02T10:00:00\.000Z\); update policy: notify/u,
  );
  assert.match(shown, /approved build: 0\.160\.0 launches/u);
  assert.match(
    shown,
    /next: a newer version is out; update with 'codex update' \(Maia never runs the vendor's updater\)/u,
  );
  assert.match(
    shown,
    /newest version: not checked; run 'maia connection detect --refresh'; update policy: notify/u,
  );
  const plain = fixture({ ["connection.detect"]: withUpkeep });
  assert.equal(await plain.run(["connection", "detect"]), 0);
  assert.deepEqual(plain.requests, [
    {
      method: "connection.detect",
      parameters: { includeIntegrations: true, upkeep: true },
    },
    { method: "connection.list", parameters: { limit: 100 } },
  ]);
});

void test("connection detect --refresh names a CLI the registry did not answer for", async () => {
  const run = fixture({
    ["connection.detect"]: withUpkeep,
    ["connection.upkeep.refresh"]: {
      ...refreshed,
      executors: [
        { available: newest, executor: "claude-code", refreshed: false },
        refreshed.executors[1],
      ],
    },
  });
  assert.equal(await run.run(["connection", "detect", "--refresh"]), 0);
  assert.equal(
    run.errors.join(""),
    "Could not check for a newer claude-code version; showing the last answer.\n",
  );
  assert.match(run.out.join(""), /codex-cli 0\.160\.0/u);
});

void test("connection detect --refresh still detects when the registry check fails", async () => {
  const run = fixture({ ["connection.detect"]: withUpkeep });
  assert.equal(await run.run(["connection", "detect", "--refresh"]), 0);
  assert.match(
    run.errors.join(""),
    /Could not check for newer versions; showing the last answer\./u,
  );
  assert.match(run.out.join(""), /codex-cli 0\.160\.0/u);
});
