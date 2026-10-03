import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { setImmediate } from "node:timers";
import { fileURLToPath, URL } from "node:url";

import { repositoryRoot } from "../dev/environment.mjs";

import {
  decodeEquivalentTokenFixtureHelperResult,
  decodeEquivalentTokenFixtureJournal,
  parseEquivalentTokenFixtureArguments,
  redactPlaneEnvironment,
  runEquivalentTokenFixture,
  runEquivalentTokenFixtureCli,
} from "./equivalent-token-fixture.mjs";
import {
  parseEquivalentTokenFixture,
  REQUIRED_NODE_VERSION,
  REQUIRED_ORCA_APP_VERSION,
} from "./equivalent-token-performance.mjs";

/**
 * @typedef {object} HelperRequest
 * @property {readonly string[]} argv
 * @property {string} command
 * @property {NodeJS.ProcessEnv} env
 * @property {string} side
 */

/**
 * @typedef {object} HelperSpawnReply
 * @property {number} [elapsedMs]
 * @property {number} [exitCode]
 * @property {string} [stderr]
 * @property {string} [stdout]
 */

const helperPath = fileURLToPath(
  new URL("equivalent-token-fixture.mjs", import.meta.url),
);
const maiaStatusJson = JSON.stringify({
  ok: true,
  result: { lifecycle: "ready" },
});
const orcaStatusJson = JSON.stringify({
  ok: true,
  result: {
    runtime: {
      appVersion: REQUIRED_ORCA_APP_VERSION,
      reachable: true,
      state: "ready",
    },
  },
});
const emptyMaiaListJson = JSON.stringify({ ok: true, result: { items: [] } });
const emptyOrcaListJson = JSON.stringify({
  ok: true,
  result: { projects: [] },
});
const threeMaiaListJson = JSON.stringify({
  ok: true,
  result: {
    items: [
      { id: "prj_alpha", name: "alpha" },
      { id: "prj_beta", name: "beta" },
      { id: "prj_gamma", name: "gamma" },
    ],
  },
});
const threeOrcaListJson = JSON.stringify({
  ok: true,
  result: {
    projects: [
      { displayName: "alpha", id: "orca_alpha" },
      { displayName: "beta", id: "orca_beta" },
      { displayName: "gamma", id: "orca_gamma" },
    ],
  },
});
const twelveOrcaListJson = JSON.stringify({
  ok: true,
  result: {
    projects: Array.from({ length: 12 }, (_value, index) => ({
      displayName: `p${String(index)}`,
      id: `orca_${String(index)}`,
    })),
  },
});

/** @param {import("node:test").TestContext} context */
const disposablePrefix = (context) => {
  const prefix = mkdtempSync(join(tmpdir(), "maia-equivalent-fixture-"));
  context.after(() => {
    rmSync(prefix, { force: true, recursive: true });
  });
  return prefix;
};

/** @param {number} pid */
const processStillRunning = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** @param {HelperRequest} request */
const commandName = (request) => {
  const skip = new Set(["--json", "--environment"]);
  return request.argv
    .filter((part, index, argv) => {
      if (skip.has(part)) return false;
      return argv[index - 1] !== "--environment";
    })
    .filter((_part, index) => request.side !== "maia" || index > 0)
    .join(" ");
};

/** @param {string} prefix @param {Record<string, unknown>} [extra] */
const populate = (prefix, extra = {}) =>
  runEquivalentTokenFixture({
    mode: "populate",
    nodeRuntime: REQUIRED_NODE_VERSION,
    prefix,
    ...extra,
  });

/** @param {HelperRequest} request */
const defaultAddReply = (request) => {
  const nameIndex = request.argv.indexOf("--name");
  const projectName = request.argv[nameIndex + 1] ?? "alpha";
  return {
    elapsedMs: 1,
    exitCode: 0,
    stdout: JSON.stringify({
      ok: true,
      result: {
        command: "project.register",
        result: {
          delivery: "new",
          projectId: `prj_${projectName}`,
          receipt: { receiptId: `receipt_${projectName}` },
        },
      },
    }),
  };
};

/** @param {HelperRequest} request */
const defaultRepoAddReply = (request) => {
  const pathIndex = request.argv.indexOf("--path");
  const gitPath = request.argv[pathIndex + 1] ?? "alpha";
  const nameFromPath = gitPath.split("/").at(-1) ?? "alpha";
  return {
    elapsedMs: 1,
    exitCode: 0,
    stdout: JSON.stringify({ id: `repo_${nameFromPath}` }),
  };
};

