import { existsSync, writeFileSync } from "node:fs";
import { arch, platform } from "node:os";
import { join } from "node:path";
import process from "node:process";

import {
  initializeFixtureRepository,
  runIsolatedGit,
  runRepositoryGit,
} from "../../../lib/process.mjs";
import {
  failure,
  gatewayName,
  integrationApproved,
} from "../nodes/connect.mjs";
import { pick, text } from "../nodes/json.mjs";
import { labNodePaths, makeDirectory, writeLeaf } from "../nodes/record.mjs";

/**
 * `pnpm dev:lab scenario smoke --live` runs one Codex and one Claude Code
 * Session per lab Node through the gateway, one turn each, without write
 * access. A case the lab cannot serve is `blocked` with its reason. Evidence
 * (manifest.json, then a results.ndjson line per case) holds IDs, durations and
 * token counts, or `unavailable`; never the key, a response or the host (D-133).
 */

/** @typedef {import("../nodes/record.mjs").LabNode} LabNode */
/** @typedef {import("../nodes/cli.mjs").Cli} Cli */
/** @typedef {import("../nodes/connect.mjs").LabConfiguration} LabConfiguration */
/** @typedef {Readonly<{ executor: "claude-code" | "codex-cli"; integration: "claude-code" | "codex"; model: string }>} SmokeCase */
/** @typedef {"blocked" | "failed" | "passed"} SmokeStatus */
/** @typedef {Readonly<{ reason?: string | undefined; sessionId?: string | undefined; status: SmokeStatus; tokens?: Readonly<Record<string, number>> | undefined; turnId?: string | undefined }>} Outcome */
/** @typedef {Readonly<{ projectId: string } | { reason: string }>} Project */

const prompt = "List the files in this repo. Do not modify anything.";
const waitTimeout = "5m";
const waitTimeoutMilliseconds = 330_000;
const failureCodePath = ["result", "result", "turns", "0", "failure", "code"];

/** Failures the provider side causes count as blocked, not as a defect. */
const blockingFailureCodes = new Set([
  "authentication_failed",
  "connection_failed",
  "provider_unavailable",
  "rate_limited",
]);

/** @param {string | undefined} code @returns {SmokeStatus} */
const statusOf = (code) =>
  code !== undefined && blockingFailureCodes.has(code) ? "blocked" : "failed";

/** @param {LabConfiguration} configuration @returns {ReadonlyArray<SmokeCase>} */
const smokeCases = (configuration) => [
  {
    executor: "codex-cli",
    integration: "codex",
    model: configuration.codexModel,
  },
  {
    executor: "claude-code",
    integration: "claude-code",
    model: configuration.claudeModel,
  },
];

/** @param {string} root */
const headCommit = (root) => {
  const result = runRepositoryGit({
    arguments: ["rev-parse", "HEAD"],
    cwd: root,
  });
  return result.status === 0 ? result.stdout.trim() : "unavailable";
};

/**
 * The run's plan and limits, written before any call.
 * @param {Readonly<{ nodes: ReadonlyArray<LabNode>; root: string; run: string; startedAt: string }>} options
 */
const manifestFor = ({ nodes, root, run, startedAt }) => ({
  authorizedExternalEffects: [
    "One model turn per case through the configured gateway; no other network call.",
  ],
  bounds: {
    access: "Sessions without --base: no write access, fixture unchanged",
    prompt,
    turnsPerCase: 1,
    waitTimeout,
  },
  cleanup: "pnpm dev:lab down --purge",
  commit: headCommit(root),
  environment: `${platform()} ${arch()} node ${process.versions.node}`,
  nodes: nodes.map(({ name, profile }) => ({ name, profile })),
  results: "results.ndjson",
  run,
  scenario: "smoke",
  schemaVersion: 1,
  startedAt,
});

/** @param {string} directory @param {unknown} value */
export const writeManifest = (directory, value) => {
  writeLeaf(
    join(directory, "manifest.json"),
    `${JSON.stringify(value, undefined, 2)}\n`,
    false,
  );
};

/** A fixture repository with two small files, committed. @param {string} root @param {LabNode} node */
export const ensureFixture = (root, node) => {
  const { fixture } = labNodePaths(root, node.name);
  makeDirectory(root, fixture);
  if (existsSync(join(fixture, ".git"))) return fixture;
  initializeFixtureRepository(fixture);
  writeFileSync(join(fixture, "README.md"), "# Lab fixture\n", { flag: "wx" });
  writeFileSync(join(fixture, "notes.txt"), "Nothing to change here.\n", {
    flag: "wx",
  });
  runIsolatedGit({ arguments: ["add", "."], cwd: fixture });
  runIsolatedGit({
    arguments: ["commit", "--quiet", "-m", "Fixture"],
    cwd: fixture,
  });
  return fixture;
};

