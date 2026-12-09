/** Starts a loopback seeded Maia Node, runs Maestro (or `-- <cmd>`), and tears down. */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const ROOT = join(import.meta.dirname, "../../..");
const NODE_BIN = join(ROOT, "services/node/dist/bin/maia-node.mjs");
const TITLE = "Mobile stream check";
/**
 * @typedef {import("node:child_process").ChildProcess} ChildProcess
 * @typedef {{ close: () => Promise<void>; origin: string; stats: { attach: number; observe: number; upgrades: number } }} RelayTap
 * @typedef {{ confirmPairing: (p: Record<string, unknown>, o: { messageId: string }) => Promise<{ code?: string }>; listWorkspaces: (p: { limit: number; projectId: string }, o: { messageId: string }) => Promise<{ items: ReadonlyArray<{ id: string }> }>; previewPairing: (p: Record<string, unknown>, o: { messageId: string }) => Promise<{ method: string } & Record<string, unknown>>; registerProject: (p: Record<string, unknown>, o: { messageId: string }) => Promise<{ project: { id: string } }> }} SeedClient
 * @typedef {{ client: SeedClient; origin: string; root: string; stop: () => Promise<void> }} SeedNode
 * @typedef {{ authorizeCodex: (c: SeedClient, p: readonly string[]) => Promise<void>; CODEX_DRIVER_SOURCE: string; createFixtureSession: (t: { client: SeedClient; codex: boolean; workspaceId: string }, f: { key: string; project: string; run: { turns: readonly string[] }; title: string }) => Promise<readonly [string, string]>; createRepository: (r: string, n: string) => Promise<string>; sessionWhen: (d: { client: SeedClient; id: string; key: string }, fn: (s: { state: string }) => boolean) => Promise<unknown>; startNode: (o: string, opts: { codexDriver: string; nodeSettings: readonly string[] }) => Promise<SeedNode>; startRelayTap: (origin: string) => Promise<RelayTap> }} WebE2e
 */
const request = (id = "") => ({ messageId: `req_maestro_${id}` });
const urlOf = (name = "") =>
  pathToFileURL(join(ROOT, "apps/web/e2e", `${name}.ts`)).href;
/** @param {readonly string[]} argv */
const parseCommand = (argv) => {
  const cut = argv.indexOf("--");
  if (cut !== -1 && argv[cut + 1])
    return {
      arguments_: argv.slice(cut + 2),
      command: argv[cut + 1] ?? "",
      verifyRelay: process.env.MAIA_REQUIRE_RELAY === "1",
    };
  const [device, repeats = "3", ...extra] = argv;
  const validDevice = device === "iphone" || device === "ipad";
  if (cut !== -1 || !validDevice || extra.length > 0)
    throw new Error("usage: maestro-node.mjs iphone|ipad [repeats]");
  return {
    arguments_: [join(import.meta.dirname, "maestro.sh"), device, repeats],
    command: "sh",
    verifyRelay: true,
  };
};
/** @returns {Promise<WebE2e>} */
const loadWebE2e = async () => {
  const names = [
    "codex",
    "codex-driver",
    "node",
    "relay-tap",
    "seed",
    "seed-sessions",
  ];
  const loaded = /** @type {Array<Partial<WebE2e>>} */ (
    await Promise.all(names.map((name) => import(urlOf(name))))
  );
  return /** @type {WebE2e} */ (
    loaded.reduce((all, part) => ({ ...all, ...part }), {})
  );
};
/** @param {WebE2e} e2e @param {SeedNode} node */
const seedSession = async (e2e, node) => {
  const rootPath = await e2e.createRepository(node.root, "mobile");
  const { project } = await node.client.registerProject(
    { commandId: "cmd_proj", expectedRevision: "0", name: "Mobile", rootPath },
    request("proj"),
  );
  await e2e.authorizeCodex(node.client, [project.id]);
  const listed = await node.client.listWorkspaces(
    { limit: 1, projectId: project.id },
    request("ws"),
  );
  const [workspace] = listed.items;
  if (!workspace) throw new Error("Seeded Project has no Workspace.");
  const [, id] = await e2e.createFixtureSession(
    { client: node.client, codex: true, workspaceId: workspace.id },
    { key: "mobile", project: "web", run: { turns: [] }, title: TITLE },
  );
  await e2e.sessionWhen(
    { client: node.client, id, key: "mobile" },
    ({ state }) => state === "running",
  );
};
/** @param {SeedClient} client */
const mintCode = async (client) => {
  const { method: _m, ...confirm } = await client.previewPairing(
    { change: { kind: "create", role: "operator" }, commandId: "cmd_pair" },
    request("pair_preview"),
  );
  const { code } = await client.confirmPairing(confirm, request("pair"));
  if (!code) throw new Error("Seeded Node minted no pairing code.");
  return code;
};
const target = parseCommand(process.argv.slice(2));
if (!existsSync(NODE_BIN)) throw new Error("Build @maiaos/node first.");
const e2e = await loadWebE2e();
const node = await e2e.startNode("https://127.0.0.1:4380", {
  codexDriver: e2e.CODEX_DRIVER_SOURCE,
  nodeSettings: ["compile_cache = false", "headroom_enabled = false"],
});
const tap = await e2e.startRelayTap(node.origin);
/** @type {Promise<unknown> | undefined} */
let stopped;
/** @type {ChildProcess | undefined} */
let child;
const stopNode = () =>
  (stopped ??= Promise.all([tap.close(), node.stop()]).catch(Boolean));
/** @param {"SIGINT" | "SIGTERM"} signal */
const onSignal = (signal) => {
  child?.kill(signal);
  void stopNode().finally(() => {
    process.exitCode = signal === "SIGINT" ? 130 : 143;
  });
};
process.once("SIGINT", onSignal);
process.once("SIGTERM", onSignal);
try {
  await seedSession(e2e, node);
  const code = await mintCode(node.client);
  if (process.env.CI) process.stdout.write(`::add-mask::${code}\n`);
  const status = await new Promise((resolve, reject) => {
    const environment = {
      ...process.env,
      ["MAIA_EXPECT_REPLY"]: "Heard: Live turn check",
      ["MAIA_NODE_URL"]: tap.origin,
      ["MAIA_PAIR_CODE"]: code,
      ["MAIA_SEND_TEXT"]: "Live turn check",
      ["MAIA_SESSION_TITLE"]: TITLE,
    };
    child = spawn(target.command, target.arguments_, {
      env: environment,
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (exitStatus) => {
      resolve(exitStatus ?? 1);
    });
  });
  const { attach, observe, upgrades } = tap.stats;
  const summary = `upgrades=${String(upgrades)} observe=${String(observe)} attach=${String(attach)}`;
  if (
    status === 0 &&
    target.verifyRelay &&
    (upgrades === 0 || observe === 0 || attach === 0)
  ) {
    process.stderr.write(
      `maestro-node.mjs: expected native /api/v1/observations relay frames (${summary})\n`,
    );
    process.exitCode = 1;
  } else {
    process.stdout.write(`maestro-node.mjs: relay ${summary}\n`);
    process.exitCode = status;
  }
} finally {
  process.off("SIGINT", onSignal);
  process.off("SIGTERM", onSignal);
  await stopNode();
}