/** @param {string} stdout */
const jsonReply = (stdout) => ({ elapsedMs: 1, exitCode: 0, stdout });

/**
 * @param {HelperRequest} request
 * @param {{ maiaLists: number; orcaLists: number }} counters
 */
const defaultImportReply = (request, counters) => {
  const name = commandName(request);
  if (request.side === "maia" && name === "status")
    return jsonReply(maiaStatusJson);
  if (request.side === "orca" && name.startsWith("status")) {
    return jsonReply(orcaStatusJson);
  }
  if (request.side === "maia" && name.startsWith("project list")) {
    counters.maiaLists += 1;
    return jsonReply(
      counters.maiaLists === 1 ? emptyMaiaListJson : threeMaiaListJson,
    );
  }
  if (request.side === "orca" && name.startsWith("project list")) {
    counters.orcaLists += 1;
    return jsonReply(
      counters.orcaLists === 1 ? emptyOrcaListJson : threeOrcaListJson,
    );
  }
  if (request.side === "maia" && name.startsWith("project register")) {
    return defaultAddReply(request);
  }
  if (request.side === "orca" && name.startsWith("repo add")) {
    return defaultRepoAddReply(request);
  }
  return jsonReply("{}");
};

/**
 * @param {string} prefix
 * @param {(request: HelperRequest) => HelperSpawnReply | undefined} [override]
 */
const runInjectedImport = (prefix, override) => {
  /** @type {HelperRequest[]} */
  const calls = [];
  const counters = { maiaLists: 0, orcaLists: 0 };
  return runEquivalentTokenFixture({
    maiaRuntimeRoot: join(prefix, "maia-runtime"),
    mode: "import",
    nodeRuntime: REQUIRED_NODE_VERSION,
    orcaEnvironment: "throwaway",
    prefix,
    spawnSample: (request) => {
      const typed = /** @type {HelperRequest} */ (request);
      calls.push(typed);
      return override?.(typed) ?? defaultImportReply(typed, counters);
    },
  }).then((result) => ({ calls, result }));
};

void test("populate creates three isolated repos and a stub manifest", async (context) => {
  const prefix = disposablePrefix(context);
  const result = await populate(prefix);
  assert.equal(result.reason, undefined);
  assert.equal(result.state, "populated");
  assert.equal(result.winClaim, false);
  const journal = decodeEquivalentTokenFixtureJournal(
    JSON.parse(readFileSync(join(prefix, "journal.json"), "utf8")),
  );
  assert.equal(journal.projects.length, 3);
  const manifest = parseEquivalentTokenFixture(
    JSON.parse(readFileSync(join(prefix, "manifest.json"), "utf8")),
    repositoryRoot,
  );
  assert.equal(manifest.projects[0]?.maiaProjectId, "prj_unimported_alpha");
  assert.equal(manifest.show.orcaRepoSelector, "id:repo_unimported_alpha");
});

void test("second populate is a no-op with the same HEADs", async (context) => {
  const prefix = disposablePrefix(context);
  await populate(prefix);
  const first = decodeEquivalentTokenFixtureJournal(
    JSON.parse(readFileSync(join(prefix, "journal.json"), "utf8")),
  );
  await populate(prefix);
  const second = decodeEquivalentTokenFixtureJournal(
    JSON.parse(readFileSync(join(prefix, "journal.json"), "utf8")),
  );
  assert.deepEqual(
    first.projects.map((project) => project.head),
    second.projects.map((project) => project.head),
  );
});

void test("relative prefix is prefix_invalid", async () => {
  const result = await runEquivalentTokenFixture({
    mode: "populate",
    nodeRuntime: REQUIRED_NODE_VERSION,
    prefix: "relative-prefix",
  });
  assert.equal(result.reason, "prefix_invalid");
});

void test("protected prefixes are prefix_invalid", async () => {
  const prefixes = [
    repositoryRoot,
    join(homedir(), ".maia"),
    join(homedir(), "Orca"),
    join(homedir(), ".orca"),
  ];
  const results = await Promise.all(
    prefixes.map((prefix) =>
      runEquivalentTokenFixture({
        mode: "populate",
        nodeRuntime: REQUIRED_NODE_VERSION,
        prefix,
      }),
    ),
  );
  assert.deepEqual(
    results.map((result) => result.reason),
    ["prefix_invalid", "prefix_invalid", "prefix_invalid", "prefix_invalid"],
  );
});