/**
 * Registers the fixture under the Node's own command ID: a repeat returns the
 * same Project and the Node rejects the ID for any other input.
 * @param {Cli} cli @param {LabNode} node @param {string} fixture
 * @returns {Project}
 */
export const registerFixture = (cli, node, fixture) => {
  const registered = cli(node, [
    "project",
    "register",
    fixture,
    "--name",
    "lab-fixture",
    "--command-id",
    `lab-fixture-${node.profile}`,
  ]);
  const projectId = text(
    pick(registered.value, "result", "result", "projectId"),
  );
  return projectId === undefined
    ? { reason: `project register ${failure(registered)}` }
    : { projectId };
};

/** The `session create` arguments: one Session whose first turn carries the message. @param {Readonly<{ connection: string; executor: string; message: string; model: string; projectId: string }>} session */
export const createArguments = ({
  connection,
  executor,
  message,
  model,
  projectId,
}) => [
  "session",
  "create",
  "--project",
  projectId,
  "--connection",
  connection,
  "--executor",
  executor,
  "--model",
  model,
  "--message",
  message,
];

/** The Session, its first turn, and the refusal code, from a `session create` answer. @param {import("../nodes/cli.mjs").CliResult} created */
export const sessionOf = ({ value }) => {
  const item = pick(value, "result", "result", "items", "0");
  return {
    code:
      text(pick(item, "error", "code")) ?? text(pick(value, "error", "code")),
    sessionId: text(pick(item, "sessionId")),
    stage: text(pick(item, "stage")),
    turnId: text(pick(item, "turnId")),
  };
};

/** The `session stop` arguments, bound to the revision read before it. @param {string} sessionId @param {string} revision */
export const stopArguments = (sessionId, revision) => [
  "session",
  "stop",
  sessionId,
  "--expected-revision",
  revision,
];

/** Why a turn wait failed: the code the Node gave, a timeout, or the exit. @param {import("../nodes/cli.mjs").CliResult} waited @param {string | undefined} code */
const waitReason = (waited, code) => {
  if (code !== undefined) return `turn failed: ${code}`;
  return waited.status === 74
    ? `turn did not settle within ${waitTimeout}`
    : `turn wait ${failure(waited)}`;
};

/** @param {unknown} usage @returns {Readonly<Record<string, number>> | undefined} */
const tokenCounts = (usage) =>
  typeof usage === "object" && usage !== null
    ? Object.fromEntries(
        Object.entries(usage).filter(([, count]) => typeof count === "number"),
      )
    : undefined;

/**
 * Waits for the first turn and reads how it ended, with its token counts.
 * @param {Cli} cli @param {LabNode} node @param {string} turnId
 * @returns {Omit<Outcome, "sessionId" | "turnId">}
 */
const settleTurn = (cli, node, turnId) => {
  const waited = cli(
    node,
    ["session", "turn", "wait", turnId, "--timeout", waitTimeout],
    { timeout: waitTimeoutMilliseconds },
  );
  const code = text(pick(waited.value, ...failureCodePath));
  if (waited.status !== 0) {
    return { reason: waitReason(waited, code), status: statusOf(code) };
  }
  const turn = pick(
    cli(node, ["session", "turn", "show", turnId]).value,
    "result",
    "result",
    "turn",
  );
  const state = pick(turn, "state");
  return {
    ...(state === "completed"
      ? { status: "passed" }
      : { reason: `turn ended ${String(state)}`, status: "failed" }),
    tokens: tokenCounts(pick(turn, "tokenUsage")),
  };
};

/**
 * Runs one case from its prerequisites to a settled first turn.
 * @param {Readonly<{ cli: Cli; node: LabNode; project: Project; testCase: SmokeCase }>} options
 * @returns {Outcome}
 */