void test("intermediate symlink into the checkout is prefix_invalid", async (context) => {
  const prefix = disposablePrefix(context);
  mkdirSync(join(prefix, "bridge"));
  symlinkSync(repositoryRoot, join(prefix, "bridge", "checkout"));
  const result = await runEquivalentTokenFixture({
    mode: "populate",
    nodeRuntime: REQUIRED_NODE_VERSION,
    prefix: join(prefix, "bridge", "checkout", "new-fixture"),
  });
  assert.equal(result.reason, "prefix_invalid");
});

void test("symlink leaf prefix is prefix_invalid", async (context) => {
  const prefix = disposablePrefix(context);
  mkdirSync(join(prefix, "target"));
  symlinkSync(join(prefix, "target"), join(prefix, "leaf-link"));
  const result = await runEquivalentTokenFixture({
    mode: "populate",
    nodeRuntime: REQUIRED_NODE_VERSION,
    prefix: join(prefix, "leaf-link"),
  });
  assert.equal(result.reason, "prefix_invalid");
});

void test("import without runtime root or environment is refused", async (context) => {
  const prefix = disposablePrefix(context);
  await populate(prefix);
  const missingRoot = await runEquivalentTokenFixture({
    mode: "import",
    nodeRuntime: REQUIRED_NODE_VERSION,
    orcaEnvironment: "throwaway",
    prefix,
    spawnSample: () => ({ elapsedMs: 1, exitCode: 0, stdout: "{}" }),
  });
  const missingEnvironment = await runEquivalentTokenFixture({
    maiaRuntimeRoot: join(prefix, "maia-runtime"),
    mode: "import",
    nodeRuntime: REQUIRED_NODE_VERSION,
    prefix,
    spawnSample: () => ({ elapsedMs: 1, exitCode: 0, stdout: "{}" }),
  });
  assert.equal(missingRoot.reason, "import_not_accepted");
  assert.equal(missingEnvironment.reason, "import_not_accepted");
});

void test("injected empty lists write captured ids and freeze show", async (context) => {
  const prefix = disposablePrefix(context);
  await populate(prefix);
  const { calls, result } = await runInjectedImport(prefix);
  assert.equal(result.state, "imported");
  assert.equal(result.winClaim, false);
  const manifest = parseEquivalentTokenFixture(
    JSON.parse(readFileSync(join(prefix, "manifest.json"), "utf8")),
    repositoryRoot,
  );
  assert.equal(manifest.show.maiaProjectId, "prj_alpha");
  assert.equal(manifest.show.orcaRepoSelector, "id:repo_alpha");
  assert.equal(manifest.orca.environment, "throwaway");
  assert.equal(
    calls.every(
      (call) => !call.argv.includes("open") && !call.argv.includes("serve"),
    ),
    true,
  );
});

void test("injected twelve-project orca list is orca_inventory_not_isolated", async (context) => {
  const prefix = disposablePrefix(context);
  await populate(prefix);
  const adds = [];
  const { result } = await runInjectedImport(prefix, (request) => {
    if (commandName(request).startsWith("repo add")) adds.push(request);
    if (
      request.side === "orca" &&
      commandName(request).startsWith("project list")
    ) {
      return jsonReply(twelveOrcaListJson);
    }
  });
  assert.equal(result.reason, "orca_inventory_not_isolated");
  assert.equal(adds.length, 0);
});

void test("injected foreign maia list is maia_inventory_not_isolated", async (context) => {
  const prefix = disposablePrefix(context);
  await populate(prefix);
  const adds = [];
  const { result } = await runInjectedImport(prefix, (request) => {
    if (commandName(request).startsWith("project register")) adds.push(request);
    if (
      request.side === "maia" &&
      commandName(request).startsWith("project list")
    ) {
      return {
        elapsedMs: 1,
        exitCode: 0,
        stdout: JSON.stringify({
          ok: true,
          result: { items: [{ id: "prj_user", name: "user" }] },
        }),
      };
    }
  });
  assert.equal(result.reason, "maia_inventory_not_isolated");
  assert.equal(adds.length, 0);
});

/**
 * @param {HelperRequest} request
 * @param {string[]} commandIds
 */
const unknownAddReply = (request, commandIds) => {
  const flag = request.argv.indexOf("--command-id");
  const commandId = request.argv[flag + 1];
  if (typeof commandId === "string") commandIds.push(commandId);
  return {
    elapsedMs: 1,
    exitCode: 70,
    stdout: JSON.stringify({
      error: { code: "outcome_unknown" },
      ok: false,
      recovery: { commandId },
    }),
  };
};

/** @param {HelperRequest} request */
const receiptReply = (request) => {
  const commandId = request.argv.includes("--json")
    ? request.argv.at(-2)
    : request.argv.at(-1);
  return {
    elapsedMs: 1,
    exitCode: 0,
    stdout: JSON.stringify({
      ok: true,
      result: {
        command: "receipt.show",
        result: {
          receiptId: "receipt_recovered",
          target: { id: `prj_from_${String(commandId)}` },
        },
      },
    }),
  };
};

/** @param {string[]} commandIds */
const recoveredMaiaList = (commandIds) =>
  jsonReply(
    JSON.stringify({
      ok: true,
      result: {
        items: commandIds.map((commandId, index) => ({
          id: `prj_from_${commandId}`,
          name: ["alpha", "beta", "gamma"][index],
        })),
      },
    }),
  );

/** @param {string[]} commandIds */
const receiptImportOverride =
  (commandIds) =>
  /** @param {HelperRequest} request */
  (request) => {
    const name = commandName(request);
    if (name.startsWith("project register"))
      return unknownAddReply(request, commandIds);
    if (name.startsWith("receipt show")) return receiptReply(request);
    if (request.side === "maia" && name.startsWith("project list")) {
      return commandIds.length === 0
        ? jsonReply(emptyMaiaListJson)
        : recoveredMaiaList(commandIds);
    }
  };

void test("unknown project register recovers from receipt show", async (context) => {
  const prefix = disposablePrefix(context);
  await populate(prefix);
  /** @type {string[]} */
  const commandIds = [];
  const { result } = await runInjectedImport(
    prefix,
    receiptImportOverride(commandIds),
  );
  assert.equal(result.state, "imported");
  assert.equal(commandIds.length, 3);
});

const duplicateMaiaListJson = JSON.stringify({
  ok: true,
  result: {
    items: [
      { id: "prj_alpha", name: "alpha" },
      { id: "prj_alpha", name: "alpha" },
      { id: "prj_beta", name: "beta" },
    ],
  },
});

/** @param {{ count: number }} state */
const duplicateListOverride =
  (state) =>
  /** @param {HelperRequest} request */
  (request) => {
    if (
      request.side !== "maia" ||
      !commandName(request).startsWith("project list")
    ) {
      return;
    }
    state.count += 1;
    return jsonReply(
      state.count === 1 ? emptyMaiaListJson : duplicateMaiaListJson,
    );
  };

void test("duplicate-and-missing length-3 list is fixture_identity_mismatch", async (context) => {
  const prefix = disposablePrefix(context);
  await populate(prefix);
  const { result } = await runInjectedImport(
    prefix,
    duplicateListOverride({ count: 0 }),
  );
  assert.equal(result.reason, "fixture_identity_mismatch");
});

void test("pairing and GIT env are stripped from plane children", () => {
  const source = Object.fromEntries([
    ["GIT_DIR", "/tmp/should-not-forward"],
    ["ORCA_CLOUD_AUTH_TOKEN", "secret-token"],
    ["ORCA_PAIRING_CODE", "pairing"],
    ["PATH", "/usr/bin"],
  ]);
  const redacted = redactPlaneEnvironment(source);
  assert.equal(redacted.GIT_DIR, undefined);
  assert.equal(redacted.ORCA_CLOUD_AUTH_TOKEN, undefined);
  assert.equal(redacted.ORCA_PAIRING_CODE, undefined);
  assert.equal(redacted.PATH, "/usr/bin");
});

/**
 * @param {(child: import("node:child_process").ChildProcess) => void} [trackChild]
 * @param {() => void} [fire]
 */
const hangThenInterrupt = (trackChild, fire) => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  trackChild?.(child);
  setImmediate(() => fire?.());
  return {
    child,
    result: new Promise((resolveSpawn) => {
      child.once("exit", () => {
        resolveSpawn({
          elapsedMs: 1,
          exitCode: child.exitCode ?? undefined,
          signal: child.signalCode ?? undefined,
          stdout: "",
        });
      });
    }),
  };
};