const attempt = ({ cli, node, project, testCase }) => {
  if ("reason" in project) return { reason: project.reason, status: "blocked" };
  if (!integrationApproved(cli, node, testCase.integration)) {
    return {
      reason: `the ${testCase.integration} integration is not approved on this Node; pnpm dev:lab connect --yes reports why`,
      status: "blocked",
    };
  }
  const created = cli(
    node,
    createArguments({
      connection: gatewayName,
      executor: testCase.executor,
      message: prompt,
      model: testCase.model,
      projectId: project.projectId,
    }),
  );
  const { code, sessionId, stage, turnId } = sessionOf(created);
  if (created.status === 0 && turnId !== undefined) {
    return { sessionId, turnId, ...settleTurn(cli, node, turnId) };
  }
  const detail = code === undefined ? "" : ` (${String(stage)}: ${code})`;
  return {
    reason: `session create ${failure(created)}${detail}`,
    sessionId,
    status: statusOf(code),
  };
};

/**
 * Stops a case's Session to free the Connection's slot, and returns the Node's
 * duration for it (creation to last update, read before the stop).
 * @param {Cli} cli @param {LabNode} node @param {string | undefined} sessionId
 * @returns {number | undefined}
 */
const stopSession = (cli, node, sessionId) => {
  if (sessionId === undefined) return;
  const shown = cli(node, ["session", "show", sessionId]);
  const session = pick(shown.value, "result", "result", "session");
  const revision = pick(session, "revision");
  if (typeof revision === "string") {
    cli(node, stopArguments(sessionId, revision));
  }
  const duration =
    Date.parse(String(pick(session, "updatedAt"))) -
    Date.parse(String(pick(session, "createdAt")));
  return Number.isFinite(duration) ? duration : undefined;
};

/**
 * Runs one case, stops its Session, and returns its evidence line.
 * @param {Readonly<{ cli: Cli; node: LabNode; now: () => Date; project: Project; run: string; testCase: SmokeCase }>} options
 */
const runCase = ({ cli, node, now, project, run, testCase }) => {
  const started = now().getTime();
  const outcome = attempt({ cli, node, project, testCase });
  const wallClockMilliseconds = now().getTime() - started;
  const nodeDurationMilliseconds = stopSession(cli, node, outcome.sessionId);
  const none = { unavailable: "the Node reported no value for this case" };
  return {
    executor: testCase.executor,
    model: testCase.model,
    node: node.name,
    nodeDurationMilliseconds: nodeDurationMilliseconds ?? none,
    profile: node.profile,
    projectId: "projectId" in project ? project.projectId : none,
    reason: outcome.reason,
    run,
    sessionId: outcome.sessionId ?? { unavailable: "no Session was created" },
    status: outcome.status,
    tokens: outcome.tokens ?? none,
    turnId: outcome.turnId ?? { unavailable: "no turn was sent" },
    wallClockMilliseconds,
  };
};

/**
 * Runs both cases on a Node, appending each result to the run's evidence.
 * @param {Readonly<{ cli: Cli; configuration: LabConfiguration; directory: string; node: LabNode; now: () => Date; root: string; run: string }>} options
 */
const runNode = ({ cli, configuration, directory, node, now, root, run }) => {
  const project = registerFixture(cli, node, ensureFixture(root, node));
  return smokeCases(configuration).map((testCase) => {
    const result = runCase({ cli, node, now, project, run, testCase });
    writeLeaf(
      join(directory, "results.ndjson"),
      `${JSON.stringify(result)}\n`,
      true,
    );
    return result;
  });
};

/**
 * Runs the smoke scenario on every Node and writes its evidence.
 * @param {Readonly<{ cli: Cli; configuration: LabConfiguration; nodes: ReadonlyArray<LabNode>; now?: () => Date; root: string }>} options
 */
export const runSmoke = ({
  cli,
  configuration,
  nodes,
  now = () => new Date(),
  root,
}) => {
  const startedAt = now().toISOString();
  const run = `smoke-${startedAt.replaceAll(/[:.]/gu, "-")}`;
  const directory = join(root, ".artifacts", "lab", run);
  makeDirectory(root, directory);
  const manifest = manifestFor({ nodes, root, run, startedAt });
  writeManifest(directory, manifest);
  const results = nodes.flatMap((node) =>
    runNode({ cli, configuration, directory, node, now, root, run }),
  );
  const summary = results.reduce(
    (totals, { status }) => ({ ...totals, [status]: totals[status] + 1 }),
    { blocked: 0, failed: 0, passed: 0, total: results.length },
  );
  writeManifest(directory, {
    ...manifest,
    finishedAt: now().toISOString(),
    summary,
  });
  return { ...summary, directory, run };
};