/** @param {string} prefix */
const readDefaultJournal = (prefix) =>
  decodeEquivalentTokenFixtureJournal(
    JSON.parse(readFileSync(join(prefix, "journal.json"), "utf8")),
  );

/**
 * @param {{
 *   readonly projects: readonly { readonly maia?: { readonly commandId?: string } }[];
 * }} journal
 */
const journaledCommandIds = (journal) =>
  journal.projects.map((project) => project.maia?.commandId);

/**
 * @param {string} prefix
 * @param {(child: import("node:child_process").ChildProcess) => void} remember
 */
const interruptHangingStatusImport = (prefix, remember) => {
  /** @type {(() => void) | undefined} */
  let fireInterrupt;
  return runEquivalentTokenFixture({
    maiaRuntimeRoot: join(prefix, "maia-runtime"),
    mode: "import",
    nodeRuntime: REQUIRED_NODE_VERSION,
    orcaEnvironment: "throwaway",
    prefix,
    registerInterrupt: (interrupt) => {
      fireInterrupt = interrupt;
    },
    spawnSample: (request, trackChild) => {
      if (commandName(/** @type {HelperRequest} */ (request)) !== "status") {
        return { elapsedMs: 1, exitCode: 0, stdout: maiaStatusJson };
      }
      const hanging = hangThenInterrupt(trackChild, fireInterrupt);
      remember(hanging.child);
      return hanging.result;
    },
  });
};

void test("interrupt kills a hanging injected child", async (context) => {
  const prefix = disposablePrefix(context);
  await populate(prefix);
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let liveChild;
  const result = await interruptHangingStatusImport(prefix, (child) => {
    liveChild = child;
  });
  assert.equal(result.reason, "runner_interrupted");
  assert.equal(liveChild?.signalCode, "SIGTERM");
  assert.equal(
    liveChild?.pid === undefined ? false : processStillRunning(liveChild.pid),
    false,
  );
  const journal = readDefaultJournal(prefix);
  assert.equal(journal.state, "interrupted");
  assert.equal(journal.lastReason, "runner_interrupted");
  assert.equal(
    journal.projects.every(
      (project) => typeof project.maia?.commandId === "string",
    ),
    true,
  );
});

const failedReceiptReply = () => ({
  elapsedMs: 1,
  exitCode: 1,
  stdout: "{}",
});

/**
 * @param {string[]} commandIds
 * @param {boolean} failReceipt
 */
const unknownThenReceiptOverride =
  (commandIds, failReceipt) =>
  /** @param {HelperRequest} request */
  (request) => {
    const name = commandName(request);
    if (name.startsWith("project register"))
      return unknownAddReply(request, commandIds);
    if (name.startsWith("receipt show")) {
      return failReceipt ? failedReceiptReply() : receiptReply(request);
    }
    if (request.side === "maia" && name.startsWith("project list")) {
      return commandIds.length === 0
        ? jsonReply(emptyMaiaListJson)
        : recoveredMaiaList(commandIds);
    }
  };

void test("mid-import unknown preserves default-path command ids", async (context) => {
  const prefix = disposablePrefix(context);
  await populate(prefix);
  /** @type {string[]} */
  const addIds = [];
  const { result } = await runInjectedImport(
    prefix,
    unknownThenReceiptOverride(addIds, true),
  );
  assert.equal(result.reason, "import_outcome_unknown");
  const journal = readDefaultJournal(prefix);
  const reserved = journaledCommandIds(journal);
  assert.equal(reserved.length, 3);
  assert.equal(
    reserved.every((commandId) => typeof commandId === "string"),
    true,
  );
  assert.equal(new Set(reserved).size, 3);
  assert.equal(
    addIds.every((commandId) => reserved.includes(commandId)),
    true,
  );
});

void test("fresh import reuses journaled command ids and never mints a second", async (context) => {
  const prefix = disposablePrefix(context);
  await populate(prefix);
  /** @type {string[]} */
  const firstAddIds = [];
  await runInjectedImport(
    prefix,
    unknownThenReceiptOverride(firstAddIds, true),
  );
  const reserved = journaledCommandIds(readDefaultJournal(prefix));
  assert.equal(reserved.length, 3);
  /** @type {string[]} */
  const secondAddIds = [];
  const { result } = await runInjectedImport(
    prefix,
    unknownThenReceiptOverride(secondAddIds, false),
  );
  assert.equal(result.state, "imported");
  assert.deepEqual(secondAddIds, reserved);
  assert.equal(
    firstAddIds.every((commandId) => reserved.includes(commandId)),
    true,
  );
  assert.equal(new Set([...firstAddIds, ...secondAddIds]).size, 3);
});

void test("teardown removes repos, keeps the journal, and reports residue", async (context) => {
  const prefix = disposablePrefix(context);
  await populate(prefix);
  const result = await runEquivalentTokenFixture({
    mode: "teardown",
    nodeRuntime: REQUIRED_NODE_VERSION,
    prefix,
  });
  assert.equal(result.state, "torn_down");
  assert.equal(
    result.planeResidue?.orcaRegistrations,
    "unsupported_no_repo_rm",
  );
  assert.equal(existsSync(join(prefix, "repos", "alpha")), false);
  assert.equal(existsSync(join(prefix, "journal.json")), true);
});

void test("teardown refuses a journal path escape", async (context) => {
  const prefix = disposablePrefix(context);
  await populate(prefix);
  const result = await runEquivalentTokenFixture({
    journalPath: join(prefix, "..", "escaped-journal.json"),
    mode: "teardown",
    nodeRuntime: REQUIRED_NODE_VERSION,
    prefix,
  });
  assert.equal(result.reason, "prefix_invalid");
  assert.equal(existsSync(join(prefix, "repos", "alpha")), true);
});

void test("win32 is platform_unsupported without spawn", async () => {
  const result = await runEquivalentTokenFixture({
    mode: "populate",
    nodeRuntime: REQUIRED_NODE_VERSION,
    platform: "win32",
    prefix: "/tmp/should-not-create",
  });
  assert.equal(result.reason, "platform_unsupported");
});

void test("wrong Node is node_runtime_unsupported", async () => {
  const result = await runEquivalentTokenFixture({
    mode: "populate",
    nodeRuntime: "v22.0.0",
    prefix: "/tmp/should-not-create",
  });
  assert.equal(result.reason, "node_runtime_unsupported");
});

void test("excess journal properties are rejected", async (context) => {
  const prefix = disposablePrefix(context);
  await populate(prefix);
  const journalPath = join(prefix, "journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8"));
  writeFileSync(
    journalPath,
    `${JSON.stringify({ ...journal, extra: true })}\n`,
  );
  const result = await runEquivalentTokenFixture({
    mode: "status",
    nodeRuntime: REQUIRED_NODE_VERSION,
    prefix,
  });
  assert.equal(result.reason, "prefix_conflict");
});

void test("helper CLI never invokes the execute 30-sample loop", async (context) => {
  const prefix = disposablePrefix(context);
  const result = await runEquivalentTokenFixtureCli(
    ["populate", "--prefix", prefix],
    {
      nodeRuntime: REQUIRED_NODE_VERSION,
    },
  );
  assert.equal(result.mode, "populate");
  assert.equal("cases" in result, false);
});

void test("verify accepts a populated stub manifest", async (context) => {
  const prefix = disposablePrefix(context);
  await populate(prefix);
  const result = await runEquivalentTokenFixture({
    mode: "verify",
    nodeRuntime: REQUIRED_NODE_VERSION,
    prefix,
  });
  assert.equal(result.state, "populated");
});

void test("argument parser requires a verb", () => {
  const parsed = parseEquivalentTokenFixtureArguments([
    "populate",
    "--prefix",
    "/tmp/example",
  ]);
  assert.equal(parsed.mode, "populate");
});

void test("decode helper result rejects excess properties", () => {
  assert.throws(() => {
    decodeEquivalentTokenFixtureHelperResult({
      benchmarkVersion: "equivalent-ade-attach/v1",
      claim: "No performance win is claimed.",
      cleanupUnknown: false,
      extra: true,
      mode: "status",
      nodeRuntime: REQUIRED_NODE_VERSION,
      schemaVersion: "maia.benchmark/equivalent-token-fixture-helper-v1",
      state: "failed",
      winClaim: false,
    });
  });
});

void test("helper binary path stays a standalone program", () => {
  assert.match(helperPath, /equivalent-token-fixture\.mjs$/u);
  assert.equal(REQUIRED_ORCA_APP_VERSION, "1.4.182");
});
